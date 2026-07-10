import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import type { NotificationSender } from "../src/adapters/notifications/notificationSender";
import { D1Repository } from "../src/db/d1Repository";
import { ChatService } from "../src/services/chatService";
import { StructuredRegistrationService } from "../src/services/structuredRegistrationService";
import type { AiAgentChatRequest, AiAgentChatResponse } from "../src/types";

class CompleteAgent {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "complete",
      fields: {
        plate_number: "A12345",
        target_company: "Example Co",
        phone: "13800001234",
        visit_reason: "delivery",
      },
      latency_ms: 5,
      model_device: "local",
      model_id: "test-model",
    };
  }
}

const sender: NotificationSender = {
  channel: "local_console",
  async send() {
    throw new Error("Queue mode must not send inline");
  },
};

describe("D1Repository behavior", () => {
  it("persists a complete chat atomically and enqueues notification work", async () => {
    const repository = new D1Repository(env.DB);
    const queued: string[] = [];
    const service = new ChatService(
      repository,
      new CompleteAgent(),
      sender,
      { enqueue: async (notificationId) => { queued.push(notificationId); } },
    );

    const result = await service.handleChat({ user_message: "register" });

    expect(result.session_status).toBe("completed");
    expect(result.notification?.status).toBe("pending");
    expect(queued).toEqual([result.notification?.notification_id]);
    expect(await repository.listConversationTurns(result.session_id)).toHaveLength(1);
    expect((await repository.getSession(result.session_id))?.status).toBe("completed");
    expect((await repository.getRegistrationBySession(result.session_id))?.phone).toBe("13800001234");
  });

  it("rolls back every write when one statement in a chat commit fails", async () => {
    const repository = new D1Repository(env.DB);
    const session = await repository.createSession();
    await expect(
      repository.commitChatTurn({
        session: { sessionId: session.session_id, status: "invalid" as never, fields: {} },
        turn: {
          sessionId: session.session_id,
          userMessage: "input",
          agentReply: "reply",
          fields: {},
          missingFields: [],
          fieldConfidence: {},
          rejectedFields: {},
        },
      }),
    ).rejects.toThrow();

    expect(await repository.listConversationTurns(session.session_id)).toEqual([]);
    expect((await repository.getSession(session.session_id))?.status).toBe("collecting");
  });

  it("claims retryable notifications once and never regresses sent state", async () => {
    const repository = new D1Repository(env.DB);
    const service = new ChatService(
      repository,
      new CompleteAgent(),
      sender,
      { enqueue: async () => undefined },
    );
    const result = await service.handleChat({ user_message: "register" });
    const notificationId = result.notification!.notification_id;

    expect(await repository.claimNotificationForDelivery({ notificationId, retryDelaySeconds: 60 })).not.toBeNull();
    expect(await repository.claimNotificationForDelivery({ notificationId, retryDelaySeconds: 60 })).toBeNull();
    await repository.updateNotificationStatus({
      notificationId,
      status: "sent",
      sentAt: "2026-07-10 12:00:00",
    });
    await repository.updateNotificationStatus({
      notificationId,
      status: "failed",
      failureReason: "late duplicate",
    });
    expect((await repository.getNotification(notificationId))?.status).toBe("sent");
  });

  it("serializes work for the same session", async () => {
    const repository = new D1Repository(env.DB);
    const order: string[] = [];
    await Promise.all([
      repository.withSessionLock("shared", async () => {
        order.push("first-start");
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push("first-end");
      }),
      repository.withSessionLock("shared", async () => { order.push("second"); }),
    ]);
    expect(order).toEqual(["first-start", "first-end", "second"]);
  });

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
