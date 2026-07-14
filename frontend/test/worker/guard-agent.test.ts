import { describe, expect, it, vi } from "vitest";

import {
  GuardIdentityError,
  guardActorFromIdentity,
  guardAgentInstanceName,
  isGuardAgentPath,
  prepareGuardAgentRequest,
} from "../../worker/guard-identity";
import { callGuardAnalytics, guardToolPaths } from "../../worker/guard-tools";
import {
  GuardAgentConfigurationError,
  guardSystemPrompt,
  qwenApiKey,
  qwenBaseUrl,
} from "../../worker/guard-policy";

describe("guard agent identity routing", () => {
  it("derives a stable, isolated instance name from verified Access identity", async () => {
    const actor = guardActorFromIdentity({ sub: "access-user-1", email: "guard@example.com" });
    expect(actor).toBe("sub:access-user-1");
    await expect(guardAgentInstanceName(actor)).resolves.toBe(await guardAgentInstanceName(actor));
    expect(await guardAgentInstanceName(actor)).not.toBe(
      await guardAgentInstanceName(guardActorFromIdentity({ sub: "access-user-2" })),
    );
  });

  it("falls back to normalized email and rejects identities without either claim", () => {
    expect(guardActorFromIdentity({ email: " Guard@Example.COM " })).toBe("email:guard@example.com");
    expect(() => guardActorFromIdentity({})).toThrow(GuardIdentityError);
  });

  it("accepts only the fixed custom base path", () => {
    expect(isGuardAgentPath("/api/guard-agent")).toBe(true);
    expect(isGuardAgentPath("/api/guard-agent/user-chosen-instance")).toBe(false);
    expect(isGuardAgentPath("/agents/guard-query-agent/user-chosen-instance")).toBe(false);
  });

  it("rewrites the base path and removes edge credentials before routing to the DO", () => {
    const request = new Request("https://console.example.com/api/guard-agent?x=1", {
      headers: {
        Authorization: "Bearer private",
        "Cf-Access-Jwt-Assertion": "access-jwt",
        Cookie: "CF_Authorization=cookie",
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": "agents",
        "X-Api-Key": "private-key",
      },
    });

    const routed = prepareGuardAgentRequest(request, "guard-safe-hash");
    expect(new URL(routed.url).pathname).toBe("/agents/guard-query-agent/guard-safe-hash");
    expect(new URL(routed.url).search).toBe("?x=1");
    expect(routed.headers.get("authorization")).toBeNull();
    expect(routed.headers.get("cf-access-jwt-assertion")).toBeNull();
    expect(routed.headers.get("cookie")).toBeNull();
    expect(routed.headers.get("x-api-key")).toBeNull();
    expect(routed.headers.get("upgrade")).toBe("websocket");
    expect(routed.headers.get("sec-websocket-protocol")).toBe("agents");
  });
});

describe("guard analytics service binding client", () => {
  it("calls only the selected internal path with actor identity and JSON", async () => {
    const fetch = vi.fn(async (request: Request) =>
      Response.json({ timezone: "Asia/Shanghai", visit_count: 3, unique_vehicle_count: 2 }),
    );
    const api = { fetch } as Fetcher;

    await callGuardAnalytics(
      { api, actor: "sub:guard-1" },
      guardToolPaths.visitSummary,
      { period: "this_week" },
    );

    expect(fetch).toHaveBeenCalledOnce();
    const request = fetch.mock.calls[0]?.[0];
    expect(request).toBeInstanceOf(Request);
    expect(new URL(request!.url).pathname).toBe("/internal/guard-query/visit-summary");
    expect(request!.headers.get("x-guard-actor")).toBe("sub:guard-1");
    expect(request!.headers.get("content-type")).toBe("application/json");
    await expect(request!.json()).resolves.toEqual({ period: "this_week" });
  });
});

describe("guard language-model boundary", () => {
  it("rejects an insecure personal Qwen endpoint", () => {
    expect(() => qwenBaseUrl("http://127.0.0.1:8001/v1"))
      .toThrow(GuardAgentConfigurationError);
    expect(qwenBaseUrl("https://qwen.example.com/v1/"))
      .toBe("https://qwen.example.com/v1");
    expect(() => qwenApiKey("too-short")).toThrow(GuardAgentConfigurationError);
  });

  it("keeps database claims behind tools and forbids invented results", () => {
    const prompt = guardSystemPrompt("2026年7月14日 12:00:00");
    expect(prompt).toContain("必须来自本轮工具结果");
    expect(prompt).toContain("不执行写入、删除、放行或任意 SQL");
    expect(prompt).toContain("手机号后四位");
  });
});
