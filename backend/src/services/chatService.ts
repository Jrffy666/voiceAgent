import { buildGuardMessage, getMissingFields, nowChinaTimeText, withEntryTime } from "../domain/fields";
import { extractRuleCandidates, mergeValidatedFields, modelFieldCandidates } from "../domain/fieldValidator";
import {
  clearField,
  getCorrectionTarget,
  resolveVisitorNextAction,
  shouldCompleteRegistration,
} from "../domain/visitorTurnPolicy";
import type { NotificationSender } from "../adapters/notifications";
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

export interface ChatServiceResult {
  session_id: string;
  session_status: string;
  reply: string;
  intent?: string | null;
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
}

export interface AiAgentLike {
  chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse>;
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
    intent?: string | null;
    fields: VisitorFields;
    missingFields: string[];
    fieldConfidence: Record<string, number>;
    rejectedFields: Record<string, string>;
    nextAction?: string | null;
    rawModelOutput?: string | null;
    modelId?: string | null;
    latencyMs?: number | null;
  }): Promise<ConversationTurnRow>;
  transaction<T>(callback: (repository: ChatRepository) => Promise<T>): Promise<T>;
  withSessionLock<T>(sessionId: string, callback: (repository: ChatRepository) => Promise<T>): Promise<T>;
}

export class ChatService {
  constructor(
    private readonly repository: ChatRepository,
    private readonly aiAgentClient: AiAgentLike,
    private readonly notificationSender: NotificationSender,
  ) {}

  async handleChat(body: ApiChatRequestBody): Promise<ChatServiceResult> {
    const userMessage = body.user_message?.trim();
    if (!userMessage) {
      throw new HttpError(400, "`user_message` is required");
    }

    if (body.session_id) {
      return this.repository.withSessionLock(body.session_id, (repository) =>
        this.handleChatWithRepository(repository, body, userMessage),
      );
    }

    return this.handleChatWithRepository(this.repository, body, userMessage);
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
    const history = await repository.getRecentHistory(session.session_id);

    let aiResponse;
    try {
      aiResponse = await this.aiAgentClient.chat({
        user_message: userMessage,
        session_id: session.session_id,
        fields: toAiAgentContextFields(fieldsBeforeTurn),
        history,
        max_new_tokens: body.max_new_tokens,
      });
    } catch (error) {
      await repository.markSessionFailed(session.session_id, error instanceof Error ? error.message : "AI Agent call failed");
      throw error;
    }

    const correctionTarget = getCorrectionTarget(aiResponse.intent, aiResponse.correction_target, userMessage);
    const fieldsForValidation = clearField(fieldsBeforeTurn, correctionTarget);
    const validation = mergeValidatedFields(fieldsForValidation, [
      ...extractRuleCandidates(userMessage),
      ...modelFieldCandidates(aiResponse.fields),
    ]);
    const validatedFields = validation.fields;
    const missingFields = getMissingFields(validatedFields);
    const backendComplete = shouldCompleteRegistration({
      intent: aiResponse.intent,
      fields: validatedFields,
      acceptedFieldCount: Object.keys(validation.confidence).length,
    });
    const backendNextAction = resolveVisitorNextAction(aiResponse.intent, backendComplete);
    const sessionStatus = this.resolveNextStatus(backendNextAction, backendComplete);

    const result = await repository.transaction(async (transactionRepository) => {
      let finalFields = validatedFields;
      let registration: VisitorRegistrationRow | null = null;
      let notification: GuardNotificationRow | null = null;
      let guardMessage: string | null = null;

      if (backendComplete) {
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
        agentReply: aiResponse.reply,
        intent: aiResponse.intent,
        fields: finalFields,
        missingFields: backendComplete ? [] : missingFields,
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
        reply: aiResponse.reply,
        intent: aiResponse.intent,
        fields: finalFields,
        missing_fields: backendComplete ? [] : missingFields,
        is_complete: backendComplete,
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
    if (complete) {
      return "completed" as const;
    }
    if (nextAction === "cancel_session") {
      return "cancelled" as const;
    }
    return "collecting" as const;
  }
}
