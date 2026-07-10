import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type { NotificationSender } from "../src/adapters/notifications";
import { D1Repository } from "../src/db/d1Repository";
import { ChatService } from "../src/services/chatService";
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
});
