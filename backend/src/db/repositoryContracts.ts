import type {
  ConversationTurnRow,
  GuardNotificationRow,
  NotificationStatus,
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
  extends QueryRepository,
    NotificationDeliveryRepository,
    TelephonyRepository {}
