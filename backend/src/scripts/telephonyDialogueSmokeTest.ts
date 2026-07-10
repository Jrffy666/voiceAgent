import {
  buildTelephonyCompletionReply,
  buildTelephonyMissingFieldsReply,
  buildTelephonyRejectedFieldReply,
} from "../domain/telephonyDialoguePolicy";
import type { NotificationSender } from "../adapters/notifications";
import { MemoryRepository } from "../db/memoryRepository";
import { ChatService, type AiAgentLike } from "../services/chatService";
import type { AiAgentChatRequest, AiAgentChatResponse } from "../types";

function assertEqual(actual: string | null, expected: string, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

assertEqual(
  buildTelephonyMissingFieldsReply(["phone"]),
  "好的，请再报一下您的手机号。",
  "phone-only prompt",
);
assertEqual(
  buildTelephonyMissingFieldsReply(["plate_number", "target_company", "visit_reason", "phone"]),
  "还需要车牌号、访问单位和来访事由，请一起告诉我。",
  "first-turn prompt",
);
assertEqual(
  buildTelephonyRejectedFieldReply({ phone: "123: 手机号格式不正确" }),
  "刚才的手机号没有确认清楚，请重新说一遍。",
  "rejected-field prompt",
);
assertEqual(
  buildTelephonyCompletionReply({
    plate_number: "沪A12345",
    target_company: "他山科技",
    visit_reason: "送货",
    phone: "13800001234",
  }),
  "已登记沪A12345前往他山科技，事由是送货，手机号尾号1234。正在通知门岗，请稍等。",
  "completion summary",
);

class CompleteAiAgent implements AiAgentLike {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "信息完整。",
      fields: {
        plate_number: "沪A12345",
        target_company: "他山科技",
        visit_reason: "送货",
        phone: "13800001234",
      },
      latency_ms: 1,
      model_device: "mock",
      model_id: "mock",
    };
  }
}

async function verifyTelephonyChatFlow(): Promise<void> {
  const notificationSender: NotificationSender = {
    channel: "test",
    async send() {
      return { status: "sent", sentAt: "2026-07-10 12:00:00" };
    },
  };
  const service = new ChatService(new MemoryRepository(), new CompleteAiAgent(), notificationSender);

  const result = await service.handleChat({
    user_message: "沪A12345，去他山科技送货，手机号13800001234",
    channel: "telephony",
  });

  assertEqual(
    result.reply,
    "已登记沪A12345前往他山科技，事由是送货，手机号尾号1234。正在通知门岗，请稍等。",
    "telephony service reply",
  );
  if (result.notification?.status !== "sent") {
    throw new Error(`telephony completion side effects failed: ${JSON.stringify(result)}`);
  }
}

void verifyTelephonyChatFlow().then(() => {
  console.log("Telephony dialogue smoke test passed.");
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
