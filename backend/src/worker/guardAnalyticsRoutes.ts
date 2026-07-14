import { nowChinaTimeText } from "../domain/fields";
import type {
  GuardPeakBucket,
  GuardQueryPeriod,
  GuardQueryTool,
} from "../db/repositoryContracts";
import { D1Repository } from "../db/d1Repository";
import {
  GuardAnalyticsService,
  type GuardRangeInput,
} from "../services/guardAnalyticsService";
import { HttpError } from "../utils/httpError";

const ROUTES = {
  "/internal/guard-query/visit-summary": "visit_summary",
  "/internal/guard-query/peak-period": "peak_period",
  "/internal/guard-query/find-visitors": "find_visitors",
  "/internal/guard-query/visitor-stats": "visitor_stats",
} as const satisfies Record<string, GuardQueryTool>;

const PERIODS = new Set<GuardQueryPeriod>([
  "today",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "custom",
]);
const BUCKETS = new Set<GuardPeakBucket>(["hour", "day", "weekday"]);

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > 16 * 1024) throw new HttpError(413, "Request body is too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 16 * 1024) {
    throw new HttpError(413, "Request body is too large");
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (!isRecord(value)) throw new HttpError(400, "Request body must be a JSON object");
  return value;
}

function assertAllowedKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedKeys = new Set(allowed);
  const unknown = Object.keys(body).filter((key) => !allowedKeys.has(key));
  if (unknown.length > 0) throw new HttpError(400, `Unknown request field: ${unknown[0]}`);
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `\`${field}\` is required`);
  const result = value.trim();
  if (result.length > maxLength) throw new HttpError(400, `\`${field}\` is too long`);
  if (/[\u0000-\u001f\u007f]/.test(result)) throw new HttpError(400, `\`${field}\` contains invalid characters`);
  return result;
}

function optionalDate(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > 19) {
    throw new HttpError(400, `\`${field}\` must be a date string`);
  }
  return value.trim();
}

function positiveInteger(value: unknown, field: string, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > maximum) {
    throw new HttpError(400, `\`${field}\` must be an integer from 1 to ${maximum}`);
  }
  return value as number;
}

function rangeInput(body: Record<string, unknown>): GuardRangeInput {
  if (typeof body.period !== "string" || !PERIODS.has(body.period as GuardQueryPeriod)) {
    throw new HttpError(400, "`period` is invalid");
  }
  return {
    period: body.period as GuardQueryPeriod,
    startDate: optionalDate(body.start_date, "start_date"),
    endDate: optionalDate(body.end_date, "end_date"),
  };
}

function actorFromRequest(request: Request): string {
  return requiredText(request.headers.get("x-guard-actor"), "x-guard-actor", 200);
}

async function auditError(
  repository: D1Repository,
  input: {
    actor: string;
    tool: GuardQueryTool;
    args: Record<string, unknown>;
    startedAt: number;
    error: unknown;
  },
): Promise<void> {
  try {
    await repository.recordGuardQueryAudit({
      actor: input.actor,
      tool: input.tool,
      argsJson: JSON.stringify(input.args),
      resultCount: 0,
      durationMs: Math.max(0, Math.round(performance.now() - input.startedAt)),
      status: "error",
      error: (input.error instanceof Error ? input.error.message : "Unknown error").slice(0, 500),
      createdAt: nowChinaTimeText(),
    });
  } catch (auditFailure) {
    console.error(JSON.stringify({
      event: "guard_query_error_audit_failed",
      tool: input.tool,
      error: auditFailure instanceof Error ? auditFailure.message : String(auditFailure),
    }));
  }
}

