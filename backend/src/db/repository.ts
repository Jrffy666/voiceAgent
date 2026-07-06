import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";

import type { AppDatabase } from "./database";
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

type Queryable = AppDatabase | PoolClient;

function isDatabase(queryable: Queryable): queryable is AppDatabase {
  return "transaction" in queryable;
}

export class Repository {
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

  async createSession(sessionId = crypto.randomUUID()): Promise<VisitorSessionRow> {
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
    intent?: string | null;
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
        intent,
        fields_snapshot_json,
        missing_fields_json,
        field_confidence_json,
        rejected_fields_json,
        next_action,
        raw_model_output,
        model_id,
        latency_ms
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `,
      [
        turnId,
        input.sessionId,
        indexResult.rows[0]?.next_index ?? 1,
        input.userMessage,
        input.agentReply,
        input.intent ?? null,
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

  private async lockSession(sessionId: string): Promise<void> {
    await this.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [sessionId]);
  }

  private async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    if (isDatabase(this.queryable)) {
      return this.queryable.query<T>(sql, params);
    }
    return this.queryable.query<T>(sql, params);
  }
}
