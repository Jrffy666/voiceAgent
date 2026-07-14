import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { D1Repository } from "../src/db/d1Repository";
import { GuardAnalyticsService, resolveGuardQueryRange } from "../src/services/guardAnalyticsService";

interface VisitInput {
  entryTime: string;
  name?: string | null;
  phone?: string;
  plate?: string;
  company?: string;
  status?: string;
}

async function insertVisit(input: VisitInput): Promise<void> {
  const sessionId = crypto.randomUUID();
  const registrationId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO visitor_sessions (
         session_id, status, current_fields_json, started_at, last_activity_at, created_at, updated_at
       ) VALUES (?, 'completed', '{}', ?, ?, ?, ?)`,
    ).bind(sessionId, input.entryTime, input.entryTime, input.entryTime, input.entryTime),
    env.DB.prepare(
      `INSERT INTO visitor_registrations (
         registration_id, session_id, visitor_name, plate_number, plate_region_type,
         target_company, phone, visit_reason, entry_time, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'mainland', ?, ?, '测试来访', ?, ?, ?, ?)`,
    ).bind(
      registrationId,
      sessionId,
      input.name ?? null,
      input.plate ?? `TEST${registrationId.slice(0, 6)}`,
      input.company ?? "测试公司",
      input.phone ?? "13800000000",
      input.entryTime,
      input.status ?? "completed",
      input.entryTime,
      input.entryTime,
    ),
  ]);
}

function post(path: string, body: Record<string, unknown>, actor = "guard@example.com"): Promise<Response> {
  return SELF.fetch(`https://voice-agent-core.internal${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-guard-actor": actor,
    },
    body: JSON.stringify(body),
  });
}

describe("guard analytics time ranges", () => {
  it("uses Monday boundaries in Asia/Shanghai", () => {
    expect(resolveGuardQueryRange(
      { period: "this_week" },
      new Date("2026-07-12T15:59:59.000Z"),
    )).toMatchObject({
      start: "2026-07-06 00:00:00",
      end: "2026-07-13 00:00:00",
      timezone: "Asia/Shanghai",
    });
    expect(resolveGuardQueryRange(
      { period: "this_week" },
      new Date("2026-07-12T16:00:00.000Z"),
    )).toMatchObject({
      start: "2026-07-13 00:00:00",
      end: "2026-07-20 00:00:00",
    });
  });

  it("validates custom ranges and enforces the 366-day maximum", () => {
    expect(resolveGuardQueryRange({
      period: "custom",
      startDate: "2024-01-01",
      endDate: "2025-01-01",
    })).toMatchObject({ start: "2024-01-01 00:00:00", end: "2025-01-01 00:00:00" });
    expect(() => resolveGuardQueryRange({
      period: "custom",
      startDate: "2024-01-01",
      endDate: "2025-01-02",
    })).toThrow("cannot exceed 366 days");
    expect(() => resolveGuardQueryRange({
      period: "custom",
      startDate: "2026-02-30",
      endDate: "2026-03-02",
    })).toThrow("not a valid");
  });
});

describe("D1 guard analytics", () => {
  it("counts a start-inclusive and end-exclusive range with unique vehicles", async () => {
    await insertVisit({ entryTime: "2031-07-01 00:00:00", plate: "粤A 10001" });
    await insertVisit({ entryTime: "2031-07-01 23:59:59", plate: "粤A10001" });
    await insertVisit({ entryTime: "2031-07-02 00:00:00", plate: "粤B20002" });
    await insertVisit({ entryTime: "2031-07-01 12:00:00", plate: "粤C30003", status: "cancelled" });
    const service = new GuardAnalyticsService(new D1Repository(env.DB));
    const result = await service.visitSummary({
      period: "custom",
      startDate: "2031-07-01",
      endDate: "2031-07-02",
    });
    expect(result.summary).toEqual({ visitCount: 2, uniqueVehicleCount: 1 });
  });

  it("returns deterministic hour, day, and weekday peaks", async () => {
    for (const entryTime of [
      "2032-07-07 09:05:00",
      "2032-07-07 09:30:00",
      "2032-07-07 10:00:00",
      "2032-07-14 09:00:00",
    ]) {
      await insertVisit({ entryTime });
    }
    const repository = new D1Repository(env.DB);
    const range = resolveGuardQueryRange({
      period: "custom",
      startDate: "2032-07-01",
      endDate: "2032-07-20",
    });
    expect((await repository.getGuardPeakPeriods({ range, bucket: "hour", limit: 3 }))[0]).toEqual({
      key: "2032-07-07 09:00:00",
      label: "2032-07-07 09:00:00",
      visitCount: 2,
    });
    expect((await repository.getGuardPeakPeriods({ range, bucket: "day", limit: 3 }))[0]).toEqual({
      key: "2032-07-07",
      label: "2032-07-07",
      visitCount: 3,
    });
    expect((await repository.getGuardPeakPeriods({ range, bucket: "weekday", limit: 7 }))[0]).toEqual({
      key: "3",
      label: "星期三",
      visitCount: 4,
    });
  });

  it("disambiguates visitors by phone suffix without exposing full phone numbers", async () => {
    await insertVisit({ entryTime: "2033-07-01 09:00:00", name: "张师傅", phone: "13800001111", plate: "粤A11111" });
    await insertVisit({ entryTime: "2033-07-02 09:00:00", name: "张师傅", phone: "13800001111", plate: "粤A11111" });
    await insertVisit({ entryTime: "2033-07-03 09:00:00", name: "张师傅", phone: "13900002222", plate: "粤B22222" });
    await insertVisit({ entryTime: "2033-07-04 09:00:00", name: "张师", phone: "13700003333" });
    const repository = new D1Repository(env.DB);
    const candidates = await repository.findGuardVisitorCandidates({ name: "张师傅", limit: 10 });
    expect(candidates).toHaveLength(2);
    expect(candidates.map((candidate) => candidate.phoneLast4)).toEqual(["2222", "1111"]);
    expect(JSON.stringify(candidates)).not.toContain("13800001111");

    const range = resolveGuardQueryRange({
      period: "custom", startDate: "2033-07-01", endDate: "2033-08-01",
    });
    const combined = await repository.getGuardVisitorStats({ range, name: "张师傅", recentLimit: 10 });
    expect(combined).toMatchObject({
      visitCount: 3,
      uniqueVehicleCount: 2,
      phoneLast4Options: ["1111", "2222"],
    });
    const selected = await repository.getGuardVisitorStats({
      range, name: "张师傅", phoneLast4: "1111", recentLimit: 1,
    });
    expect(selected).toMatchObject({ visitCount: 2, uniqueVehicleCount: 1, phoneLast4: "1111" });
    expect(selected.recentVisits).toHaveLength(1);
    expect(JSON.stringify(selected)).not.toContain("13800001111");
  });

  it("treats SQL and LIKE metacharacters as literal visitor-name text", async () => {
    await insertVisit({ entryTime: "2034-07-01 09:00:00", name: "正常访客" });
    const repository = new D1Repository(env.DB);
    expect(await repository.findGuardVisitorCandidates({ name: "' OR 1=1 --", limit: 20 })).toEqual([]);
    expect(await repository.findGuardVisitorCandidates({ name: "%", limit: 20 })).toEqual([]);
    expect(await repository.findGuardVisitorCandidates({ name: "_", limit: 20 })).toEqual([]);
    expect(await repository.findGuardVisitorCandidates({ name: "正常", limit: 20 })).toHaveLength(1);
  });
});

