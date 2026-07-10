# Backend

Cloudflare-first backend for the VoiceAgent visitor registration system.

## Production architecture

The production voice path is split into two Workers:

1. `voice-agent-vapi-ingress` is public. It authenticates Vapi webhooks, limits and parses request bodies, normalizes Vapi events, and calls Core through a Service Binding. It has no D1, Queue, or WeCom binding.
2. `voice-agent-api` is private (`workers_dev: false`). It validates visitor fields, writes D1 transactions, records call lifecycle events, publishes notification jobs, serves dashboard APIs, and consumes the notification Queue.

Vapi owns production ASR, TTS, and conversational model execution. The cloud Core does not depend on the local Python/Qwen service. The legacy `/api/chat` and model routes remain available for local testing only and return `503` while `AI_AGENT_ENABLED=false`.

Persistent data is stored in D1. Enterprise WeChat delivery uses a Queue-backed outbox plus a scheduled recovery scan, so a transient Queue or webhook failure does not create a second visitor registration.

## Cloud responsibilities

- Authenticate and normalize Vapi server events.
- Validate plate number, target company, phone number, and visit reason again on the backend.
- Generate the backend-owned China-time `entry_time`.
- Deduplicate by Vapi `toolCallId` and by visitor session.
- Atomically create the registration, pending notification, completed session, and Vapi receipt.
- Deliver WeCom notifications asynchronously with retry recovery.
- Expose query APIs to the Cloudflare-hosted frontend through a Service Binding.

Local GPU inference, audio transcoding, and real-time media transport are deliberately outside the Worker runtime. Vapi now owns those parts. The Node/Fastify/PostgreSQL entry point is retained as a local compatibility path, not as the production cloud backend.

## Commands

```powershell
npm.cmd install
npm.cmd run typecheck
npm.cmd run typecheck:worker
npm.cmd run typecheck:vapi-worker
npm.cmd run test:d1
npm.cmd run test:vapi
```

Run Workers locally:

```powershell
npm.cmd run dev:worker
npm.cmd run dev:vapi-worker
```

Regenerate binding types after editing a Wrangler configuration:

```powershell
npm.cmd run types:worker
npm.cmd run types:vapi-worker
```

## Configuration

Core configuration is in `wrangler.jsonc`. Vapi ingress configuration is in `wrangler.vapi.jsonc`.

Required production secrets:

- Core: `WECOM_WEBHOOK_URL`
- Vapi ingress: `VAPI_WEBHOOK_SECRET`

Do not commit either value. For optional local AI testing, place these overrides in an untracked `.dev.vars` file:

```text
AI_AGENT_ENABLED=true
AI_AGENT_URL=http://127.0.0.1:8001
AI_AGENT_TIMEOUT_MS=180000
```

The main dashboard APIs remain under `/api/*`. The `/internal/vapi/*` routes are reachable only through Service Bindings and are not exposed by the frontend proxy.

See [VAPI_DEPLOYMENT.md](./VAPI_DEPLOYMENT.md) for migration, deployment, and Vapi dashboard setup.
