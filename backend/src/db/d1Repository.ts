import { nowChinaTimeText } from "../domain/fields";
import { deriveTelephonyCallPatch, TelephonyDomainError } from "../telephony/lifecycle";
import type {
  RecordTelephonyEventInput,
  RecordTelephonyTurnInput,
  StartTelephonyCallInput,
  TelephonyCallRow,
  TelephonyCallStatus,
  TelephonyEventRow,
  TelephonyTurnRow,
} from "../telephony/types";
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
import { parseJson, stringifyJson } from "../utils/json";
import type {
  AppRepository,
  CommitChatTurnInput,
  CommitChatTurnResult,
  CommitStructuredRegistrationInput,
  StructuredRegistrationRepository,
} from "./repositoryContracts";

type D1Client = Pick<D1DatabaseSession, "prepare" | "batch">;

function chinaTimeText(date: Date): string {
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
  return formatter.format(date).replace(",", "");
}

function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint|unique/i.test(error.message);
}

export class D1Repository implements AppRepository {
  private readonly client: D1Client;

  constructor(database: D1Database) {
    this.client = database.withSession("first-primary");
  }

  private async withSessionLease<T>(sessionId: string, callback: () => Promise<T>): Promise<T> {
    const ownerToken = crypto.randomUUID();
    const deadline = Date.now() + 10_000;
    const leaseMs = 240_000;
    while (Date.now() < deadline) {
      const now = Date.now();
      const acquired = await this.first<{ owner_token: string }>(
        `INSERT INTO session_locks (session_id, owner_token, expires_at_ms, acquired_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           owner_token = excluded.owner_token,
           expires_at_ms = excluded.expires_at_ms,
           acquired_at = excluded.acquired_at
         WHERE session_locks.expires_at_ms <= ?
         RETURNING owner_token`,
        sessionId,
        ownerToken,
        now + leaseMs,
        nowChinaTimeText(),
        now,
      );
      if (acquired?.owner_token === ownerToken) {
        try {
          return await callback();
        } finally {
          await this.run(
            "DELETE FROM session_locks WHERE session_id = ? AND owner_token = ?",
            sessionId,
            ownerToken,
          );
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Session is busy: ${sessionId}`);
  }

  async withSessionLock<T>(sessionId: string, callback: (repository: AppRepository) => Promise<T>): Promise<T> {
    return this.withSessionLease(sessionId, () => callback(this));
  }

  async withStructuredRegistrationLock<T>(
    sessionId: string,
    callback: (repository: StructuredRegistrationRepository) => Promise<T>,
  ): Promise<T> {
    return this.withSessionLease(sessionId, () => callback(this));
  }

  async createSession(sessionId = crypto.randomUUID()): Promise<VisitorSessionRow> {
    const now = nowChinaTimeText();
    await this.run(
      `INSERT INTO visitor_sessions (
         session_id, status, current_fields_json, started_at, last_activity_at, created_at, updated_at
       ) VALUES (?, 'collecting', '{}', ?, ?, ?, ?)`,
      sessionId,
      now,
      now,
      now,
      now,
    );
    const session = await this.getSession(sessionId);
    if (!session) throw new Error(`Created session could not be loaded: ${sessionId}`);
    return session;
  }

  async getSession(sessionId: string): Promise<VisitorSessionRow | null> {
    return this.first<VisitorSessionRow>("SELECT * FROM visitor_sessions WHERE session_id = ?", sessionId);
  }

  getSessionFields(session: VisitorSessionRow): VisitorFields {
    return parseJson<VisitorFields>(session.current_fields_json, {});
  }

  async getRecentHistory(sessionId: string, turnLimit = 8): Promise<ChatTurn[]> {
    const rows = await this.all<Pick<ConversationTurnRow, "user_message" | "agent_reply">>(
      `SELECT user_message, agent_reply FROM conversation_turns
       WHERE session_id = ? ORDER BY turn_index DESC LIMIT ?`,
      sessionId,
      turnLimit,
    );
    return rows.reverse().flatMap((row) => [
      { role: "user" as const, content: row.user_message },
      { role: "assistant" as const, content: row.agent_reply },
    ]);
  }

  async getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null> {
    return this.first<VisitorRegistrationRow>(
      "SELECT * FROM visitor_registrations WHERE session_id = ?",
      sessionId,
    );
  }

  async getVapiToolCall(toolCallId: string): Promise<VapiToolCallRow | null> {
    return this.first<VapiToolCallRow>("SELECT * FROM vapi_tool_calls WHERE tool_call_id = ?", toolCallId);
  }

  async commitStructuredRegistration(input: CommitStructuredRegistrationInput): Promise<{
    registration: VisitorRegistrationRow;
    notification: GuardNotificationRow;
    receipt: VapiToolCallRow;
  }> {
    const now = nowChinaTimeText();
    const fields = input.registration.fields;
    await this.client.batch([
      this.client
        .prepare(
          `INSERT INTO visitor_registrations (
             registration_id, session_id, visitor_name, plate_number, plate_region_type,
             plate_verification_note, target_company, phone, visit_reason, entry_time,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
        )
        .bind(
          input.registration.registrationId,
          input.toolCall.sessionId,
          fields.visitor_name ?? null,
          fields.plate_number,
          fields.plate_region_type ?? "mainland",
          fields.plate_verification_note ?? null,
          fields.target_company,
          fields.phone,
          fields.visit_reason,
          fields.entry_time,
          now,
          now,
        ),
      this.client
        .prepare(
          `INSERT INTO guard_notifications (
             notification_id, registration_id, session_id, channel, message, status, created_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .bind(
          input.notification.notificationId,
          input.registration.registrationId,
          input.toolCall.sessionId,
          input.notification.channel,
          input.notification.message,
          now,
        ),
      this.client
        .prepare(
          `UPDATE visitor_sessions SET
             status = 'completed', current_fields_json = ?, last_activity_at = ?,
             completed_at = COALESCE(completed_at, ?), failure_reason = NULL, updated_at = ?
           WHERE session_id = ?`,
        )
        .bind(stringifyJson(fields), now, now, now, input.toolCall.sessionId),
      this.client
        .prepare(
          `INSERT INTO vapi_tool_calls (
             tool_call_id, provider_call_id, call_id, session_id, tool_name,
             request_fingerprint, response_json, registration_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.toolCall.toolCallId,
          input.toolCall.providerCallId,
          input.toolCall.callId,
          input.toolCall.sessionId,
          input.toolCall.toolName,
          input.toolCall.requestFingerprint,
          input.toolCall.responseJson,
          input.registration.registrationId,
          now,
        ),
    ]);

    const [registration, notification, receipt] = await Promise.all([
      this.getRegistrationBySession(input.toolCall.sessionId),
      this.getNotificationByRegistration(input.registration.registrationId),
      this.getVapiToolCall(input.toolCall.toolCallId),
    ]);
    if (!registration || !notification || !receipt) {
      throw new Error(`Structured registration could not be loaded: ${input.toolCall.toolCallId}`);
    }
    return { registration, notification, receipt };
  }

  async recordStructuredRegistrationReceipt(
    input: CommitStructuredRegistrationInput["toolCall"] & { registrationId: string },
  ): Promise<VapiToolCallRow> {
    await this.run(
      `INSERT INTO vapi_tool_calls (
         tool_call_id, provider_call_id, call_id, session_id, tool_name,
         request_fingerprint, response_json, registration_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.toolCallId,
      input.providerCallId,
      input.callId,
      input.sessionId,
      input.toolName,
      input.requestFingerprint,
      input.responseJson,
      input.registrationId,
      nowChinaTimeText(),
    );
    const receipt = await this.getVapiToolCall(input.toolCallId);
    if (!receipt) throw new Error(`Structured registration receipt could not be loaded: ${input.toolCallId}`);
    return receipt;
  }

  async markSessionFailed(sessionId: string, failureReason: string): Promise<void> {
    const now = nowChinaTimeText();
    await this.run(
      `UPDATE visitor_sessions SET status = 'failed', failure_reason = ?,
       last_activity_at = ?, updated_at = ? WHERE session_id = ?`,
      failureReason,
      now,
      now,
      sessionId,
    );
  }

  async commitChatTurn(input: CommitChatTurnInput): Promise<CommitChatTurnResult> {
    const now = nowChinaTimeText();
    const statements: D1PreparedStatement[] = [];
    let registrationId: string | null = null;
    if (input.registration) {
      const existing = await this.getRegistrationBySession(input.session.sessionId);
      registrationId = existing?.registration_id ?? crypto.randomUUID();
      if (!existing) {
        const fields = input.registration.fields;
        statements.push(
          this.client
            .prepare(
              `INSERT INTO visitor_registrations (
                 registration_id, session_id, visitor_name, plate_number, plate_region_type,
                 plate_verification_note, target_company, phone, visit_reason, entry_time,
                 status, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
            )
            .bind(
              registrationId,
              input.session.sessionId,
              fields.visitor_name ?? null,
              fields.plate_number,
              fields.plate_region_type ?? "mainland",
              fields.plate_verification_note ?? null,
              fields.target_company,
              fields.phone,
              fields.visit_reason,
              fields.entry_time,
              now,
              now,
            ),
        );
      }
      statements.push(
        this.client
          .prepare(
            `INSERT INTO guard_notifications (
               notification_id, registration_id, session_id, channel, message, status, created_at
             ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
             ON CONFLICT(registration_id) DO NOTHING`,
          )
          .bind(
            crypto.randomUUID(),
            registrationId,
            input.session.sessionId,
            input.registration.notification.channel,
            input.registration.notification.message,
            now,
          ),
      );
    }

    statements.push(
      this.client
        .prepare(
          `UPDATE visitor_sessions SET
             status = ?, current_fields_json = ?, model_id = ?, model_device = ?,
             last_activity_at = ?,
             completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END,
             failure_reason = ?, updated_at = ?
           WHERE session_id = ?`,
        )
        .bind(
          input.session.status,
          stringifyJson(input.session.fields),
          input.session.modelId ?? null,
          input.session.modelDevice ?? null,
          now,
          input.session.status,
          now,
          input.session.failureReason ?? null,
          now,
          input.session.sessionId,
        ),
    );

    const turnId = crypto.randomUUID();
    statements.push(
      this.client
        .prepare(
          `INSERT INTO conversation_turns (
             turn_id, session_id, turn_index, user_message, agent_reply,
             fields_snapshot_json, missing_fields_json, field_confidence_json,
             rejected_fields_json, next_action, raw_model_output, model_id, latency_ms, created_at
           ) VALUES (
             ?, ?, (SELECT COALESCE(MAX(turn_index), 0) + 1 FROM conversation_turns WHERE session_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           )`,
        )
        .bind(
          turnId,
          input.turn.sessionId,
          input.turn.sessionId,
          input.turn.userMessage,
          input.turn.agentReply,
          stringifyJson(input.turn.fields),
          stringifyJson(input.turn.missingFields),
          stringifyJson(input.turn.fieldConfidence),
          stringifyJson(input.turn.rejectedFields),
          input.turn.nextAction ?? null,
          input.turn.rawModelOutput ?? null,
          input.turn.modelId ?? null,
          input.turn.latencyMs ?? null,
          now,
        ),
    );

    await this.client.batch(statements);
    const [registration, notification, turn] = await Promise.all([
      input.registration ? this.getRegistrationBySession(input.session.sessionId) : Promise.resolve(null),
      registrationId ? this.getNotificationByRegistration(registrationId) : Promise.resolve(null),
      this.first<ConversationTurnRow>("SELECT * FROM conversation_turns WHERE turn_id = ?", turnId),
    ]);
    if (!turn) throw new Error(`Committed conversation turn could not be loaded: ${turnId}`);
    if (input.registration && (!registration || !notification)) {
      throw new Error(`Committed registration could not be loaded: ${input.session.sessionId}`);
    }
    return { registration, notification, turn };
  }

