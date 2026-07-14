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

export const GUARD_QUERY_TIMEZONE = "Asia/Shanghai" as const;

export type GuardQueryPeriod =
  | "today"
  | "this_week"
  | "last_week"
  | "this_month"
  | "last_month"
  | "custom";

export type GuardPeakBucket = "hour" | "day" | "weekday";
export type GuardQueryTool = "visit_summary" | "peak_period" | "find_visitors" | "visitor_stats";

export interface GuardQueryRange {
  start: string;
  end: string;
  timezone: typeof GUARD_QUERY_TIMEZONE;
}

export interface GuardVisitSummary {
  visitCount: number;
  uniqueVehicleCount: number;
}

export interface GuardPeakPeriod {
  key: string;
  label: string;
  visitCount: number;
}

export interface GuardVisitorCandidate {
  visitorName: string;
  phoneLast4: string;
  visitCount: number;
  lastVisitTime: string;
}

export interface GuardRecentVisit {
  plateNumber: string;
  targetCompany: string;
  visitReason: string;
  entryTime: string;
}

export interface GuardVisitorStats {
  visitorName: string;
  phoneLast4: string | null;
  phoneLast4Options: string[];
  visitCount: number;
  uniqueVehicleCount: number;
  lastVisitTime: string | null;
  recentVisits: GuardRecentVisit[];
}

export interface GuardQueryAuditInput {
  actor: string;
  tool: GuardQueryTool;
  argsJson: string;
  resultCount: number;
  durationMs: number;
  status: "success" | "error";
  error?: string | null;
  createdAt: string;
}

export interface GuardAnalyticsRepository {
  getGuardVisitSummary(range: GuardQueryRange): Promise<GuardVisitSummary>;
  getGuardPeakPeriods(input: {
    range: GuardQueryRange;
    bucket: GuardPeakBucket;
    limit: number;
  }): Promise<GuardPeakPeriod[]>;
  findGuardVisitorCandidates(input: {
    name: string;
    limit: number;
  }): Promise<GuardVisitorCandidate[]>;
  getGuardVisitorStats(input: {
    range: GuardQueryRange;
    name: string;
    phoneLast4?: string;
    recentLimit: number;
  }): Promise<GuardVisitorStats>;
  recordGuardQueryAudit(input: GuardQueryAuditInput): Promise<void>;
}

export interface QueryRepository {
  getSession(sessionId: string): Promise<VisitorSessionRow | null>;
  getSessionFields(session: VisitorSessionRow): VisitorFields;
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
    TelephonyRepository,
    GuardAnalyticsRepository {}
