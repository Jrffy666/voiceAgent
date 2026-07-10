import type {
  ChatTurn,
  ConversationTurnRow,
  GuardNotificationRow,
  NotificationStatus,
  SessionStatus,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
  VapiToolCallRow,
} from "../types";
import type { TelephonyRepository } from "../telephony/repository";

export type RegistrationFields = Required<
  Pick<VisitorFields, "plate_number" | "target_company" | "phone" | "visit_reason" | "entry_time">
> &
  Pick<VisitorFields, "visitor_name" | "plate_region_type" | "plate_verification_note">;

export interface SessionUpdateInput {
  sessionId: string;
  status: SessionStatus;
  fields: VisitorFields;
  modelId?: string | null;
  modelDevice?: string | null;
  failureReason?: string | null;
}

export interface ConversationTurnInput {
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
}

export interface CommitChatTurnInput {
  session: SessionUpdateInput;
  registration?: {
    fields: RegistrationFields;
    notification: {
      channel: string;
      message: string;
    };
  } | null;
  turn: ConversationTurnInput;
}

export interface CommitChatTurnResult {
  registration: VisitorRegistrationRow | null;
  notification: GuardNotificationRow | null;
  turn: ConversationTurnRow;
}

export interface ChatRepository {
  createSession(sessionId?: string): Promise<VisitorSessionRow>;
  getSession(sessionId: string): Promise<VisitorSessionRow | null>;
  getSessionFields(session: VisitorSessionRow): VisitorFields;
  getRecentHistory(sessionId: string, turnLimit?: number): Promise<ChatTurn[]>;
  getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null>;
  markSessionFailed(sessionId: string, failureReason: string): Promise<void>;
  updateNotificationStatus(input: {
    notificationId: string;
    status: NotificationStatus;
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow>;
  commitChatTurn(input: CommitChatTurnInput): Promise<CommitChatTurnResult>;
  listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]>;
  withSessionLock<T>(sessionId: string, callback: (repository: ChatRepository) => Promise<T>): Promise<T>;
}

export interface QueryRepository {
  getSession(sessionId: string): Promise<VisitorSessionRow | null>;
  getSessionFields(session: VisitorSessionRow): VisitorFields;
  listSessions(limit?: number): Promise<VisitorSessionRow[]>;
  listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]>;
  getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null>;
  listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]>;
  listRegistrations(options?: {
    limit?: number;
    plateNumber?: string;
    phone?: string;
  }): Promise<VisitorRegistrationRow[]>;
  listNotifications(limit?: number): Promise<GuardNotificationRow[]>;
}

export interface NotificationDeliveryRepository {
  getNotification(notificationId: string): Promise<GuardNotificationRow | null>;
  claimNotificationForDelivery(input: {
    notificationId: string;
    retryDelaySeconds?: number;
  }): Promise<GuardNotificationRow | null>;
  listRetryableNotificationIds(input: {
    channel: string;
    limit?: number;
  }): Promise<string[]>;
  updateNotificationStatus(input: {
    notificationId: string;
    status: NotificationStatus;
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow>;
}

export interface CommitStructuredRegistrationInput {
  toolCall: {
    toolCallId: string;
    providerCallId: string;
    callId: string;
    sessionId: string;
    toolName: string;
    requestFingerprint: string;
    responseJson: string;
  };
  registration: {
    registrationId: string;
    fields: RegistrationFields;
  };
  notification: {
    notificationId: string;
    channel: string;
    message: string;
  };
}

export interface StructuredRegistrationRepository {
  getVapiToolCall(toolCallId: string): Promise<VapiToolCallRow | null>;
  getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null>;
  getNotificationByRegistration(registrationId: string): Promise<GuardNotificationRow | null>;
  commitStructuredRegistration(input: CommitStructuredRegistrationInput): Promise<{
    registration: VisitorRegistrationRow;
    notification: GuardNotificationRow;
    receipt: VapiToolCallRow;
  }>;
  recordStructuredRegistrationReceipt(input: CommitStructuredRegistrationInput["toolCall"] & {
    registrationId: string;
  }): Promise<VapiToolCallRow>;
  withStructuredRegistrationLock<T>(
    sessionId: string,
    callback: (repository: StructuredRegistrationRepository) => Promise<T>,
  ): Promise<T>;
}

export interface AppRepository
  extends ChatRepository,
    QueryRepository,
    NotificationDeliveryRepository,
    TelephonyRepository {}
