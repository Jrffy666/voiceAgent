import { buildGuardMessage, getMissingFields, nowChinaTimeText, withEntryTime } from "../domain/fields";
import { extractRuleCandidates, mergeValidatedFields, modelFieldCandidates } from "../domain/fieldValidator";
import {
  clearField,
  getCorrectionTarget,
  resolveVisitorNextAction,
  shouldCompleteRegistration,
} from "../domain/visitorTurnPolicy";
import type { NotificationSender } from "../adapters/notifications";
import type { TtsSpeechResult } from "../clients/ttsClient";
import type {
  AiAgentChatRequest,
  AiAgentChatResponse,
  AiAgentContextFields,
  ApiChatRequestBody,
  ChatTurn,
  ConversationTurnRow,
  GuardNotificationRow,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
} from "../types";
import { HttpError } from "../utils/httpError";

const FIELD_LABELS: Record<string, string> = {
  plate_number: "车牌号",
  target_company: "要访问的单位",
  phone: "手机号",
  visit_reason: "来访事由",
};

const FIELD_REPLY_KEYWORDS: Record<string, string[]> = {
  plate_number: ["车牌", "牌照"],
  target_company: ["单位", "公司", "访问", "拜访", "找哪", "去哪", "目标"],
  phone: ["手机", "电话", "联系方式", "号码"],
  visit_reason: ["事由", "原因", "什么事", "来做什么", "送货", "办事"],
};

const REJECTED_FIELD_REASON_PATTERN = /^([^:]+):\s*(.+)$/;

function toAiAgentContextFields(fields: VisitorFields): AiAgentContextFields {
  return {
    visitor_name: fields.visitor_name ?? null,
    plate_number: fields.plate_number ?? null,
    target_company: fields.target_company ?? null,
    phone: fields.phone ?? null,
    visit_reason: fields.visit_reason ?? null,
    entry_time: fields.entry_time ?? null,
  };
}

