import fs from "node:fs";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export class AppDatabase {
  readonly pool: Pool;

  constructor(
    readonly databaseUrl: string,
    readonly schemaPath: string,
    readonly timezone = "Asia/Shanghai",
  ) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      options: `-c timezone=${timezone}`,
      connectionTimeoutMillis: 2000,
    });
  }

  async initializeSchema(): Promise<void> {
    const schemaSql = fs.readFileSync(this.schemaPath, "utf8");
    await this.pool.query(schemaSql);
  }

  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  async withClient<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await callback(client);
    } finally {
      client.release();
    }
  }

  async checkReadiness(): Promise<{
    ok: boolean;
    timezone?: string;
    schema_ready?: boolean;
    missing?: string[];
    error?: string;
  }> {
    try {
      const result = await this.pool.query<{
        timezone: string;
        has_time_function: boolean;
        has_sessions: boolean;
        has_registrations: boolean;
        has_turns: boolean;
        has_notifications: boolean;
        has_telephony_calls: boolean;
        has_telephony_events: boolean;
        has_telephony_turns: boolean;
      }>(
        `
        SELECT
          current_setting('TimeZone') AS timezone,
          to_regprocedure('public.china_now_text()') IS NOT NULL AS has_time_function,
          to_regclass('public.visitor_sessions') IS NOT NULL AS has_sessions,
          to_regclass('public.visitor_registrations') IS NOT NULL AS has_registrations,
          to_regclass('public.conversation_turns') IS NOT NULL AS has_turns,
          to_regclass('public.guard_notifications') IS NOT NULL AS has_notifications,
          to_regclass('public.telephony_calls') IS NOT NULL AS has_telephony_calls,
          to_regclass('public.telephony_events') IS NOT NULL AS has_telephony_events,
          to_regclass('public.telephony_turns') IS NOT NULL AS has_telephony_turns
        `,
      );
      const row = result.rows[0];
      const missing = [
        !row.has_time_function ? "china_now_text" : null,
        !row.has_sessions ? "visitor_sessions" : null,
        !row.has_registrations ? "visitor_registrations" : null,
        !row.has_turns ? "conversation_turns" : null,
        !row.has_notifications ? "guard_notifications" : null,
        !row.has_telephony_calls ? "telephony_calls" : null,
        !row.has_telephony_events ? "telephony_events" : null,
        !row.has_telephony_turns ? "telephony_turns" : null,
      ].filter((item): item is string => Boolean(item));
      return {
        ok: missing.length === 0,
        timezone: row.timezone,
        schema_ready: missing.length === 0,
        missing,
      };
    } catch (error) {
      return {
        ok: false,
        schema_ready: false,
        error: error instanceof Error ? error.message : "Database readiness check failed",
      };
    }
  }

  async transaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('TimeZone', $1, true)", [this.timezone]);
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