export async function handleGuardAnalyticsRoute(
  request: Request,
  repository: D1Repository,
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  const tool = ROUTES[pathname as keyof typeof ROUTES];
  if (!tool) return null;
  const actor = actorFromRequest(request);
  const startedAt = performance.now();
  let auditArgs: Record<string, unknown> = {};
  try {
    if (request.method !== "POST") throw new HttpError(405, "Method Not Allowed");
    const body = await requestJson(request);
    const service = new GuardAnalyticsService(repository);

    if (tool === "visit_summary") {
      assertAllowedKeys(body, ["period", "start_date", "end_date"]);
      const range = rangeInput(body);
      auditArgs = { period: range.period, start_date: range.startDate, end_date: range.endDate };
      const result = await service.visitSummary(range);
      await repository.recordGuardQueryAudit({
        actor, tool, argsJson: JSON.stringify(auditArgs), resultCount: result.summary.visitCount,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)), status: "success",
        createdAt: nowChinaTimeText(),
      });
      return json({
        timezone: result.range.timezone,
        range_start: result.range.start,
        range_end: result.range.end,
        visit_count: result.summary.visitCount,
        unique_vehicle_count: result.summary.uniqueVehicleCount,
      });
    }

    if (tool === "peak_period") {
      assertAllowedKeys(body, ["period", "start_date", "end_date", "bucket", "limit"]);
      const range = rangeInput(body);
      if (typeof body.bucket !== "string" || !BUCKETS.has(body.bucket as GuardPeakBucket)) {
        throw new HttpError(400, "`bucket` is invalid");
      }
      const bucket = body.bucket as GuardPeakBucket;
      const limit = positiveInteger(body.limit, "limit", 5, 24);
      auditArgs = { period: range.period, start_date: range.startDate, end_date: range.endDate, bucket, limit };
      const result = await service.peakPeriods({ ...range, bucket, limit });
      await repository.recordGuardQueryAudit({
        actor, tool, argsJson: JSON.stringify(auditArgs), resultCount: result.periods.length,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)), status: "success",
        createdAt: nowChinaTimeText(),
      });
      return json({
        timezone: result.range.timezone,
        range_start: result.range.start,
        range_end: result.range.end,
        bucket: result.bucket,
        periods: result.periods.map((period) => ({
          key: period.key,
          label: period.label,
          visit_count: period.visitCount,
        })),
      });
    }

    if (tool === "find_visitors") {
      assertAllowedKeys(body, ["name", "limit"]);
      const name = requiredText(body.name, "name", 80);
      const limit = positiveInteger(body.limit, "limit", 10, 20);
      auditArgs = { name, limit };
      const candidates = await service.findVisitors({ name, limit });
      await repository.recordGuardQueryAudit({
        actor, tool, argsJson: JSON.stringify(auditArgs), resultCount: candidates.length,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)), status: "success",
        createdAt: nowChinaTimeText(),
      });
      return json({ candidates: candidates.map((candidate) => ({
        visitor_name: candidate.visitorName,
        phone_last4: candidate.phoneLast4,
        visit_count: candidate.visitCount,
        last_visit_time: candidate.lastVisitTime,
      })) });
    }

    assertAllowedKeys(body, ["period", "start_date", "end_date", "name", "phone_last4", "recent_limit"]);
    const range = rangeInput(body);
    const name = requiredText(body.name, "name", 80);
    const phoneLast4 = body.phone_last4 === undefined
      ? undefined
      : requiredText(body.phone_last4, "phone_last4", 4);
    if (phoneLast4 !== undefined && !/^\d{4}$/.test(phoneLast4)) {
      throw new HttpError(400, "`phone_last4` must contain exactly four digits");
    }
    const recentLimit = positiveInteger(body.recent_limit, "recent_limit", 5, 20);
    auditArgs = {
      period: range.period,
      start_date: range.startDate,
      end_date: range.endDate,
      name,
      phone_last4: phoneLast4,
      recent_limit: recentLimit,
    };
    const result = await service.visitorStats({ ...range, name, phoneLast4, recentLimit });
    await repository.recordGuardQueryAudit({
      actor, tool, argsJson: JSON.stringify(auditArgs), resultCount: result.stats.visitCount,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)), status: "success",
      createdAt: nowChinaTimeText(),
    });
    return json({
      timezone: result.range.timezone,
      range_start: result.range.start,
      range_end: result.range.end,
      visitor_name: result.stats.visitorName,
      phone_last4: result.stats.phoneLast4,
      phone_last4_options: result.stats.phoneLast4Options,
      visit_count: result.stats.visitCount,
      unique_vehicle_count: result.stats.uniqueVehicleCount,
      last_visit_time: result.stats.lastVisitTime,
      recent_visits: result.stats.recentVisits.map((visit) => ({
        plate_number: visit.plateNumber,
        target_company: visit.targetCompany,
        visit_reason: visit.visitReason,
        entry_time: visit.entryTime,
      })),
    });
  } catch (error) {
    await auditError(repository, { actor, tool, args: auditArgs, startedAt, error });
    throw error;
  }
}