describe("internal guard query routes", () => {
  it("rejects a body over 16 KiB when Content-Length is absent", async () => {
    const request = new Request(
      "https://voice-agent-core.internal/internal/guard-query/visit-summary",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-guard-actor": "oversized-body@example.com",
        },
        body: JSON.stringify({ period: "today", padding: "测".repeat(6_000) }),
      },
    );
    request.headers.delete("content-length");
    expect(request.headers.has("content-length")).toBe(false);
    const response = await SELF.fetch(request);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Request body is too large" });
    const audit = await env.DB.prepare(
      "SELECT status, result_count FROM guard_agent_query_audit WHERE actor = ?",
    ).bind("oversized-body@example.com").first<{ status: string; result_count: number }>();
    expect(audit).toEqual({ status: "error", result_count: 0 });
  });

  it("requires an authenticated actor and strictly rejects unknown fields", async () => {
    const missingActor = await SELF.fetch(
      "https://voice-agent-core.internal/internal/guard-query/visit-summary",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ period: "today" }),
      },
    );
    expect(missingActor.status).toBe(400);

    const invalid = await post("/internal/guard-query/visit-summary", { period: "today", sql: "SELECT *" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: expect.stringContaining("Unknown request field") });
    const audits = await env.DB.prepare(
      `SELECT status, result_count, args_json, error FROM guard_agent_query_audit
       WHERE actor = ? ORDER BY created_at`,
    ).bind("guard@example.com").all<{
      status: string;
      result_count: number;
      args_json: string;
      error: string | null;
    }>();
    expect(audits.results).toHaveLength(1);
    expect(audits.results[0]).toMatchObject({ status: "error", result_count: 0, args_json: "{}" });
  });

  it("serves all four tools and writes result-only-count audits", async () => {
    await insertVisit({
      entryTime: "2035-07-01 09:00:00",
      name: "路由访客",
      phone: "13800001111",
      plate: "粤A11111",
    });
    const range = { period: "custom", start_date: "2035-07-01", end_date: "2035-08-01" };
    const actor = "route-suite@example.com";
    const responses = await Promise.all([
      post("/internal/guard-query/visit-summary", range, actor),
      post("/internal/guard-query/peak-period", { ...range, bucket: "hour" }, actor),
      post("/internal/guard-query/find-visitors", { name: "路由访客" }, actor),
      post("/internal/guard-query/visitor-stats", { ...range, name: "路由访客", phone_last4: "1111" }, actor),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(await responses[0].json()).toMatchObject({
      timezone: "Asia/Shanghai",
      range_start: "2035-07-01 00:00:00",
      range_end: "2035-08-01 00:00:00",
      visit_count: 1,
      unique_vehicle_count: 1,
    });
    expect(await responses[1].json()).toMatchObject({ bucket: "hour", periods: [{ visit_count: 1 }] });
    expect(await responses[2].json()).toMatchObject({
      candidates: [{ visitor_name: "路由访客", phone_last4: "1111", visit_count: 1 }],
    });
    const statsBody = await responses[3].json();
    expect(statsBody).toMatchObject({
      visitor_name: "路由访客",
      phone_last4: "1111",
      visit_count: 1,
      recent_visits: [{ plate_number: "粤A11111" }],
    });
    expect(JSON.stringify(statsBody)).not.toContain("13800001111");

    const audits = await env.DB.prepare(
      "SELECT actor, tool, args_json, result_count, status FROM guard_agent_query_audit WHERE actor = ? ORDER BY tool",
    ).bind(actor).all<{ actor: string; tool: string; args_json: string; result_count: number; status: string }>();
    expect(audits.results).toHaveLength(4);
    expect(audits.results.every((audit) => audit.actor === actor && audit.status === "success"))
      .toBe(true);
    expect(audits.results.every((audit) => !audit.args_json.includes("13800001111"))).toBe(true);
    expect(audits.results.every((audit) => !audit.args_json.includes("粤A11111"))).toBe(true);
  });
});
