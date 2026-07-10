import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";

import type { AppDatabase } from "./database";
import type {
  ChatRepository,
  CommitChatTurnInput,
  CommitChatTurnResult,
} from "./repositoryContracts";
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
import { deriveTelephonyCallPatch, TelephonyDomainError } from "../telephony/lifecycle";
import type { TelephonyRepository } from "../telephony/repository";
import type {
  RecordTelephonyEventInput,
  RecordTelephonyTurnInput,
  StartTelephonyCallInput,
  TelephonyCallRow,
  TelephonyCallStatus,
  TelephonyEventRow,
  TelephonyTurnRow,
} from "../telephony/types";

type Queryable = AppDatabase | PoolClient;

function isDatabase(queryable: Queryable): queryable is AppDatabase {
  return "transaction" in queryable;
}

export class Repository implements ChatRepository, TelephonyRepository {
  constructor(
    private readonly database: AppDatabase,
    private readonly queryable: Queryable = database,
  ) {}

  withClient(client: PoolClient): Repository {
    return new Repository(this.database, client);
  }

  async transaction<T>(callback: (repository: Repository) => Promise<T>): Promise<T> {
    if (!isDatabase(this.queryable)) {
      const client = this.queryable;
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('TimeZone', $1, true)", [this.database.timezone]);
        const result = await callback(this.withClient(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    return this.database.transaction((client) => callback(this.withClient(client)));
  }

  async commitChatTurn(input: CommitChatTurnInput): Promise<CommitChatTurnResult> {
    return this.transaction(async (repository) => {
      let registration: VisitorRegistrationRow | null = null;
      let notification: GuardNotificationRow | null = null;
      if (input.registration) {
        registration = await repository.createRegistration({
          sessionId: input.session.sessionId,
          fields: input.registration.fields,
        });
        notification = await repository.createNotification({
          registrationId: registration.registration_id,
          sessionId: input.session.sessionId,
          channel: input.registration.notification.channel,
          message: input.registration.notification.message,
          status: "pending",
          sentAt: null,
        });
      }
      await repository.updateSession(input.session);
      const turn = await repository.insertConversationTurn(input.turn);
      return { registration, notification, turn };
    });
  }

  async withSessionLock<T>(sessionId: string, callback: (repository: Repository) => Promise<T>): Promise<T> {
    return this.database.withClient(async (client) => {
      let locked = false;
      try {
        await client.query("SELECT pg_advisory_lock(hashtext($1)::bigint)", [sessionId]);
        locked = true;
        return await callback(this.withClient(client));
      } finally {
        if (locked) {
          await client.query("SELECT pg_advisory_unlock(hashtext($1)::bigint)", [sessionId]).catch(() => undefined);
        }
      }
    });
  }

  async createSession(sessionId: string = crypto.randomUUID()): Promise<VisitorSessionRow> {
    await this.query(
      `
      INSERT INTO visitor_sessions (session_id, current_fields_json)
      VALUES ($1, $2)
      `,
      [sessionId, "{}"],
    );
    const session = await this.getSession(sessionId);
    if (!session) {
      throw new Error(`Created session could not be loaded: ${sessionId}`);
    }
    return session;
  }

  async getSession(sessionId: string): Promise<VisitorSessionRow | null> {
    const result = await this.query<VisitorSessionRow>("SELECT * FROM visitor_sessions WHERE session_id = $1", [sessionId]);
    return result.rows[0] ?? null;
  }

  async updateSession(input: {
    sessionId: string;
    status: SessionStatus;
    fields: VisitorFields;
    modelId?: string | null;
    modelDevice?: string | null;
    failureReason?: string | null;
  }): Promise<void> {
    const completedExpression = input.status === "completed" ? "COALESCE(completed_at, china_now_text())" : "completed_at";
    await this.query(
      `
      UPDATE visitor_sessions
      SET status = $1,
          current_fields_json = $2,
          model_id = $3,
          model_device = $4,
          last_activity_at = china_now_text(),
          completed_at = ${completedExpression},
          failure_reason = $5,
          updated_at = china_now_text()
      WHERE session_id = $6
      `,
      [
        input.status,
        stringifyJson(input.fields),
        input.modelId ?? null,
        input.modelDevice ?? null,
        input.failureReason ?? null,
        input.sessionId,
      ],
    );
  }

  async markSessionFailed(sessionId: string, failureReason: string): Promise<void> {
    await this.query(
      `
      UPDATE visitor_sessions
      SET status = 'failed',
          failure_reason = $1,
          last_activity_at = china_now_text(),
          updated_at = china_now_text()
      WHERE session_id = $2
      `,
      [failureReason, sessionId],
    );
  }

  getSessionFields(session: VisitorSessionRow): VisitorFields {
    return parseJson<VisitorFields>(session.current_fields_json, {});
  }

  async getRecentHistory(sessionId: string, turnLimit = 8): Promise<ChatTurn[]> {
    const result = await this.query<Pick<ConversationTurnRow, "user_message" | "agent_reply">>(
      `
      SELECT user_message, agent_reply
      FROM conversation_turns
      WHERE session_id = $1
      ORDER BY turn_index DESC
      LIMIT $2
      `,
      [sessionId, turnLimit],
    );

    return result.rows.reverse().flatMap((row) => [
      { role: "user" as const, content: row.user_message },
      { role: "assistant" as const, content: row.agent_reply },
    ]);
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
    await this.lockSession(input.sessionId);
    const indexResult = await this.query<{ next_index: number }>(
      "SELECT COALESCE(MAX(turn_index), 0) + 1 AS next_index FROM conversation_turns WHERE session_id = $1",
      [input.sessionId],
    );
    const turnId = crypto.randomUUID();

    await this.query(
      `
      INSERT INTO conversation_turns (
        turn_id,
        session_id,
        turn_index,
        user_message,
        agent_reply,
        fields_snapshot_json,
        missing_fields_json,
        field_confidence_json,
        rejected_fields_json,
        next_action,
        raw_model_output,
        model_id,
        latency_ms
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      `,
      [
        turnId,
        input.sessionId,
        indexResult.rows[0]?.next_index ?? 1,
        input.userMessage,
        input.agentReply,
        stringifyJson(input.fields),
        stringifyJson(input.missingFields),
        stringifyJson(input.fieldConfidence),
        stringifyJson(input.rejectedFields),
        input.nextAction ?? null,
        input.rawModelOutput ?? null,
        input.modelId ?? null,
        input.latencyMs ?? null,
      ],
    );

    const turn = await this.getConversationTurn(turnId);
    if (!turn) {
      throw new Error(`Created conversation turn could not be loaded: ${turnId}`);
    }
    return turn;
  }

  async getConversationTurn(turnId: string): Promise<ConversationTurnRow | null> {
    const result = await this.query<ConversationTurnRow>("SELECT * FROM conversation_turns WHERE turn_id = $1", [turnId]);
    return result.rows[0] ?? null;
  }

  async getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null> {
    const result = await this.query<VisitorRegistrationRow>("SELECT * FROM visitor_registrations WHERE session_id = $1", [
      sessionId,
    ]);
    return result.rows[0] ?? null;
  }

  async createRegistration(input: {
    sessionId: string;
    fields: Required<Pick<VisitorFields, "plate_number" | "target_company" | "phone" | "visit_reason" | "entry_time">> &
      Pick<VisitorFields, "visitor_name" | "plate_region_type" | "plate_verification_note">;
  }): Promise<VisitorRegistrationRow> {
    const registrationId = crypto.randomUUID();
    await this.query(
      `
      INSERT INTO visitor_registrations (
        registration_id,
        session_id,
        visitor_name,
        plate_number,
        plate_region_type,
        plate_verification_note,
        target_company,
        phone,
        visit_reason,
        entry_time
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (session_id) DO NOTHING
      `,
      [
        registrationId,
        input.sessionId,
        input.fields.visitor_name ?? null,
        input.fields.plate_number,
        input.fields.plate_region_type ?? "mainland",
        input.fields.plate_verification_note ?? null,
        input.fields.target_company,
        input.fields.phone,
        input.fields.visit_reason,
        input.fields.entry_time,
      ],
    );

    const registration = await this.getRegistrationBySession(input.sessionId);
    if (!registration) {
      throw new Error(`Registration could not be loaded for session: ${input.sessionId}`);
    }
    return registration;
  }

  async getNotificationByRegistration(registrationId: string): Promise<GuardNotificationRow | null> {
    const result = await this.query<GuardNotificationRow>(
      "SELECT * FROM guard_notifications WHERE registration_id = $1 ORDER BY created_at ASC LIMIT 1",
      [registrationId],
    );
    return result.rows[0] ?? null;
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
    const notificationId = crypto.randomUUID();
    await this.query(
      `
      INSERT INTO guard_notifications (
        notification_id,
        registration_id,
        session_id,
        channel,
        message,
        status,
        failure_reason,
        sent_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (registration_id) DO NOTHING
      `,
      [
        notificationId,
        input.registrationId,
        input.sessionId,
        input.channel,
        input.message,
        input.status,
        input.failureReason ?? null,
        input.sentAt ?? null,
      ],
    );

    const notification = await this.getNotificationByRegistration(input.registrationId);
    if (!notification) {
      throw new Error(`Notification could not be loaded for registration: ${input.registrationId}`);
    }
    return notification;
  }

  async updateNotificationStatus(input: {
    notificationId: string;
    status: NotificationStatus;
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow> {
    await this.query(
      `
      UPDATE guard_notifications
      SET status = $1,
          failure_reason = $2,
          sent_at = $3,
          next_retry_at = CASE WHEN $1 = 'sent' THEN NULL ELSE COALESCE(next_retry_at, china_now_text()) END
      WHERE notification_id = $4
      `,
      [input.status, input.failureReason ?? null, input.sentAt ?? null, input.notificationId],
    );

    const result = await this.query<GuardNotificationRow>("SELECT * FROM guard_notifications WHERE notification_id = $1", [
      input.notificationId,
    ]);
    const notification = result.rows[0];
    if (!notification) {
      throw new Error(`Notification could not be loaded: ${input.notificationId}`);
    }
    return notification;
  }

  async listSessions(limit = 50): Promise<VisitorSessionRow[]> {
    const result = await this.query<VisitorSessionRow>(
      "SELECT * FROM visitor_sessions ORDER BY last_activity_at DESC LIMIT $1",
      [limit],
    );
    return result.rows;
  }

  async listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]> {
    const result = await this.query<ConversationTurnRow>(
      "SELECT * FROM conversation_turns WHERE session_id = $1 ORDER BY turn_index ASC",
      [sessionId],
    );
    return result.rows;
  }

  async listRegistrations(
    options: {
      limit?: number;
      plateNumber?: string;
      phone?: string;
    } = {},
  ): Promise<VisitorRegistrationRow[]> {
    const limit = options.limit ?? 50;
    const conditions: string[] = [];
    const params: unknown[] = [];

    const plateNumber = options.plateNumber?.trim().toUpperCase().replace(/\s+/g, "");
    if (plateNumber) {
      params.push(`%${plateNumber}%`);
      conditions.push(`regexp_replace(upper(plate_number), '[[:space:]]+', '', 'g') LIKE $${params.length}`);
    }

    const phone = options.phone?.replace(/\D+/g, "");
    if (phone) {
      params.push(`%${phone}%`);
      conditions.push(`regexp_replace(phone, '[^0-9]+', '', 'g') LIKE $${params.length}`);
    }

    params.push(limit);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await this.query<VisitorRegistrationRow>(
      `
      SELECT *
      FROM visitor_registrations
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT $${params.length}
      `,
      params,
    );
    return result.rows;
  }

  async listNotifications(limit = 50): Promise<GuardNotificationRow[]> {
    const result = await this.query<GuardNotificationRow>(
      "SELECT * FROM guard_notifications ORDER BY created_at DESC LIMIT $1",
      [limit],
    );
    return result.rows;
  }

  async listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]> {
    const result = await this.query<GuardNotificationRow>(
      "SELECT * FROM guard_notifications WHERE session_id = $1 ORDER BY created_at ASC",
      [sessionId],
    );
    return result.rows;
  }

  async claimRetryableNotifications(input: {
    channel: string;
    limit?: number;
    retryDelaySeconds?: number;
  }): Promise<GuardNotificationRow[]> {
    const limit = input.limit ?? 20;
    const retryDelaySeconds = input.retryDelaySeconds ?? 60;
    return this.transaction(async (repository) => {
      const result = await repository.query<GuardNotificationRow>(
        `
        WITH due AS (
          SELECT notification_id
          FROM guard_notifications
          WHERE channel = $1
            AND status IN ('pending', 'failed')
            AND (next_retry_at IS NULL OR next_retry_at <= china_now_text())
          ORDER BY created_at ASC
          LIMIT $2
          FOR UPDATE SKIP LOCKED
        )
        UPDATE guard_notifications
        SET attempt_count = attempt_count + 1,
            last_attempt_at = china_now_text(),
            next_retry_at = to_char(
              (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai') + (($3::text || ' seconds')::interval),
              'YYYY-MM-DD HH24:MI:SS'
            )
        WHERE notification_id IN (SELECT notification_id FROM due)
        RETURNING *
        `,
        [input.channel, limit, retryDelaySeconds],
      );
      return result.rows;
    });
  }

  async startTelephonyCall(
    input: Required<Pick<StartTelephonyCallInput, "provider" | "providerCallId" | "sessionId" | "startedAt">> &
      Pick<StartTelephonyCallInput, "callerNumber" | "calleeNumber"> & {
        callerNumberNormalized?: string | null;
      },
  ): Promise<{ call: TelephonyCallRow; created: boolean }> {
    return this.transaction(async (repository) => {
      await repository.lockTelephonyKey(`provider:${input.provider}:${input.providerCallId}`);
      const existing = await repository.getTelephonyCallByProvider(input.provider, input.providerCallId);
      if (existing) {
        await repository.query(
          `
          UPDATE telephony_calls
          SET caller_number = COALESCE(caller_number, $1),
              caller_number_normalized = COALESCE(caller_number_normalized, $2),
              callee_number = COALESCE(callee_number, $3),
              updated_at = china_now_text()
          WHERE call_id = $4
          `,
          [
            input.callerNumber ?? null,
            input.callerNumberNormalized ?? null,
            input.calleeNumber ?? null,
            existing.call_id,
          ],
        );
        const enriched = await repository.getTelephonyCall(existing.call_id);
        if (!enriched) {
          throw new Error(`Telephony call could not be loaded: ${existing.call_id}`);
        }
        return { call: enriched, created: false };
      }

      const sessionBinding = await repository.query<{ call_id: string }>(
        "SELECT call_id FROM telephony_calls WHERE session_id = $1",
        [input.sessionId],
      );
      if (sessionBinding.rows[0]) {
        throw new TelephonyDomainError(409, "Visitor session is already bound to another telephony call");
      }

      await repository.query(
        `
        INSERT INTO visitor_sessions (session_id, current_fields_json)
        VALUES ($1, '{}')
        ON CONFLICT (session_id) DO NOTHING
        `,
        [input.sessionId],
      );

      const callId = crypto.randomUUID();
      await repository.query(
        `
        INSERT INTO telephony_calls (
          call_id,
          provider,
          provider_call_id,
          session_id,
          caller_number,
          caller_number_normalized,
          callee_number,
          status,
          started_at,
          last_event_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'ringing', $8, $8)
        `,
        [
          callId,
          input.provider,
          input.providerCallId,
          input.sessionId,
          input.callerNumber ?? null,
          input.callerNumberNormalized ?? null,
          input.calleeNumber ?? null,
          input.startedAt,
        ],
      );
      const call = await repository.getTelephonyCall(callId);
      if (!call) {
        throw new Error(`Created telephony call could not be loaded: ${callId}`);
      }
      return { call, created: true };
    });
  }

  async getTelephonyCall(callId: string): Promise<TelephonyCallRow | null> {
    const result = await this.query<TelephonyCallRow>("SELECT * FROM telephony_calls WHERE call_id = $1", [callId]);
    return result.rows[0] ?? null;
  }

  async getTelephonyCallByProvider(provider: string, providerCallId: string): Promise<TelephonyCallRow | null> {
    const result = await this.query<TelephonyCallRow>(
      "SELECT * FROM telephony_calls WHERE provider = $1 AND provider_call_id = $2",
      [provider, providerCallId],
    );
    return result.rows[0] ?? null;
  }

  async listTelephonyCalls(
    options: {
      limit?: number;
      status?: TelephonyCallStatus;
      callerNumberNormalized?: string;
    } = {},
  ): Promise<TelephonyCallRow[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.status) {
      params.push(options.status);
      conditions.push(`status = $${params.length}`);
    }
    if (options.callerNumberNormalized) {
      params.push(options.callerNumberNormalized);
      conditions.push(`caller_number_normalized = $${params.length}`);
    }
    params.push(options.limit ?? 50);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await this.query<TelephonyCallRow>(
      `SELECT * FROM telephony_calls ${where} ORDER BY started_at DESC LIMIT $${params.length}`,
      params,
    );
    return result.rows;
  }

  async recordTelephonyEvent(
    input: Required<
      Pick<RecordTelephonyEventInput, "callId" | "providerEventId" | "eventType" | "occurredAt">
    > &
      Pick<RecordTelephonyEventInput, "hangupCause" | "failureReason"> & {
        rawPayloadJson: string;
      },
  ): Promise<{ call: TelephonyCallRow; event: TelephonyEventRow; created: boolean }> {
    return this.transaction(async (repository) => {
      await repository.lockTelephonyKey(`call:${input.callId}`);
      const existingResult = await repository.query<TelephonyEventRow>(
        "SELECT * FROM telephony_events WHERE call_id = $1 AND provider_event_id = $2",
        [input.callId, input.providerEventId],
      );
      const existing = existingResult.rows[0];
      if (existing) {
        if (existing.event_type !== input.eventType) {
          throw new TelephonyDomainError(409, "Provider event ID was already used for another event type");
        }
        const existingCall = await repository.getTelephonyCall(input.callId);
        if (!existingCall) {
          throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
        }
        return { call: existingCall, event: existing, created: false };
      }

      const call = await repository.getTelephonyCall(input.callId);
      if (!call) {
        throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
      }
      const patch = deriveTelephonyCallPatch(call, input);
      const eventId = crypto.randomUUID();
      await repository.query(
        `
        INSERT INTO telephony_events (
          event_id, call_id, provider_event_id, event_type, occurred_at, raw_payload_json
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [eventId, input.callId, input.providerEventId, input.eventType, input.occurredAt, input.rawPayloadJson],
      );
      await repository.query(
        `
        UPDATE telephony_calls
        SET status = COALESCE($1, status),
            answered_at = COALESCE(answered_at, $2),
            agent_first_audio_at = COALESCE(agent_first_audio_at, $3),
            notification_sent_at = COALESCE(notification_sent_at, $4),
            ended_at = COALESCE(ended_at, $5),
            duration_ms = COALESCE(duration_ms, $6),
            hangup_cause = COALESCE(hangup_cause, $7),
            failure_reason = COALESCE(failure_reason, $8),
            last_event_at = CASE WHEN last_event_at < $9 THEN $9 ELSE last_event_at END,
            updated_at = china_now_text()
        WHERE call_id = $10
        `,
        [
          patch.status ?? null,
          patch.answeredAt ?? null,
          patch.agentFirstAudioAt ?? null,
          patch.notificationSentAt ?? null,
          patch.endedAt ?? null,
          patch.durationMs ?? null,
          patch.hangupCause ?? null,
          patch.failureReason ?? null,
          input.occurredAt,
          input.callId,
        ],
      );
      const [updatedCall, eventResult] = await Promise.all([
        repository.getTelephonyCall(input.callId),
        repository.query<TelephonyEventRow>("SELECT * FROM telephony_events WHERE event_id = $1", [eventId]),
      ]);
      const event = eventResult.rows[0];
      if (!updatedCall || !event) {
        throw new Error(`Recorded telephony event could not be loaded: ${eventId}`);
      }
      return { call: updatedCall, event, created: true };
    });
  }

  async listTelephonyEvents(callId: string): Promise<TelephonyEventRow[]> {
    const result = await this.query<TelephonyEventRow>(
      "SELECT * FROM telephony_events WHERE call_id = $1 ORDER BY occurred_at ASC, created_at ASC",
      [callId],
    );
    return result.rows;
  }

  async recordTelephonyTurn(
    input: Required<Pick<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">> &
      Omit<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">,
  ): Promise<{ turn: TelephonyTurnRow; created: boolean }> {
    return this.transaction(async (repository) => {
      await repository.lockTelephonyKey(`call:${input.callId}`);
      const existingResult = await repository.query<TelephonyTurnRow>(
        "SELECT * FROM telephony_turns WHERE call_id = $1 AND turn_index = $2",
        [input.callId, input.turnIndex],
      );
      const existing = existingResult.rows[0];
      if (existing) {
        if (
          existing.status !== input.status ||
          (input.transcript && existing.transcript && existing.transcript !== input.transcript) ||
          (input.agentReply && existing.agent_reply && existing.agent_reply !== input.agentReply)
        ) {
          throw new TelephonyDomainError(409, "Telephony turn index was already recorded with different content");
        }
        return { turn: existing, created: false };
      }

      const call = await repository.getTelephonyCall(input.callId);
      if (!call) {
        throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
      }
      const turnId = crypto.randomUUID();
      await repository.query(
        `
        INSERT INTO telephony_turns (
          telephony_turn_id, call_id, session_id, turn_index, status,
          recording_uri, transcript, agent_reply, asr_confidence,
          silence_ms, audio_input_ms, asr_ms, llm_ms, validation_ms,
          notification_ms, tts_ms, audio_output_ms, total_ms,
          started_at, speech_final_at, agent_audio_started_at, completed_at, failure_reason
        )
        VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9,
          $10, $11, $12, $13, $14,
          $15, $16, $17, $18,
          $19, $20, $21, $22, $23
        )
        `,
        [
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
        ],
      );
      const result = await repository.query<TelephonyTurnRow>(
        "SELECT * FROM telephony_turns WHERE telephony_turn_id = $1",
        [turnId],
      );
      const turn = result.rows[0];
      if (!turn) {
        throw new Error(`Recorded telephony turn could not be loaded: ${turnId}`);
      }
      return { turn, created: true };
    });
  }

  async listTelephonyTurns(callId: string): Promise<TelephonyTurnRow[]> {
    const result = await this.query<TelephonyTurnRow>(
      "SELECT * FROM telephony_turns WHERE call_id = $1 ORDER BY turn_index ASC",
      [callId],
    );
    return result.rows;
  }

  private async lockSession(sessionId: string): Promise<void> {
    await this.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [sessionId]);
  }

  private async lockTelephonyKey(key: string): Promise<void> {
    await this.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [`telephony:${key}`]);
  }

  private async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    if (isDatabase(this.queryable)) {
      return this.queryable.query<T>(sql, params);
    }
    return this.queryable.query<T>(sql, params);
  }
}
