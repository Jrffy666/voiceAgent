import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { D1Repository } from "../src/db/d1Repository";
import { StructuredRegistrationService } from "../src/services/structuredRegistrationService";

describe("D1Repository behavior", () => {
  it("keeps telephony call, event, and turn writes idempotent", async () => {
    const repository = new D1Repository(env.DB);
    const input = {
      provider: "mock",
      providerCallId: "provider-1",
      sessionId: crypto.randomUUID(),
      callerNumber: "13800001234",
      calleeNumber: "1000",
      startedAt: "2026-07-10T04:00:00.000Z",
    };
    const started = await repository.startTelephonyCall(input);
    expect(started.created).toBe(true);
    expect((await repository.startTelephonyCall(input)).created).toBe(false);

    const eventInput = {
      callId: started.call.call_id,
      providerEventId: "event-1",
      eventType: "answered" as const,
      occurredAt: "2026-07-10T04:00:01.000Z",
      rawPayloadJson: "{}",
    };
    expect((await repository.recordTelephonyEvent(eventInput)).created).toBe(true);
    expect((await repository.recordTelephonyEvent(eventInput)).created).toBe(false);

    const turnInput = {
      callId: started.call.call_id,
      turnIndex: 1,
      status: "completed" as const,
      transcript: "hello",
      startedAt: "2026-07-10T04:00:02.000Z",
    };
    expect((await repository.recordTelephonyTurn(turnInput)).created).toBe(true);
    expect((await repository.recordTelephonyTurn(turnInput)).created).toBe(false);
  });

  it("persists a Vapi registration once across webhook retries", async () => {
    const repository = new D1Repository(env.DB);
    const registrationsBefore = (await repository.listRegistrations()).length;
    const notificationsBefore = (await repository.listNotifications()).length;
    const callsBefore = (await repository.listTelephonyCalls()).length;
    const queued: string[] = [];
    const service = new StructuredRegistrationService(
      repository,
      "wecom_webhook",
      { enqueue: async (notificationId) => { queued.push(notificationId); } },
    );
    const input = {
      providerCallId: "vapi-call-1",
      toolCallId: "vapi-tool-1",
      toolName: "submit_visitor_registration",
      parameters: {
        visitor_name: "Visitor One",
        plate_number: "A12345",
        target_company: "Example Co",
        phone: "13800001234",
        visit_reason: "delivery",
      },
      callerNumber: "+8613800001234",
      callStartedAt: "2026-07-10T04:00:00.000Z",
    };

    const first = await service.register(input);
    const duplicate = await service.register(input);

    expect(first.ok).toBe(true);
    expect(duplicate).toEqual(first);
    expect(queued).toHaveLength(1);
    expect(await repository.listRegistrations()).toHaveLength(registrationsBefore + 1);
    expect(await repository.listNotifications()).toHaveLength(notificationsBefore + 1);
    expect(await repository.listTelephonyCalls()).toHaveLength(callsBefore + 1);
  });

  it("reuses one registration for a second Vapi tool call on the same call", async () => {
    const repository = new D1Repository(env.DB);
    const registrationsBefore = (await repository.listRegistrations()).length;
    const notificationsBefore = (await repository.listNotifications()).length;
    const service = new StructuredRegistrationService(
      repository,
      "wecom_webhook",
      { enqueue: async () => undefined },
    );
    const base = {
      providerCallId: "vapi-call-2",
      toolName: "submit_visitor_registration",
      parameters: {
        plateNumber: "B12345",
        targetCompany: "Example Co",
        phoneNumber: "13900001234",
        visitReason: "meeting",
      },
    };

    const first = await service.register({ ...base, toolCallId: "vapi-tool-2a" });
    const second = await service.register({ ...base, toolCallId: "vapi-tool-2b" });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.code).toBe("already_registered");
      expect(second.registration_id).toBe(first.registration_id);
      expect(second.notification_id).toBe(first.notification_id);
    }
    expect(await repository.listRegistrations()).toHaveLength(registrationsBefore + 1);
    expect(await repository.listNotifications()).toHaveLength(notificationsBefore + 1);
  });

  it("rejects incomplete Vapi data without creating cloud state", async () => {
    const repository = new D1Repository(env.DB);
    const registrationsBefore = (await repository.listRegistrations()).length;
    const notificationsBefore = (await repository.listNotifications()).length;
    const callsBefore = (await repository.listTelephonyCalls()).length;
    const service = new StructuredRegistrationService(
      repository,
      "wecom_webhook",
      { enqueue: async () => undefined },
    );

    const result = await service.register({
      providerCallId: "vapi-call-invalid",
      toolCallId: "vapi-tool-invalid",
      toolName: "submit_visitor_registration",
      parameters: { phone: "not-a-phone" },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing_fields).toContain("plate_number");
    expect(await repository.listTelephonyCalls()).toHaveLength(callsBefore);
    expect(await repository.listRegistrations()).toHaveLength(registrationsBefore);
    expect(await repository.listNotifications()).toHaveLength(notificationsBefore);
  });

  it("rejects reuse of one Vapi tool call ID with different data", async () => {
    const repository = new D1Repository(env.DB);
    const registrationsBefore = (await repository.listRegistrations()).length;
    const service = new StructuredRegistrationService(
      repository,
      "wecom_webhook",
      { enqueue: async () => undefined },
    );
    const input = {
      providerCallId: "vapi-call-3",
      toolCallId: "vapi-tool-3",
      toolName: "submit_visitor_registration",
      parameters: {
        plate_number: "C12345",
        target_company: "Example Co",
        phone: "13700001234",
        visit_reason: "delivery",
      },
    };
    await service.register(input);

    await expect(service.register({
      ...input,
      parameters: { ...input.parameters, phone: "13600001234" },
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(await repository.listRegistrations()).toHaveLength(registrationsBefore + 1);
  });

  it("handles the private Vapi registration route end to end", async () => {
    const response = await SELF.fetch("https://voice-agent-core.internal/internal/vapi/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider_call_id: "vapi-route-call",
        tool_call_id: "vapi-route-tool",
        tool_name: "submit_visitor_registration",
        parameters: {
          plate_number: "D12345",
          target_company: "Example Co",
          phone: "13500001234",
          visit_reason: "meeting",
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, code: "registered" });
    const repository = new D1Repository(env.DB);
    expect((await repository.getTelephonyCallByProvider("vapi", "vapi-route-call"))?.provider_call_id)
      .toBe("vapi-route-call");
  });

  it("normalizes a Vapi status event through the private Core route", async () => {
    const response = await SELF.fetch("https://voice-agent-core.internal/internal/vapi/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider_event_id: "vapi-route-event-1",
        provider_call_id: "vapi-route-event-call",
        message_type: "status-update",
        status: "in-progress",
        occurred_at: "2026-07-10T04:00:01.000Z",
        call_started_at: "2026-07-10T04:00:00.000Z",
        summary: {},
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, event_recorded: true });
    const repository = new D1Repository(env.DB);
    expect((await repository.getTelephonyCallByProvider("vapi", "vapi-route-event-call"))?.status)
      .toBe("answered");
  });
});
