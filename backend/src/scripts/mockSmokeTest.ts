import crypto from "node:crypto";
import http from "node:http";

import type { NotificationSender } from "../adapters/notifications";
import { AiAgentClient } from "../clients/aiAgentClient";
import { ChatService, type ChatRepository, type TtsLike } from "../services/chatService";
import { retryDueNotifications } from "../services/notificationRetryService";
import type {
  AiAgentChatRequest,
  AiAgentChatResponse,
  ChatTurn,
  ConversationTurnRow,
  GuardNotificationRow,
  SessionStatus,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
} from "../types";
import { HttpError } from "../utils/httpError";
import { parseJson, stringifyJson } from "../utils/json";

class MockAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，信息已登记，已通知门卫，请稍等放行。",
      fields: {
        visitor_name: null,
        plate_number: "沪A12345",
        target_company: "蓝色鲸鱼科技",
        phone: "13800001234",
        visit_reason: "送货",
      },
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class InvalidFieldsAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，信息已登记，已通知门卫，请稍等放行。",
      fields: {
        visitor_name: null,
        plate_number: "沪A12345",
        target_company: "蓝色鲸鱼科技",
        phone: "123",
        visit_reason: "送货",
      },
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class RuleCandidateAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，信息已登记，已通知门卫，请稍等放行。",
      fields: {},
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class StaleQuestionAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，请问您这次送货是送到哪个公司的仓库呢？",
      fields: {},
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class RepeatingMissingPhoneAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，李师傅，那您来他山科技送货，车牌是沪 B900733，麻烦您报个手机号和具体事由，我登记一下。",
      fields: {},
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class ModelPreferredAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "收到，还需要车牌号。",
      fields: {
        target_company: "有限",
        phone: "13533779338",
        visit_reason: "送货",
      },
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class CorrectionAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    return {
      session_id: payload.session_id,
      reply: "好的，我帮您把手机号改一下。",
      fields: {
        phone: "13900001234",
      },
      latency_ms: 12,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class SlowFieldAiAgentClient {
  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    if (payload.user_message === "phone") {
      await sleep(30);
      return {
        session_id: payload.session_id,
        reply: "手机号已记录。",
        fields: {
          phone: "13800001234",
        },
        latency_ms: 30,
        model_device: "mock",
        model_id: "mock",
        raw_model_output: "{}",
      };
    }

    return {
      session_id: payload.session_id,
      reply: "好的，信息已登记，已通知门卫，请稍等放行。",
      fields: {
        plate_number: "沪A12345",
        target_company: "蓝色鲸鱼科技",
        visit_reason: "送货",
      },
      latency_ms: 1,
      model_device: "mock",
      model_id: "mock",
      raw_model_output: "{}",
    };
  }
}

class MockNotificationSender implements NotificationSender {
  readonly channel = "local_console";

  async send() {
    return {
      status: "sent" as const,
      sentAt: "2026-06-24 16:00:01",
    };
  }
}

class FailingNotificationSender implements NotificationSender {
  readonly channel = "wecom_webhook";

  async send() {
    return {
      status: "failed" as const,
      failureReason: "mock webhook failure",
    };
  }
}

class SuccessfulWecomNotificationSender implements NotificationSender {
  readonly channel = "wecom_webhook";

  async send() {
    return {
      status: "sent" as const,
      sentAt: "2026-06-24 16:01:00",
    };
  }
}

