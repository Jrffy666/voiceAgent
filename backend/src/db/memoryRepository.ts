import crypto from "node:crypto";

import type { ChatRepository } from "../services/chatService";
import type {
  ChatTurn,
  ConversationTurnRow,
  GuardNotificationRow,
  NotificationStatus,
  SessionStatus,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
} from "../types";
import { parseJson, stringifyJson } from "../utils/json";

function nowChinaTimeText(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return formatter.format(new Date()).replace(",", "");
}

export class MemoryRepository implements ChatRepository {
  private readonly sessions = new Map<string, VisitorSessionRow>();
  private readonly turns = new Map<string, ConversationTurnRow[]>();
  private readonly registrations = new Map<string, VisitorRegistrationRow>();
  private readonly notifications = new Map<string, GuardNotificationRow>();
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
    const now = nowChinaTimeText();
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

  async getRecentHistory(sessionId: string, turnLimit = 8): Promise<ChatTurn[]> {
    const turns = this.turns.get(sessionId) ?? [];
    return turns.slice(-turnLimit).flatMap((turn) => [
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
      const now = nowChinaTimeText();
      session.status = "failed";
      session.failure_reason = failureReason;
      session.updated_at = now;
      session.last_activity_at = now;
    }
  }

  async updateSession(input: {
    sessionId: string;
    status: SessionStatus;
    fields: VisitorFields;
    modelId?: string | null;
    modelDevice?: string | null;
    failureReason?: string | null;
  }): Promise<void> {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${input.sessionId}`);
    }
    const now = nowChinaTimeText();
    session.status = input.status;
    session.current_fields_json = stringifyJson(input.fields);
    session.model_id = input.modelId ?? null;
    session.model_device = input.modelDevice ?? null;
    session.failure_reason = input.failureReason ?? null;
    session.last_activity_at = now;
    session.updated_at = now;
    if (input.status === "completed" && !session.completed_at) {
      session.completed_at = now;
    }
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
    const now = nowChinaTimeText();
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
      created_at: now,
      updated_at: now,
    };
    this.registrations.set(input.sessionId, registration);
    return registration;
  }

  async createNotification(input: {
    registrationId: string;
    sessionId: string;
    channel: string;
    message: string;
    status: NotificationStatus;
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
      created_at: nowChinaTimeText(),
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
        notification.next_retry_at = input.status === "sent" ? null : (notification.next_retry_at ?? nowChinaTimeText());
        return notification;
      }
    }
    throw new Error(`Notification not found: ${input.notificationId}`);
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
      created_at: nowChinaTimeText(),
    };
    turns.push(turn);
    this.turns.set(input.sessionId, turns);
    return turn;
  }

  async transaction<T>(callback: (repository: ChatRepository) => Promise<T>): Promise<T> {
    return callback(this);
  }

  async listSessions(limit = 50): Promise<VisitorSessionRow[]> {
    return [...this.sessions.values()]
      .sort((left, right) => right.last_activity_at.localeCompare(left.last_activity_at))
      .slice(0, limit);
  }

  async listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]> {
    return this.turns.get(sessionId) ?? [];
  }

  async listRegistrations(
    options: {
      limit?: number;
      plateNumber?: string;
      phone?: string;
    } = {},
  ): Promise<VisitorRegistrationRow[]> {
    const plateNumber = options.plateNumber?.trim().toUpperCase().replace(/\s+/g, "");
    const phone = options.phone?.replace(/\D+/g, "");
    return [...this.registrations.values()]
      .filter((registration) => {
        const plateMatches =
          !plateNumber || registration.plate_number.toUpperCase().replace(/\s+/g, "").includes(plateNumber);
        const phoneMatches = !phone || registration.phone.replace(/\D+/g, "").includes(phone);
        return plateMatches && phoneMatches;
      })
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .slice(0, options.limit ?? 50);
  }

  async listNotifications(limit = 50): Promise<GuardNotificationRow[]> {
    return [...this.notifications.values()]
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .slice(0, limit);
  }

  async listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]> {
    return [...this.notifications.values()].filter((notification) => notification.session_id === sessionId);
  }
}
