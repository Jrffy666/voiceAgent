# Backend

TypeScript + Fastify orchestration layer for the VoiceAgent demo.

## Responsibilities

- Own visitor sessions and persistence.
- Call the Python `ai-agent` over HTTP.
- Generate the backend-owned `entry_time` after required visitor fields are complete.
- Save conversation turns, registrations, and guard notification records.
- Expose REST APIs for the frontend dashboard.
- Use PostgreSQL for concurrent persistence.
- Store generated timestamps as China standard time (`Asia/Shanghai`) text: `YYYY-MM-DD HH:mm:ss`.

## Database

Default connection:

```text
postgres://voice_agent:voice_agent@127.0.0.1:55432/voice_agent
```

Optional local PostgreSQL through Docker:

```powershell
docker compose -f ..\docker-compose.postgres.yml up -d
```

Or use the installed local PostgreSQL binaries without Docker:

```powershell
powershell.exe -ExecutionPolicy Bypass -File ..\scripts\init_local_postgres.ps1
```

For later runs:

```powershell
powershell.exe -ExecutionPolicy Bypass -File ..\scripts\start_local_postgres.ps1
```

Initialize the schema:

```powershell
npm.cmd run db:init
```

Schema initialization is explicit. The backend does not create or update tables during normal startup.

## Run

```powershell
npm.cmd install
npm.cmd run dev
```

The default server listens on:

```text
http://127.0.0.1:3000
```

The Python AI Agent should be running on:

```text
http://127.0.0.1:8001
```

The local Qwen TTS service should be running on:

```text
http://127.0.0.1:8002
```

AI Agent chat calls are bounded by:

```text
AI_AGENT_CHAT_TIMEOUT_MS=180000
```

TTS calls are controlled by:

```text
TTS_ENABLED=true
TTS_SERVICE_URL=http://127.0.0.1:8002
TTS_REQUEST_TIMEOUT_MS=180000
TTS_DEFAULT_SPEAKER=Vivian
```

`POST /api/chat` returns the text reply as `reply`. When the request includes
`include_speech=true` and TTS succeeds, it also returns `speech.audio_url`,
which points to the generated Qwen-TTS WAV file. Only `Vivian` and `Uncle_Fu`
are accepted as `tts_speaker` values.

The backend treats ai-agent `/chat` output as model candidates only. Field validation, correction handling, `missing_fields`, `is_complete`, `next_action`, `entry_time`, persistence, and notifications are owned here.

## Security

Local development defaults to:

```text
AUTH_MODE=dev
```

In staging or production, require an API key:

```text
AUTH_MODE=api_key
BACKEND_API_KEY=<strong-secret>
```

Clients must then send either:

```text
X-API-Key: <strong-secret>
```

or:

```text
Authorization: Bearer <strong-secret>
```

CORS is controlled by:

```text
ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
```

Rate limiting is controlled by:

```text
RATE_LIMIT_MAX=120
RATE_LIMIT_WINDOW=1 minute
```

`/live`, `/ready`, and `/health` remain public so process managers and load balancers can check service state.

## Notifications

Local development defaults to a local notification sender:

```text
NOTIFICATION_CHANNEL=local_console
```

To send real Enterprise WeChat / WeCom group robot messages, set:

```text
NOTIFICATION_CHANNEL=wecom_webhook
WECOM_WEBHOOK_URL=<group-robot-webhook-url>
```

Do not commit a real `WECOM_WEBHOOK_URL`. Keep it in the local process environment or an untracked local env file.

When a registration is complete, the backend creates a `guard_notifications` row as `pending`, sends the message through the configured sender, then updates the row to `sent` or `failed` with `failure_reason`.

Failed or interrupted notification sends are retried by the backend outbox worker:

```text
NOTIFICATION_RETRY_INTERVAL_MS=30000
NOTIFICATION_RETRY_BATCH_SIZE=20
NOTIFICATION_RETRY_DELAY_SECONDS=60
```

Set `NOTIFICATION_RETRY_INTERVAL_MS=0` to disable the worker.

## APIs

```text
GET  /live
GET  /ready
GET  /health
POST /api/chat
GET  /api/sessions
GET  /api/sessions/:sessionId
GET  /api/registrations
GET  /api/notifications
```

`/live` only checks that the backend process is running. `/ready` and `/health` check PostgreSQL schema readiness and AI Agent model readiness.

`POST /api/chat` validates requests at runtime:

```text
user_message   required string, 1-1000 characters
session_id     optional UUID
max_new_tokens optional integer, 32-768; frontend and ai-agent default to 192
include_speech optional boolean
tts_speaker    optional enum, Vivian or Uncle_Fu
```