class MockTtsClient implements TtsLike {
  async synthesize(input: { text: string; speaker?: string | null; instruct?: string | null }) {
    return {
      ok: true,
      provider: "qwen3-tts",
      model_id: "mock-tts",
      speaker: input.speaker || "Vivian",
      language: "Chinese",
      audio_url: "http://127.0.0.1:8002/media/tts/mock.wav",
      filename: "mock.wav",
      sample_rate: 24000,
      duration_sec: 1.25,
      latency_ms: 10,
      cached: false,
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

class MemoryRepository implements ChatRepository {
  sessions = new Map<string, VisitorSessionRow>();
  turns = new Map<string, ConversationTurnRow[]>();
  registrations = new Map<string, VisitorRegistrationRow>();
  notifications = new Map<string, GuardNotificationRow>();
  private readonly sessionLocks = new Map<string, Promise<void>>();

  async withSessionLock<T>(sessionId: string, callback: (repository: ChatRepository) => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.sessionLocks.set(sessionId, current);

    await previous.catch(() => undefined);
    try {
      return await callback(this);
    } finally {
      release();
      if (this.sessionLocks.get(sessionId) === current) {
        this.sessionLocks.delete(sessionId);
      }
    }
  }

  async createSession(sessionId = crypto.randomUUID()): Promise<VisitorSessionRow> {
    const now = "2026-06-24 16:00:00";
    const session: VisitorSessionRow = {
      session_id: sessionId,
      status: "collecting",
      current_fields_json: "{}",
      model_id: null,
      model_device: null,
      started_at: now,
      last_activity_at: now,
      completed_at: null,
      failure_reason: null,
      created_at: now,
      updated_at: now,
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  async getSession(sessionId: string): Promise<VisitorSessionRow | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  getSessionFields(session: VisitorSessionRow): VisitorFields {
    return parseJson<VisitorFields>(session.current_fields_json, {});
  }

  async getRecentHistory(sessionId: string): Promise<ChatTurn[]> {
    return (this.turns.get(sessionId) ?? []).flatMap((turn) => [
      { role: "user" as const, content: turn.user_message },
      { role: "assistant" as const, content: turn.agent_reply },
    ]);
  }

  async getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null> {
    return this.registrations.get(sessionId) ?? null;
  }

  async markSessionFailed(sessionId: string, failureReason: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = "failed";
      session.failure_reason = failureReason;
    }
  }

  async updateSession(input: {
    sessionId: string;
    status: SessionStatus;
    fields: VisitorFields;
    modelId?: string | null;
    modelDevice?: string | null;
  }): Promise<void> {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${input.sessionId}`);
    }
    session.status = input.status;
    session.current_fields_json = stringifyJson(input.fields);
    session.model_id = input.modelId ?? null;
    session.model_device = input.modelDevice ?? null;
  }

  async createRegistration(input: {
    sessionId: string;
    fields: Required<Pick<VisitorFields, "plate_number" | "target_company" | "phone" | "visit_reason" | "entry_time">> &
      Pick<VisitorFields, "visitor_name" | "plate_region_type" | "plate_verification_note">;
  }): Promise<VisitorRegistrationRow> {
    const existing = this.registrations.get(input.sessionId);
    if (existing) {
      return existing;
    }
    const registration: VisitorRegistrationRow = {
      registration_id: crypto.randomUUID(),
      session_id: input.sessionId,
      visitor_name: input.fields.visitor_name ?? null,
      plate_number: input.fields.plate_number!,
      plate_region_type: input.fields.plate_region_type ?? "mainland",
      plate_verification_note: input.fields.plate_verification_note ?? null,
      target_company: input.fields.target_company!,
      phone: input.fields.phone!,
      visit_reason: input.fields.visit_reason!,
      entry_time: input.fields.entry_time!,
      status: "completed",
      created_at: input.fields.entry_time!,
      updated_at: input.fields.entry_time!,
    };
    this.registrations.set(input.sessionId, registration);
    return registration;
  }

  async createNotification(input: {
    registrationId: string;
    sessionId: string;
    channel: string;
    message: string;
    status: "pending" | "sent" | "failed";
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow> {
    const existing = this.notifications.get(input.registrationId);
    if (existing) {
      return existing;
    }
    const notification: GuardNotificationRow = {
      notification_id: crypto.randomUUID(),
      registration_id: input.registrationId,
      session_id: input.sessionId,
      channel: input.channel,
      message: input.message,
      status: input.status,
      failure_reason: input.failureReason ?? null,
      attempt_count: 0,
      last_attempt_at: null,
      next_retry_at: null,
      created_at: input.sentAt ?? "2026-06-24 16:00:00",
      sent_at: input.sentAt ?? null,
    };
    this.notifications.set(input.registrationId, notification);
    return notification;
  }

  async updateNotificationStatus(input: {
    notificationId: string;
    status: "sent" | "failed";
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow> {
    for (const notification of this.notifications.values()) {
      if (notification.notification_id === input.notificationId) {
        notification.status = input.status;
        notification.failure_reason = input.failureReason ?? null;
        notification.sent_at = input.sentAt ?? null;
        notification.next_retry_at = input.status === "sent" ? null : (notification.next_retry_at ?? "2026-06-24 16:00:00");
        return notification;
      }
    }
    throw new Error(`Notification not found: ${input.notificationId}`);
  }

  async claimRetryableNotifications(input: {
    channel: string;
    limit?: number;
    retryDelaySeconds?: number;
  }): Promise<GuardNotificationRow[]> {
    const limit = input.limit ?? 20;
    const claimed = [...this.notifications.values()]
      .filter(
        (notification) =>
          notification.channel === input.channel &&
          (notification.status === "pending" || notification.status === "failed") &&
          (notification.next_retry_at === null || notification.next_retry_at <= "2026-06-24 16:00:00"),
      )
      .slice(0, limit);

    for (const notification of claimed) {
      notification.attempt_count += 1;
      notification.last_attempt_at = "2026-06-24 16:00:00";
      notification.next_retry_at = `2026-06-24 16:0${input.retryDelaySeconds ? 1 : 0}:00`;
    }

    return claimed;
  }

  async insertConversationTurn(input: {
    sessionId: string;
    userMessage: string;
    agentReply: string;
    fields: VisitorFields;
    missingFields: string[];
    fieldConfidence: Record<string, number>;
    rejectedFields: Record<string, string>;
    nextAction?: string | null;
    rawModelOutput?: string | null;
    modelId?: string | null;
    latencyMs?: number | null;
  }): Promise<ConversationTurnRow> {
    const turns = this.turns.get(input.sessionId) ?? [];
    const turn: ConversationTurnRow = {
      turn_id: crypto.randomUUID(),
      session_id: input.sessionId,
      turn_index: turns.length + 1,
      user_message: input.userMessage,
      agent_reply: input.agentReply,
      fields_snapshot_json: stringifyJson(input.fields),
      missing_fields_json: stringifyJson(input.missingFields),
      field_confidence_json: stringifyJson(input.fieldConfidence),
      rejected_fields_json: stringifyJson(input.rejectedFields),
      next_action: input.nextAction ?? null,
      raw_model_output: input.rawModelOutput ?? null,
      model_id: input.modelId ?? null,
      latency_ms: input.latencyMs ?? null,
      created_at: input.fields.entry_time ?? "2026-06-24 16:00:00",
    };
    turns.push(turn);
    this.turns.set(input.sessionId, turns);
    return turn;
  }

  async listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]> {
    return [...(this.turns.get(sessionId) ?? [])];
  }

  async transaction<T>(callback: (repository: ChatRepository) => Promise<T>): Promise<T> {
    return callback(this);
  }
}

async function runAiAgentTimeoutCheck(): Promise<void> {
  const server = http.createServer(() => {
    // Keep the request open until the client-side timeout fires.
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Unexpected test server address");
    }

    const client = new AiAgentClient(`http://127.0.0.1:${address.port}`, 20);
    try {
      await client.chat({
        session_id: "33333333-3333-4333-8333-333333333333",
        user_message: "hello",
        fields: {},
        missing_fields: [],
        rejected_fields: {},
        history: [],
      });
      throw new Error("AI Agent timeout check unexpectedly succeeded");
    } catch (error) {
      if (!(error instanceof HttpError) || error.statusCode !== 504) {
        throw error;
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

async function main(): Promise<void> {
  const repository = new MemoryRepository();
  const service = new ChatService(repository, new MockAiAgentClient(), new MockNotificationSender());
  const result = await service.handleChat({ user_message: "测试登记" });

  if (result.session_status !== "completed" || !result.is_complete) {
    throw new Error(`Unexpected chat result: ${JSON.stringify(result)}`);
  }
  if (!result.fields.entry_time) {
    throw new Error("Backend did not generate entry_time");
  }
  if (!result.registration) {
    throw new Error("Smoke test did not create a registration");
  }
  if (result.registration.plate_region_type !== "mainland" || result.registration.plate_verification_note !== null) {
    throw new Error(`Mainland plate should not require extra verification: ${JSON.stringify(result.registration)}`);
  }
  if (!result.notification) {
    throw new Error("Smoke test did not create a guard notification");
  }
  if (result.notification.status !== "sent" || !result.notification.sent_at) {
    throw new Error(`Smoke test did not send guard notification: ${JSON.stringify(result.notification)}`);
  }
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(result.fields.entry_time)) {
    throw new Error(`Unexpected China time format: ${result.fields.entry_time}`);
  }

  const ttsRepository = new MemoryRepository();
  const ttsService = new ChatService(
    ttsRepository,
    new MockAiAgentClient(),
    new MockNotificationSender(),
    new MockTtsClient(),
    {
      enabled: true,
      defaultSpeaker: "Vivian",
      defaultInstruct: "clear visitor registration voice",
    },
  );
  const ttsResult = await ttsService.handleChat({ user_message: "tts smoke", include_speech: true });
  if (!ttsResult.speech?.ok || !ttsResult.speech.audio_url.endsWith("/mock.wav")) {
    throw new Error(`TTS speech was not attached to chat response: ${JSON.stringify(ttsResult.speech)}`);
  }

  const concurrentRepository = new MemoryRepository();
  const concurrentSession = await concurrentRepository.createSession("22222222-2222-4222-8222-222222222222");
  const concurrentService = new ChatService(
    concurrentRepository,
    new SlowFieldAiAgentClient(),
    new MockNotificationSender(),
  );
  await Promise.all([
    concurrentService.handleChat({ session_id: concurrentSession.session_id, user_message: "phone" }),
    concurrentService.handleChat({ session_id: concurrentSession.session_id, user_message: "details" }),
  ]);
  const concurrentFinalSession = await concurrentRepository.getSession(concurrentSession.session_id);
  const concurrentFields = concurrentFinalSession ? concurrentRepository.getSessionFields(concurrentFinalSession) : {};
  if (
    concurrentFinalSession?.status !== "completed" ||
    concurrentFields.phone !== "13800001234" ||
    concurrentFields.plate_number !== "沪A12345" ||
    concurrentFields.target_company !== "蓝色鲸鱼科技" ||
    concurrentFields.visit_reason !== "送货"
  ) {
    throw new Error(`Concurrent session handling lost fields: ${JSON.stringify(concurrentFinalSession)}`);
  }

  const invalidRepository = new MemoryRepository();
  const invalidService = new ChatService(invalidRepository, new InvalidFieldsAiAgentClient(), new MockNotificationSender());
  const invalidResult = await invalidService.handleChat({ user_message: "测试登记" });
  if (invalidResult.session_status !== "collecting" || invalidResult.is_complete) {
    throw new Error(`Backend accepted invalid AI fields: ${JSON.stringify(invalidResult)}`);
  }
  if (invalidResult.registration || invalidResult.notification || invalidResult.guard_message) {
    throw new Error(`Invalid AI fields should not create registration or notification: ${JSON.stringify(invalidResult)}`);
  }
  if (!invalidResult.missing_fields.includes("phone") || !invalidResult.rejected_fields.phone) {
    throw new Error(`Backend did not reject invalid phone field: ${JSON.stringify(invalidResult)}`);
  }

  const ruleRepository = new MemoryRepository();
  const ruleService = new ChatService(ruleRepository, new RuleCandidateAiAgentClient(), new MockNotificationSender());
  const ruleResult = await ruleService.handleChat({
    user_message: "我是张三，车牌沪A12345，去蓝色鲸鱼科技送货，手机号13800001234",
  });
  if (
    ruleResult.session_status !== "completed" ||
    ruleResult.fields.plate_number !== "沪A12345" ||
    ruleResult.fields.target_company !== "蓝色鲸鱼科技" ||
    ruleResult.fields.phone !== "13800001234" ||
    ruleResult.fields.visit_reason !== "送货"
  ) {
    throw new Error(`Backend rule extraction failed: ${JSON.stringify(ruleResult)}`);
  }

  const flexibleReasonRepository = new MemoryRepository();
  const flexibleReasonService = new ChatService(
    flexibleReasonRepository,
    new RuleCandidateAiAgentClient(),
    new MockNotificationSender(),
  );
  const flexibleReasonFirstTurn = await flexibleReasonService.handleChat({
    user_message: "13314948573",
  });
  const flexibleReasonResult = await flexibleReasonService.handleChat({
    session_id: flexibleReasonFirstTurn.session_id,
    user_message: "沪A888999，去鲸鱼有限责任，来送点水果的",
  });
  if (
    flexibleReasonResult.session_status !== "completed" ||
    flexibleReasonResult.fields.phone !== "13314948573" ||
    flexibleReasonResult.fields.plate_number !== "沪A888999" ||
    flexibleReasonResult.fields.target_company !== "鲸鱼有限责任" ||
    flexibleReasonResult.fields.visit_reason !== "送点水果"
  ) {
    throw new Error(`Backend did not capture flexible visit reason: ${JSON.stringify(flexibleReasonResult)}`);
  }

  const missingPhoneRepository = new MemoryRepository();
  const missingPhoneService = new ChatService(
    missingPhoneRepository,
    new RepeatingMissingPhoneAiAgentClient(),
    new MockNotificationSender(),
  );
  const missingPhoneResult = await missingPhoneService.handleChat({
    user_message: "我来他山科技送货的，我是李师傅，沪B900733",
  });
  if (
    missingPhoneResult.session_status !== "collecting" ||
    missingPhoneResult.is_complete ||
    missingPhoneResult.missing_fields.length !== 1 ||
    missingPhoneResult.missing_fields[0] !== "phone" ||
    missingPhoneResult.fields.visitor_name !== undefined ||
    missingPhoneResult.fields.plate_number !== "沪B900733" ||
    missingPhoneResult.fields.target_company !== "他山科技" ||
    missingPhoneResult.fields.visit_reason !== "送货" ||
    !missingPhoneResult.reply.includes("手机号") ||
    missingPhoneResult.reply.includes("车牌") ||
    missingPhoneResult.reply.includes("具体事由") ||
    missingPhoneResult.reply.includes("他山科技") ||
    missingPhoneResult.reply.includes("李师傅")
  ) {
    throw new Error(`Backend did not keep missing-field reply focused: ${JSON.stringify(missingPhoneResult)}`);
  }

  const modelPreferredRepository = new MemoryRepository();
  const modelPreferredService = new ChatService(
    modelPreferredRepository,
    new ModelPreferredAiAgentClient(),
    new MockNotificationSender(),
  );
  const modelPreferredResult = await modelPreferredService.handleChat({
    user_message: "我是张师傅来送货的，ou有限，13533779338，沪A88888",
  });
  if (
    modelPreferredResult.session_status !== "completed" ||
    modelPreferredResult.fields.target_company !== "有限" ||
    modelPreferredResult.fields.visitor_name !== undefined ||
    modelPreferredResult.fields.plate_number !== "沪A88888" ||
    modelPreferredResult.fields.phone !== "13533779338" ||
    modelPreferredResult.fields.visit_reason !== "送货"
  ) {
    throw new Error(`Backend did not prefer model fields over rule fallback: ${JSON.stringify(modelPreferredResult)}`);
  }

  const runRuleScenario = async (userMessage: string) => {
    const scenarioRepository = new MemoryRepository();
    const scenarioService = new ChatService(scenarioRepository, new RuleCandidateAiAgentClient(), new MockNotificationSender());
    return scenarioService.handleChat({ user_message: userMessage });
  };

  const invalidProvinceResult = await runRuleScenario("车牌假A12345，去蓝色鲸鱼科技送货，手机号13800001234");
  if (
    invalidProvinceResult.session_status !== "collecting" ||
    invalidProvinceResult.is_complete ||
    !invalidProvinceResult.missing_fields.includes("plate_number") ||
    !invalidProvinceResult.rejected_fields.plate_number?.includes("省级简称不合法")
  ) {
    throw new Error(`Backend accepted invalid province plate: ${JSON.stringify(invalidProvinceResult)}`);
  }

  const crossBorderResult = await runRuleScenario("车牌粤Z1234港，去蓝色鲸鱼科技送货，手机号13800001234");
  if (
    crossBorderResult.session_status !== "completed" ||
    crossBorderResult.registration?.plate_region_type !== "cross_border_hk_mo" ||
    crossBorderResult.fields.plate_number !== "粤Z1234港"
  ) {
    throw new Error(`Backend did not classify cross-border plate: ${JSON.stringify(crossBorderResult)}`);
  }

  const staleReplyRepository = new MemoryRepository();
  const staleReplySession = await staleReplyRepository.createSession("44444444-4444-4444-8444-444444444444");
  await staleReplyRepository.updateSession({
    sessionId: staleReplySession.session_id,
    status: "collecting",
    fields: {
      target_company: "yolox科技的",
      visit_reason: "送货",
    },
    modelId: null,
    modelDevice: null,
  });
  const staleReplyService = new ChatService(
    staleReplyRepository,
    new StaleQuestionAiAgentClient(),
    new MockNotificationSender(),
  );
  const staleReplyResult = await staleReplyService.handleChat({
    session_id: staleReplySession.session_id,
    user_message: "车牌是港229299，13539333586",
  });
  if (
    staleReplyResult.session_status !== "completed" ||
    staleReplyResult.next_action !== "send_guard_message" ||
    !staleReplyResult.is_complete ||
    staleReplyResult.reply.includes("哪个公司") ||
    staleReplyResult.reply !== "好的，登记信息已经完整，我这边马上通知门岗，请您稍等。"
  ) {
    throw new Error(`Backend leaked stale AI follow-up after completion: ${JSON.stringify(staleReplyResult)}`);
  }

  const hkMoTwResult = await runRuleScenario("台湾车牌ABC-1234，去蓝色鲸鱼科技送货，手机号13800001234");
  if (hkMoTwResult.session_status !== "completed" || hkMoTwResult.registration?.plate_region_type !== "hk_mo_tw") {
    throw new Error(`Backend did not classify HK/MO/TW plate: ${JSON.stringify(hkMoTwResult)}`);
  }

  const overseasResult = await runRuleScenario("欧洲车牌EU-1234，去蓝色鲸鱼科技送货，手机号13800001234");
  if (
    overseasResult.session_status !== "completed" ||
    overseasResult.registration?.plate_region_type !== "overseas" ||
    !overseasResult.guard_message?.includes("海外牌照") ||
    !overseasResult.guard_message.includes("面对面核查")
  ) {
    throw new Error(`Backend did not classify overseas plate with verification notice: ${JSON.stringify(overseasResult)}`);
  }

  const specialResult = await runRuleScenario("车牌使A12345，去蓝色鲸鱼科技送货，手机号13800001234");
  if (
    specialResult.session_status !== "completed" ||
    specialResult.registration?.plate_region_type !== "military_police_embassy" ||
    !specialResult.guard_message?.includes("军警/使馆特殊牌照") ||
    !specialResult.guard_message.includes("面对面核查")
  ) {
    throw new Error(`Backend did not classify special plate with verification notice: ${JSON.stringify(specialResult)}`);
  }

  const correctionRepository = new MemoryRepository();
  const correctionSession = await correctionRepository.createSession("11111111-1111-4111-8111-111111111111");
  await correctionRepository.updateSession({
    sessionId: correctionSession.session_id,
    status: "collecting",
    fields: {
      plate_number: "沪A12345",
      target_company: "蓝色鲸鱼科技",
      phone: "13800001234",
      visit_reason: "送货",
    },
    modelId: null,
    modelDevice: null,
  });
  const correctionService = new ChatService(correctionRepository, new CorrectionAiAgentClient(), new MockNotificationSender());
  const correctionResult = await correctionService.handleChat({
    session_id: correctionSession.session_id,
    user_message: "手机号改成13900001234",
  });
  if (
    correctionResult.session_status !== "completed" ||
    correctionResult.next_action !== "send_guard_message" ||
    !correctionResult.is_complete ||
    correctionResult.fields.phone !== "13900001234" ||
    correctionResult.registration?.phone !== "13900001234" ||
    correctionResult.notification?.status !== "sent"
  ) {
    throw new Error(`Backend correction policy failed: ${JSON.stringify(correctionResult)}`);
  }

  const failingRepository = new MemoryRepository();
  const failingService = new ChatService(failingRepository, new MockAiAgentClient(), new FailingNotificationSender());
  const failedNotificationResult = await failingService.handleChat({ user_message: "notification failure test" });
  if (!failedNotificationResult.registration || failedNotificationResult.session_status !== "completed") {
    throw new Error("Notification failure should not block registration completion");
  }
  if (
    failedNotificationResult.notification?.status !== "failed" ||
    failedNotificationResult.notification.failure_reason !== "mock webhook failure"
  ) {
    throw new Error(`Unexpected failed notification state: ${JSON.stringify(failedNotificationResult.notification)}`);
  }
  const retriedCount = await retryDueNotifications({
    repository: failingRepository,
    notificationSender: new SuccessfulWecomNotificationSender(),
    retryDelaySeconds: 60,
  });
  const retriedNotification =
    failedNotificationResult.notification &&
    failingRepository.notifications.get(failedNotificationResult.notification.registration_id);
  if (retriedCount !== 1 || retriedNotification?.status !== "sent" || retriedNotification.attempt_count !== 1) {
    throw new Error(`Notification retry did not recover failed notification: ${JSON.stringify(retriedNotification)}`);
  }

  await runAiAgentTimeoutCheck();

  console.log("backend mock smoke test passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});




