import fs from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const BACKEND_ROOT = path.resolve(PROJECT_ROOT, "backend");

loadEnvFile(path.resolve(BACKEND_ROOT, ".env"));
loadEnvFile(path.resolve(PROJECT_ROOT, ".env"));

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = unwrapEnvValue(trimmed.slice(separatorIndex + 1).trim());
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function unwrapEnvValue(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function resolveProjectPath(value: string): string {
  if (path.isAbsolute(value)) {
    return value;
  }
  return path.resolve(PROJECT_ROOT, value);
}

function parseList(value: string | undefined, fallback: string[]): string[] {
  if (!value) {
    return fallback;
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

const nodeEnv = process.env.NODE_ENV ?? "development";
const authMode = process.env.AUTH_MODE ?? (nodeEnv === "production" ? "api_key" : "dev");
const persistenceMode = process.env.PERSISTENCE_MODE ?? process.env.STORAGE_MODE ?? "postgres";

export const config = {
  nodeEnv,
  persistenceMode,
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
  aiAgentUrl: process.env.AI_AGENT_URL ?? "http://127.0.0.1:8001",
  aiAgentChatTimeoutMs: Number(process.env.AI_AGENT_CHAT_TIMEOUT_MS ?? 180000),
  ttsEnabled: parseBoolean(process.env.TTS_ENABLED, true),
  ttsServiceUrl: process.env.TTS_SERVICE_URL ?? "http://127.0.0.1:8002",
  ttsRequestTimeoutMs: Number(process.env.TTS_REQUEST_TIMEOUT_MS ?? 180000),
  ttsDefaultSpeaker: process.env.TTS_DEFAULT_SPEAKER ?? "Vivian",
  ttsDefaultInstruct:
    process.env.TTS_DEFAULT_INSTRUCT ??
    "用标准普通话、自然、礼貌、清晰、适合电话门岗登记的语气说。",
  databaseUrl:
    process.env.DATABASE_URL ??
    process.env.POSTGRES_URL ??
    "postgres://voice_agent:voice_agent@127.0.0.1:55432/voice_agent",
  schemaPath: resolveProjectPath(process.env.SCHEMA_PATH ?? "data/postgres_schema.sql"),
  databaseTimezone: process.env.DATABASE_TIMEZONE ?? "Asia/Shanghai",
  notificationChannel: process.env.NOTIFICATION_CHANNEL ?? "local_console",
  wecomWebhookUrl: process.env.WECOM_WEBHOOK_URL ?? "",
  authMode,
  backendApiKey: process.env.BACKEND_API_KEY ?? "",
  allowedOrigins: parseList(process.env.ALLOWED_ORIGINS, [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
  ]),
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 120),
  rateLimitWindow: process.env.RATE_LIMIT_WINDOW ?? "1 minute",
  notificationRetryIntervalMs: Number(process.env.NOTIFICATION_RETRY_INTERVAL_MS ?? 30000),
  notificationRetryBatchSize: Number(process.env.NOTIFICATION_RETRY_BATCH_SIZE ?? 20),
  notificationRetryDelaySeconds: Number(process.env.NOTIFICATION_RETRY_DELAY_SECONDS ?? 60),
};
