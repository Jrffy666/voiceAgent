import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const endpoint = "https://example.com/webhooks/vapi";

function webhook(body: unknown, secret = "test-vapi-secret"): Request {
  return new Request(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("Vapi ingress Worker", () => {
  it("keeps liveness public and rejects unauthenticated webhooks", async () => {
    expect((await SELF.fetch("https://example.com/live")).status).toBe(200);
    const response = await SELF.fetch(new Request(endpoint, { method: "POST", body: "{}" }));
    expect(response.status).toBe(401);
  });

  it("authenticates and forwards a registration tool call to Core", async () => {
    const response = await SELF.fetch(webhook({
      message: {
        type: "tool-calls",
        call: {
          id: "vapi-call-test",
          createdAt: "2026-07-10T04:00:00.000Z",
          customer: { number: "+8613800001234" },
          phoneNumber: { number: "+8610000" },
        },
        toolCallList: [
          {
            id: "tool-call-test",
            name: "submit_visitor_registration",
            arguments: JSON.stringify({
              plate_number: "A12345",
              target_company: "Example Co",
              phone: "13800001234",
              visit_reason: "delivery",
            }),
          },
        ],
      },
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as { results: Array<{ result: string }> };
    const result = JSON.parse(body.results[0].result) as {
      received: Record<string, unknown>;
    };
    expect(result.received.provider_call_id).toBe("vapi-call-test");
    expect(result.received.tool_call_id).toBe("tool-call-test");
    expect(result.received.parameters).toMatchObject({ phone: "13800001234" });
  });

  it("forwards supported lifecycle events with a stable provider event ID", async () => {
    const response = await SELF.fetch(webhook({
      message: {
        type: "status-update",
        status: "in-progress",
        timestamp: "2026-07-10T04:00:01.000Z",
        call: { id: "vapi-call-event", createdAt: "2026-07-10T04:00:00.000Z" },
      },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("rejects oversized webhook bodies before parsing", async () => {
    const response = await SELF.fetch(webhook({
      message: { type: "ignored", padding: "x".repeat(1025 * 1024) },
    }));
    expect(response.status).toBe(413);
  });
});