  async listSessions(limit = 50): Promise<VisitorSessionRow[]> {
    return this.all<VisitorSessionRow>(
      "SELECT * FROM visitor_sessions ORDER BY last_activity_at DESC LIMIT ?",
      limit,
    );
  }

  async listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]> {
    return this.all<ConversationTurnRow>(
      "SELECT * FROM conversation_turns WHERE session_id = ? ORDER BY turn_index ASC",
      sessionId,
    );
  }

  async listRegistrations(
    options: { limit?: number; plateNumber?: string; phone?: string } = {},
  ): Promise<VisitorRegistrationRow[]> {
    const clauses: string[] = [];
    const values: unknown[] = [];
    const plate = options.plateNumber?.trim().toUpperCase().replace(/\s+/g, "");
    if (plate) {
      clauses.push("replace(upper(plate_number), ' ', '') LIKE ?");
      values.push(`%${plate}%`);
    }
    const phone = options.phone?.replace(/\D+/g, "");
    if (phone) {
      clauses.push("phone LIKE ?");
      values.push(`%${phone}%`);
    }
    values.push(options.limit ?? 50);
    return this.all<VisitorRegistrationRow>(
      `SELECT * FROM visitor_registrations ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY created_at DESC LIMIT ?`,
      ...values,
    );
  }

  async listNotifications(limit = 50): Promise<GuardNotificationRow[]> {
    return this.all<GuardNotificationRow>(
      "SELECT * FROM guard_notifications ORDER BY created_at DESC LIMIT ?",
      limit,
    );
  }

  async listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]> {
    return this.all<GuardNotificationRow>(
      "SELECT * FROM guard_notifications WHERE session_id = ? ORDER BY created_at ASC",
      sessionId,
    );
  }

  async getNotification(notificationId: string): Promise<GuardNotificationRow | null> {
    return this.first<GuardNotificationRow>(
      "SELECT * FROM guard_notifications WHERE notification_id = ?",
      notificationId,
    );
  }

  async claimNotificationForDelivery(input: {
    notificationId: string;
    retryDelaySeconds?: number;
  }): Promise<GuardNotificationRow | null> {
    const now = nowChinaTimeText();
    const nextRetry = chinaTimeText(new Date(Date.now() + (input.retryDelaySeconds ?? 60) * 1000));
    return this.first<GuardNotificationRow>(
      `UPDATE guard_notifications SET
         status = 'pending', attempt_count = attempt_count + 1,
         last_attempt_at = ?, next_retry_at = ?
       WHERE notification_id = ?
         AND status IN ('pending', 'failed')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
       RETURNING *`,
      now,
      nextRetry,
      input.notificationId,
      now,
    );
  }

  async listRetryableNotificationIds(input: { channel: string; limit?: number }): Promise<string[]> {
    const rows = await this.all<{ notification_id: string }>(
      `SELECT notification_id FROM guard_notifications
       WHERE channel = ? AND status IN ('pending', 'failed')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ORDER BY created_at ASC LIMIT ?`,
      input.channel,
      nowChinaTimeText(),
      input.limit ?? 100,
    );
    return rows.map((row) => row.notification_id);
  }

  async updateNotificationStatus(input: {
    notificationId: string;
    status: NotificationStatus;
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow> {
    await this.run(
      `UPDATE guard_notifications SET
         status = ?, failure_reason = ?, sent_at = ?,
         next_retry_at = CASE WHEN ? = 'sent' THEN NULL ELSE next_retry_at END
       WHERE notification_id = ? AND status != 'sent'`,
      input.status,
      input.failureReason ?? null,
      input.sentAt ?? null,
      input.status,
      input.notificationId,
    );
    const notification = await this.getNotification(input.notificationId);
    if (!notification) throw new Error(`Notification not found: ${input.notificationId}`);
    return notification;
  }

  async startTelephonyCall(
    input: Required<Pick<StartTelephonyCallInput, "provider" | "providerCallId" | "sessionId" | "startedAt">> &
      Pick<StartTelephonyCallInput, "callerNumber" | "calleeNumber"> & {
        callerNumberNormalized?: string | null;
      },
  ): Promise<{ call: TelephonyCallRow; created: boolean }> {
    const existing = await this.getTelephonyCallByProvider(input.provider, input.providerCallId);
    if (existing) {
      const now = nowChinaTimeText();
      await this.run(
        `UPDATE telephony_calls SET caller_number = COALESCE(caller_number, ?),
         caller_number_normalized = COALESCE(caller_number_normalized, ?),
         callee_number = COALESCE(callee_number, ?), updated_at = ? WHERE call_id = ?`,
        input.callerNumber ?? null,
        input.callerNumberNormalized ?? null,
        input.calleeNumber ?? null,
        now,
        existing.call_id,
      );
      return { call: (await this.getTelephonyCall(existing.call_id))!, created: false };
    }
    const bound = await this.first<{ call_id: string }>(
      "SELECT call_id FROM telephony_calls WHERE session_id = ?",
      input.sessionId,
    );
    if (bound) throw new TelephonyDomainError(409, "Visitor session is already bound to another telephony call");

    const now = nowChinaTimeText();
    const callId = crypto.randomUUID();
    try {
      await this.client.batch([
        this.client
          .prepare(
            `INSERT INTO visitor_sessions (
               session_id, status, current_fields_json, started_at, last_activity_at, created_at, updated_at
             ) VALUES (?, 'collecting', '{}', ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING`,
          )
          .bind(input.sessionId, now, now, now, now),
        this.client
          .prepare(
            `INSERT INTO telephony_calls (
               call_id, provider, provider_call_id, session_id, caller_number,
               caller_number_normalized, callee_number, status, started_at,
               last_event_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ringing', ?, ?, ?, ?)`,
          )
          .bind(
            callId,
            input.provider,
            input.providerCallId,
            input.sessionId,
            input.callerNumber ?? null,
            input.callerNumberNormalized ?? null,
            input.calleeNumber ?? null,
            input.startedAt,
            input.startedAt,
            now,
            now,
          ),
      ]);
    } catch (error) {
      if (!isConstraintError(error)) throw error;
      const raced = await this.getTelephonyCallByProvider(input.provider, input.providerCallId);
      if (raced) return { call: raced, created: false };
      throw new TelephonyDomainError(409, "Visitor session is already bound to another telephony call");
    }
    const call = await this.getTelephonyCall(callId);
    if (!call) throw new Error(`Created telephony call could not be loaded: ${callId}`);
    return { call, created: true };
  }

  async getTelephonyCall(callId: string): Promise<TelephonyCallRow | null> {
    return this.first<TelephonyCallRow>("SELECT * FROM telephony_calls WHERE call_id = ?", callId);
  }

  async getTelephonyCallByProvider(provider: string, providerCallId: string): Promise<TelephonyCallRow | null> {
    return this.first<TelephonyCallRow>(
      "SELECT * FROM telephony_calls WHERE provider = ? AND provider_call_id = ?",
      provider,
      providerCallId,
    );
  }

  async listTelephonyCalls(
    options: { limit?: number; status?: TelephonyCallStatus; callerNumberNormalized?: string } = {},
  ): Promise<TelephonyCallRow[]> {
    const clauses: string[] = [];
    const values: unknown[] = [];
    if (options.status) {
      clauses.push("status = ?");
      values.push(options.status);
    }
    if (options.callerNumberNormalized) {
      clauses.push("caller_number_normalized = ?");
      values.push(options.callerNumberNormalized);
    }
    values.push(options.limit ?? 50);
    return this.all<TelephonyCallRow>(
      `SELECT * FROM telephony_calls ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY started_at DESC LIMIT ?`,
      ...values,
    );
  }

  async recordTelephonyEvent(
    input: Required<Pick<RecordTelephonyEventInput, "callId" | "providerEventId" | "eventType" | "occurredAt">> &
      Pick<RecordTelephonyEventInput, "hangupCause" | "failureReason"> & { rawPayloadJson: string },
  ): Promise<{ call: TelephonyCallRow; event: TelephonyEventRow; created: boolean }> {
    const existing = await this.first<TelephonyEventRow>(
      "SELECT * FROM telephony_events WHERE call_id = ? AND provider_event_id = ?",
      input.callId,
      input.providerEventId,
    );
    const call = await this.getTelephonyCall(input.callId);
    if (!call) throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
    if (existing) {
      if (existing.event_type !== input.eventType) {
        throw new TelephonyDomainError(409, "Provider event ID was already used for another event type");
      }
      return { call, event: existing, created: false };
    }

    const patch = deriveTelephonyCallPatch(call, input);
    const eventId = crypto.randomUUID();
    const now = nowChinaTimeText();
    try {
      await this.client.batch([
        this.client
          .prepare(
            `INSERT INTO telephony_events (
               event_id, call_id, provider_event_id, event_type, occurred_at, raw_payload_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(eventId, input.callId, input.providerEventId, input.eventType, input.occurredAt, input.rawPayloadJson, now),
        this.client
          .prepare(
            `UPDATE telephony_calls SET status = COALESCE(?, status),
               answered_at = COALESCE(answered_at, ?), agent_first_audio_at = COALESCE(agent_first_audio_at, ?),
               notification_sent_at = COALESCE(notification_sent_at, ?), ended_at = COALESCE(ended_at, ?),
               duration_ms = COALESCE(duration_ms, ?), hangup_cause = COALESCE(hangup_cause, ?),
               failure_reason = COALESCE(failure_reason, ?),
               last_event_at = CASE WHEN last_event_at < ? THEN ? ELSE last_event_at END,
               updated_at = ? WHERE call_id = ?`,
          )
          .bind(
            patch.status ?? null,
            patch.answeredAt ?? null,
            patch.agentFirstAudioAt ?? null,
            patch.notificationSentAt ?? null,
            patch.endedAt ?? null,
            patch.durationMs ?? null,
            patch.hangupCause ?? null,
            patch.failureReason ?? null,
            input.occurredAt,
            input.occurredAt,
            now,
            input.callId,
          ),
      ]);
    } catch (error) {
      if (!isConstraintError(error)) throw error;
      const raced = await this.first<TelephonyEventRow>(
        "SELECT * FROM telephony_events WHERE call_id = ? AND provider_event_id = ?",
        input.callId,
        input.providerEventId,
      );
      if (!raced) throw error;
      if (raced.event_type !== input.eventType) {
        throw new TelephonyDomainError(409, "Provider event ID was already used for another event type");
      }
      const racedCall = await this.getTelephonyCall(input.callId);
      if (!racedCall) throw new Error(`Telephony call disappeared after event race: ${input.callId}`);
      return { call: racedCall, event: raced, created: false };
    }
    const [updatedCall, event] = await Promise.all([
      this.getTelephonyCall(input.callId),
      this.first<TelephonyEventRow>("SELECT * FROM telephony_events WHERE event_id = ?", eventId),
    ]);
    if (!updatedCall || !event) throw new Error(`Recorded telephony event could not be loaded: ${eventId}`);
    return { call: updatedCall, event, created: true };
  }

  async listTelephonyEvents(callId: string): Promise<TelephonyEventRow[]> {
    return this.all<TelephonyEventRow>(
      "SELECT * FROM telephony_events WHERE call_id = ? ORDER BY occurred_at ASC, created_at ASC",
      callId,
    );
  }

  async recordTelephonyTurn(
    input: Required<Pick<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">> &
      Omit<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">,
  ): Promise<{ turn: TelephonyTurnRow; created: boolean }> {
    const existing = await this.first<TelephonyTurnRow>(
      "SELECT * FROM telephony_turns WHERE call_id = ? AND turn_index = ?",
      input.callId,
      input.turnIndex,
    );
    if (existing) {
      if (
        existing.status !== input.status ||
        (input.transcript && existing.transcript && input.transcript !== existing.transcript) ||
        (input.agentReply && existing.agent_reply && input.agentReply !== existing.agent_reply)
      ) {
        throw new TelephonyDomainError(409, "Telephony turn index was already recorded with different content");
      }
      return { turn: existing, created: false };
    }
    const call = await this.getTelephonyCall(input.callId);
    if (!call) throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
    const turnId = crypto.randomUUID();
    const now = nowChinaTimeText();
    await this.run(
      `INSERT INTO telephony_turns (
         telephony_turn_id, call_id, session_id, turn_index, status, recording_uri, transcript,
         agent_reply, asr_confidence, silence_ms, audio_input_ms, asr_ms, llm_ms, validation_ms,
         notification_ms, tts_ms, audio_output_ms, total_ms, started_at, speech_final_at,
         agent_audio_started_at, completed_at, failure_reason, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      turnId,
      input.callId,
      call.session_id,
      input.turnIndex,
      input.status,
      input.recordingUri ?? null,
      input.transcript ?? null,
      input.agentReply ?? null,
      input.asrConfidence ?? null,
      input.silenceMs ?? null,
      input.audioInputMs ?? null,
      input.asrMs ?? null,
      input.llmMs ?? null,
      input.validationMs ?? null,
      input.notificationMs ?? null,
      input.ttsMs ?? null,
      input.audioOutputMs ?? null,
      input.totalMs ?? null,
      input.startedAt,
      input.speechFinalAt ?? null,
      input.agentAudioStartedAt ?? null,
      input.completedAt ?? null,
      input.failureReason ?? null,
      now,
      now,
    );
    const turn = await this.first<TelephonyTurnRow>(
      "SELECT * FROM telephony_turns WHERE telephony_turn_id = ?",
      turnId,
    );
    if (!turn) throw new Error(`Recorded telephony turn could not be loaded: ${turnId}`);
    return { turn, created: true };
  }

  async listTelephonyTurns(callId: string): Promise<TelephonyTurnRow[]> {
    return this.all<TelephonyTurnRow>(
      "SELECT * FROM telephony_turns WHERE call_id = ? ORDER BY turn_index ASC",
      callId,
    );
  }

  async getNotificationByRegistration(registrationId: string): Promise<GuardNotificationRow | null> {
    return this.first<GuardNotificationRow>(
      "SELECT * FROM guard_notifications WHERE registration_id = ? ORDER BY created_at ASC LIMIT 1",
      registrationId,
    );
  }

  private async first<T>(sql: string, ...values: unknown[]): Promise<T | null> {
    return this.client.prepare(sql).bind(...values).first<T>();
  }

  private async all<T>(sql: string, ...values: unknown[]): Promise<T[]> {
    const result = await this.client.prepare(sql).bind(...values).all<T>();
    return result.results;
  }

  private async run(sql: string, ...values: unknown[]): Promise<D1Result> {
    return this.client.prepare(sql).bind(...values).run();
  }
}
