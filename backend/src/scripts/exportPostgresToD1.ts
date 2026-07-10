import fs from "node:fs/promises";
import path from "node:path";

import { Pool } from "pg";

interface TableExport {
  name: string;
  columns: readonly string[];
  orderBy: string;
}

const TABLES: readonly TableExport[] = [
  {
    name: "visitor_sessions",
    columns: [
      "session_id", "status", "current_fields_json", "model_id", "model_device", "started_at",
      "last_activity_at", "completed_at", "failure_reason", "created_at", "updated_at",
    ],
    orderBy: "created_at, session_id",
  },
  {
    name: "visitor_registrations",
    columns: [
      "registration_id", "session_id", "visitor_name", "plate_number", "plate_region_type",
      "plate_verification_note", "target_company", "phone", "visit_reason", "entry_time", "status",
      "created_at", "updated_at",
    ],
    orderBy: "created_at, registration_id",
  },
  {
    name: "conversation_turns",
    columns: [
      "turn_id", "session_id", "turn_index", "user_message", "agent_reply", "fields_snapshot_json",
      "missing_fields_json", "field_confidence_json", "rejected_fields_json", "next_action",
      "raw_model_output", "model_id", "latency_ms", "created_at",
    ],
    orderBy: "session_id, turn_index",
  },
  {
    name: "guard_notifications",
    columns: [
      "notification_id", "registration_id", "session_id", "channel", "message", "status",
      "failure_reason", "attempt_count", "last_attempt_at", "next_retry_at", "created_at", "sent_at",
    ],
    orderBy: "created_at, notification_id",
  },
  {
    name: "telephony_calls",
    columns: [
      "call_id", "provider", "provider_call_id", "session_id", "caller_number",
      "caller_number_normalized", "callee_number", "status", "started_at", "answered_at",
      "agent_first_audio_at", "notification_sent_at", "ended_at", "duration_ms", "hangup_cause",
      "failure_reason", "last_event_at", "created_at", "updated_at",
    ],
    orderBy: "created_at, call_id",
  },
  {
    name: "telephony_events",
    columns: [
      "event_id", "call_id", "provider_event_id", "event_type", "occurred_at", "raw_payload_json",
      "created_at",
    ],
    orderBy: "call_id, occurred_at, event_id",
  },
  {
    name: "telephony_turns",
    columns: [
      "telephony_turn_id", "call_id", "session_id", "turn_index", "status", "recording_uri",
      "transcript", "agent_reply", "asr_confidence", "silence_ms", "audio_input_ms", "asr_ms",
      "llm_ms", "validation_ms", "notification_ms", "tts_ms", "audio_output_ms", "total_ms",
      "started_at", "speech_final_at", "agent_audio_started_at", "completed_at", "failure_reason",
      "created_at", "updated_at",
    ],
    orderBy: "call_id, turn_index",
  },
];

function sqlValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Cannot export non-finite number: ${value}`);
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = value instanceof Date ? value.toISOString() : String(value);
  return `'${text.replace(/\0/g, "").replace(/'/g, "''")}'`;
}

async function main(): Promise<void> {
  const outputPath = process.argv[2];
  if (!outputPath) throw new Error("Usage: tsx exportPostgresToD1.ts <output.sql>");
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");

  const pool = new Pool({ connectionString, max: 1 });
  const lines = [
    "-- Generated PostgreSQL to D1 data import. Contains private visitor data.",
    "PRAGMA foreign_keys = ON;",
    "",
  ];
  const counts: Record<string, number> = {};
  try {
    for (const table of TABLES) {
      const result = await pool.query<Record<string, unknown>>(
        `SELECT ${table.columns.join(", ")} FROM ${table.name} ORDER BY ${table.orderBy}`,
      );
      counts[table.name] = result.rowCount ?? result.rows.length;
      lines.push(`-- ${table.name}: ${result.rows.length}`);
      for (const row of result.rows) {
        lines.push(
          `INSERT OR IGNORE INTO ${table.name} (${table.columns.join(", ")}) VALUES (${table.columns
            .map((column) => sqlValue(row[column]))
            .join(", ")});`,
        );
      }
      lines.push("");
    }
  } finally {
    await pool.end();
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  console.log(JSON.stringify({ outputPath: path.resolve(outputPath), counts }));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