function parseRejectedFields(value: string | null | undefined): Record<string, string> {
  if (!value) {
    return {};
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, fieldValue] of Object.entries(parsed)) {
      if (typeof fieldValue === "string") {
        result[key] = fieldValue;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export interface ChatServiceResult {
  session_id: string;
  session_status: string;
  reply: string;
  fields: VisitorFields;
  missing_fields: string[];
  is_complete: boolean;
  next_action?: string | null;
  guard_message?: string | null;
  registration?: VisitorRegistrationRow | null;
  notification?: GuardNotificationRow | null;
  rejected_fields: Record<string, string>;
  field_confidence: Record<string, number>;
  latency_ms: number;
  model_id?: string | null;
  model_device?: string | null;
  speech?: TtsSpeechResult | null;
}

export interface AiAgentLike {
  chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse>;
}

export interface TtsLike {
  synthesize(input: { text: string; speaker?: string | null; instruct?: string | null }): Promise<TtsSpeechResult>;
}

export interface ChatRepository {
  createSession(sessionId?: string): Promise<VisitorSessionRow>;
  getSession(sessionId: string): Promise<VisitorSessionRow | null>;
  getSessionFields(session: VisitorSessionRow): VisitorFields;
  getRecentHistory(sessionId: string, turnLimit?: number): Promise<ChatTurn[]>;
  getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null>;
  markSessionFailed(sessionId: string, failureReason: string): Promise<void>;
  updateSession(input: {
    sessionId: string;
    status: "collecting" | "completed" | "cancelled" | "failed";
    fields: VisitorFields;
    modelId?: string | null;
    modelDevice?: string | null;
    failureReason?: string | null;
  }): Promise<void>;
  createRegistration(input: {
    sessionId: string;
    fields: Required<Pick<VisitorFields, "plate_number" | "target_company" | "phone" | "visit_reason" | "entry_time">> &
      Pick<VisitorFields, "visitor_name" | "plate_region_type" | "plate_verification_note">;
  }): Promise<VisitorRegistrationRow>;
  createNotification(input: {
    registrationId: string;
    sessionId: string;
    channel: string;
    message: string;
    status: "pending" | "sent" | "failed";
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow>;
  updateNotificationStatus(input: {
    notificationId: string;
    status: "sent" | "failed";
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow>;
  insertConversationTurn(input: {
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
  }): Promise<ConversationTurnRow>;
  listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]>;
  transaction<T>(callback: (repository: ChatRepository) => Promise<T>): Promise<T>;
  withSessionLock<T>(sessionId: string, callback: (repository: ChatRepository) => Promise<T>): Promise<T>;
}

export class ChatService {
  constructor(
    private readonly repository: ChatRepository,
    private readonly aiAgentClient: AiAgentLike,
    private readonly notificationSender: NotificationSender,
    private readonly ttsClient?: TtsLike | null,
    private readonly ttsOptions: { enabled: boolean; defaultSpeaker: string; defaultInstruct: string } = {
      enabled: false,
      defaultSpeaker: "Vivian",
      defaultInstruct: "",
    },
  ) {}

  async handleChat(body: ApiChatRequestBody): Promise<ChatServiceResult> {
    const userMessage = body.user_message?.trim();
    if (!userMessage) {
      throw new HttpError(400, "`user_message` is required");
    }

    const result = body.session_id
      ? await this.repository.withSessionLock(body.session_id, (repository) =>
          this.handleChatWithRepository(repository, body, userMessage),
        )
      : await this.handleChatWithRepository(this.repository, body, userMessage);

    return this.attachSpeech(result, body.include_speech === true, body.tts_speaker);
  }

  private async handleChatWithRepository(
    repository: ChatRepository,
    body: ApiChatRequestBody,
    userMessage: string,
  ): Promise<ChatServiceResult> {
    const session = await this.resolveSession(repository, body.session_id);
    if (session.status === "completed") {
      const fields = repository.getSessionFields(session);
      return {
        session_id: session.session_id,
        session_status: session.status,
        reply: "本次登记已经完成，已通知门卫。如需重新登记，请开启新的会话。",
        fields,
        missing_fields: [],
        is_complete: true,
        next_action: "already_completed",
        guard_message: null,
        registration: await repository.getRegistrationBySession(session.session_id),
        notification: null,
        rejected_fields: {},
        field_confidence: {},
        latency_ms: 0,
        model_id: session.model_id,
        model_device: session.model_device,
      };
    }
    if (session.status === "cancelled") {
      throw new HttpError(409, "Session is cancelled; start a new session");
    }

    const fieldsBeforeTurn = repository.getSessionFields(session);
    const missingFieldsBeforeTurn = getMissingFields(fieldsBeforeTurn);
    const history = await repository.getRecentHistory(session.session_id);
    const rejectedFieldsBeforeTurn = await this.getLatestRejectedFields(repository, session.session_id);

    let aiResponse;
    try {
      aiResponse = await this.aiAgentClient.chat({
        user_message: userMessage,
        session_id: session.session_id,
        fields: toAiAgentContextFields(fieldsBeforeTurn),
        missing_fields: missingFieldsBeforeTurn,
        rejected_fields: rejectedFieldsBeforeTurn,
        history,
        max_new_tokens: body.max_new_tokens,
      });
    } catch (error) {
      await repository.markSessionFailed(session.session_id, error instanceof Error ? error.message : "AI Agent call failed");
      throw error;
    }

    const correctionTarget = getCorrectionTarget(userMessage);
    const fieldsForValidation = clearField(fieldsBeforeTurn, correctionTarget);
    const validation = mergeValidatedFields(fieldsForValidation, [
      ...extractRuleCandidates(userMessage),
      ...modelFieldCandidates(aiResponse.fields),
    ]);
    const validatedFields = validation.fields;
    const missingFields = getMissingFields(validatedFields);
    const backendComplete = shouldCompleteRegistration({
      fields: validatedFields,
    });
    const backendNextAction = resolveVisitorNextAction({
      userMessage,
      correctionTarget,
      complete: backendComplete,
    });
    const sessionStatus = this.resolveNextStatus(backendNextAction, backendComplete);
    const shouldCreateRegistration = backendNextAction === "send_guard_message";
    const finalReply = this.resolveFinalReply({
      aiReply: aiResponse.reply,
      sessionId: session.session_id,
      missingFields,
      rejectedFields: validation.rejected,
      nextAction: backendNextAction,
      history,
      fields: validatedFields,
    });

    const result = await repository.transaction(async (transactionRepository) => {
      let finalFields = validatedFields;
      let registration: VisitorRegistrationRow | null = null;
      let notification: GuardNotificationRow | null = null;
      let guardMessage: string | null = null;

      if (shouldCreateRegistration) {
        const existingRegistration = await transactionRepository.getRegistrationBySession(session.session_id);
        const entryTime = existingRegistration?.entry_time ?? nowChinaTimeText();
        finalFields = withEntryTime(validatedFields, entryTime);
        guardMessage = buildGuardMessage(finalFields);
        registration = await transactionRepository.createRegistration({
          sessionId: session.session_id,
          fields: {
            visitor_name: finalFields.visitor_name ?? null,
            plate_number: finalFields.plate_number!,
            plate_region_type: finalFields.plate_region_type ?? "mainland",
            plate_verification_note: finalFields.plate_verification_note ?? null,
            target_company: finalFields.target_company!,
            phone: finalFields.phone!,
            visit_reason: finalFields.visit_reason!,
            entry_time: finalFields.entry_time!,
          },
        });
        notification = await transactionRepository.createNotification({
          registrationId: registration.registration_id,
          sessionId: session.session_id,
          channel: this.notificationSender.channel,
          message: guardMessage,
          status: "pending",
          sentAt: null,
        });
      }

      await transactionRepository.updateSession({
        sessionId: session.session_id,
        status: sessionStatus,
        fields: finalFields,
        modelId: aiResponse.model_id,
        modelDevice: aiResponse.model_device,
      });

      await transactionRepository.insertConversationTurn({
        sessionId: session.session_id,
        userMessage,
        agentReply: finalReply,
        fields: finalFields,
        missingFields: shouldCreateRegistration ? [] : missingFields,
        fieldConfidence: validation.confidence,
        rejectedFields: validation.rejected,
        nextAction: backendNextAction,
        rawModelOutput: aiResponse.raw_model_output,
        modelId: aiResponse.model_id,
        latencyMs: aiResponse.latency_ms,
      });

      return {
        session_id: session.session_id,
        session_status: sessionStatus,
        reply: finalReply,
        fields: finalFields,
        missing_fields: shouldCreateRegistration ? [] : missingFields,
        is_complete: shouldCreateRegistration,
        next_action: backendNextAction,
        guard_message: guardMessage,
        registration,
        notification,
        rejected_fields: validation.rejected,
        field_confidence: validation.confidence,
        latency_ms: aiResponse.latency_ms,
        model_id: aiResponse.model_id,
        model_device: aiResponse.model_device,
      };
    });

    if (result.notification && result.guard_message) {
      const sendResult = await this.notificationSender.send({
        message: result.guard_message,
      });
      result.notification = await repository.updateNotificationStatus({
        notificationId: result.notification.notification_id,
        status: sendResult.status,
        failureReason: sendResult.failureReason ?? null,
        sentAt: sendResult.status === "sent" ? (sendResult.sentAt ?? nowChinaTimeText()) : null,
      });
    }

    return result;
  }

  private async attachSpeech(
    result: ChatServiceResult,
    includeSpeech: boolean,
    speaker?: string | null,
  ): Promise<ChatServiceResult> {
    if (!includeSpeech || !this.ttsOptions.enabled || !this.ttsClient || !result.reply.trim()) {
      return {
        ...result,
        speech: null,
      };
    }

    try {
      const speech = await this.ttsClient.synthesize({
        text: result.reply,
        speaker: speaker || this.ttsOptions.defaultSpeaker,
        instruct: this.ttsOptions.defaultInstruct,
      });
      return {
        ...result,
        speech,
      };
    } catch (error) {
      return {
        ...result,
        speech: {
          ok: false,
          provider: "qwen3-tts",
          model_id: "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice",
          speaker: speaker || this.ttsOptions.defaultSpeaker,
          language: "Chinese",
          audio_url: "",
          sample_rate: 0,
          duration_sec: 0,
          latency_ms: 0,
          cached: false,
          error: error instanceof Error ? error.message : "TTS synthesis failed",
        },
      };
    }
  }

  private resolveFinalReply(input: {
    aiReply: string;
    sessionId: string;
    missingFields: string[];
    rejectedFields: Record<string, string>;
    nextAction?: string | null;
    history: ChatTurn[];
    fields: VisitorFields;
  }): string {
    const rejectedReply = this.buildRejectedFieldsReply(input.sessionId, input.rejectedFields, input.history);
    if (rejectedReply) {
      return rejectedReply;
    }
    if (input.nextAction === "send_guard_message") {
      return this.buildCompletionReply();
    }
    if (input.nextAction !== "ask_missing_info" || input.missingFields.length === 0) {
      return input.aiReply;
    }
    if (
      this.replyMentionsMissingFields(input.aiReply, input.missingFields) &&
      !this.replyMentionsNonMissingFields(input.aiReply, input.missingFields, input.fields) &&
      !this.isRepeatedReply(input.aiReply, input.history)
    ) {
      return input.aiReply;
    }
    return this.buildMissingFieldsReply(input.sessionId, input.missingFields, input.history);
  }

  private buildCompletionReply(): string {
    return "好的，登记信息已经完整，我这边马上通知门岗，请您稍等。";
  }

  private replyMentionsMissingFields(reply: string, missingFields: string[]): boolean {
    return missingFields.some((fieldName) =>
      (FIELD_REPLY_KEYWORDS[fieldName] ?? [FIELD_LABELS[fieldName] ?? fieldName]).some((keyword) => reply.includes(keyword)),
    );
  }

  private replyMentionsNonMissingFields(reply: string, missingFields: string[], fields: VisitorFields): boolean {
    const missing = new Set(missingFields);
    const mentionsNonMissingKeyword = Object.entries(FIELD_REPLY_KEYWORDS).some(
      ([fieldName, keywords]) => !missing.has(fieldName) && keywords.some((keyword) => reply.includes(keyword)),
    );
    if (mentionsNonMissingKeyword) {
      return true;
    }

    const normalizedReply = this.normalizeReply(reply);
    for (const fieldName of ["visitor_name", "plate_number", "target_company", "phone", "visit_reason"] as const) {
      if (missing.has(fieldName)) {
        continue;
      }
      const value = fields[fieldName];
      if (typeof value !== "string" || !value.trim()) {
        continue;
      }
      const normalizedValue = this.normalizeReply(value);
      if (normalizedValue.length >= 2 && normalizedReply.includes(normalizedValue)) {
        return true;
      }
    }
    return false;
  }

  private isRepeatedReply(reply: string, history: ChatTurn[]): boolean {
    const normalizedReply = this.normalizeReply(reply);
    if (!normalizedReply) {
      return false;
    }
    const recentAssistantReplies = history
      .filter((turn) => turn.role === "assistant")
      .slice(-3)
      .map((turn) => this.normalizeReply(turn.content));
    return recentAssistantReplies.some((previousReply) => previousReply === normalizedReply);
  }

  private normalizeReply(reply: string): string {
    return reply.replace(/\s+/g, "").replace(/[，。！？、,.!?]/g, "");
  }

  private buildMissingFieldsReply(sessionId: string, missingFields: string[], history: ChatTurn[]): string {
    const missingText = this.formatMissingFields(missingFields);
    const firstMissing = FIELD_LABELS[missingFields[0]] ?? missingFields[0] ?? "登记信息";
    const templates = [
      `可以的，我先帮您登记一下。还需要${missingText}，麻烦您补充一下。`,
      `明白，进园区前我这边要把登记信息补齐。还差${missingText}，您说一下就行。`,
      `好的，我给您登记。现在还缺${missingText}，方便报一下吗？`,
      `收到。为了通知门岗确认，还需要${missingText}。`,
      `可以进，但我得先把登记补完整。您先报一下${firstMissing}，后面我再核对其他信息。`,
      `我明白您要进去，这边需要登记信息才能通知门岗。现在缺${missingText}。`,
      `别急，我这边马上给您处理。还差${missingText}，您按顺序说也可以。`,
      `好的，我不重复确认入园了。请直接告诉我${missingText}。`,
    ];
    return templates[this.stableIndex(`${sessionId}:${missingFields.join(",")}:${history.length}`, templates.length)];
  }

  private buildRejectedFieldsReply(sessionId: string, rejectedFields: Record<string, string>, history: ChatTurn[]): string | null {
    const entries = Object.entries(rejectedFields);
    if (entries.length === 0) {
      return null;
    }

    const [fieldName, rawReason] = entries[0];
    const label = FIELD_LABELS[fieldName] ?? fieldName;
    const match = rawReason.match(REJECTED_FIELD_REASON_PATTERN);
    const rejectedValue = match?.[1] ?? "";
    const reason = match?.[2] ?? rawReason;
    const valueText = rejectedValue ? `“${rejectedValue}”` : "这个信息";
    const templates = [
      `${label}${valueText}我这边没确认通过，原因是${reason}。麻烦您再核对一下完整信息。`,
      `刚才的${label}${valueText}不太可信，系统提示：${reason}。您方便重新报一下吗？`,
      `我先不按${valueText}登记${label}，因为${reason}。请您再说一遍准确的${label}。`,
      `${label}这里需要再确认一下，${valueText}的校验结果是：${reason}。`,
    ];
    return templates[this.stableIndex(`${sessionId}:${fieldName}:${rawReason}:${history.length}`, templates.length)];
  }

  private formatMissingFields(missingFields: string[]): string {
    const labels = missingFields.map((fieldName) => FIELD_LABELS[fieldName] ?? fieldName);
    if (labels.length <= 1) {
      return labels[0] ?? "登记信息";
    }
    if (labels.length === 2) {
      return `${labels[0]}和${labels[1]}`;
    }
    return `${labels.slice(0, -1).join("、")}和${labels[labels.length - 1]}`;
  }

  private stableIndex(seed: string, modulo: number): number {
    let hash = 0;
    for (const char of seed) {
      hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    }
    return hash % modulo;
  }

  private async getLatestRejectedFields(repository: ChatRepository, sessionId: string): Promise<Record<string, string>> {
    const turns = await repository.listConversationTurns(sessionId);
    return parseRejectedFields(turns.at(-1)?.rejected_fields_json);
  }

  private async resolveSession(repository: ChatRepository, sessionId?: string) {
    if (!sessionId) {
      return repository.createSession();
    }

    const session = await repository.getSession(sessionId);
    if (!session) {
      throw new HttpError(404, `Session not found: ${sessionId}`);
    }
    return session;
  }

  private resolveNextStatus(nextAction: string | null | undefined, complete: boolean) {
    if (nextAction === "cancel_session") {
      return "cancelled" as const;
    }
    if (complete) {
      return "completed" as const;
    }
    return "collecting" as const;
  }
}
