# Voice Agent Development Direction

## Project Target

Build a local-demo-ready voice visitor registration agent for an industrial park entrance.

The required demo flow is:

1. Visitor calls a posted phone number.
2. Voice Agent answers naturally.
3. Agent collects plate number, target company, phone number, visit reason, and entry time.
4. System pushes a complete visitor message to the guard's WeChat or WeCom.
5. End-to-end time target: under 25 seconds from agent greeting to WeChat message sent.

The project should optimize for a credible working demo, clear technical choices, and explainable architecture.

## Recommended Architecture

Use the four current layers:

```text
frontend/
backend/
data/
ai-agent/
```

### frontend

Purpose: demo and debugging console, not the core product.

Build:

- Call/session monitor.
- Visitor record table.
- Conversation transcript viewer.
- Manual test page for text or microphone input.
- Guard-side confirmation/status display.

Recommended stack:

- React or Next.js.
- Simple dashboard UI.
- Connect to backend REST/WebSocket APIs.

### backend

Purpose: orchestration layer and integration hub.

Responsibilities:

- Receive call events or local demo events.
- Manage visitor registration sessions.
- Call the AI/agent layer.
- Store structured visit records.
- Push guard notifications to WeChat/WeCom.
- Expose APIs for frontend and future phone adapters.

Recommended stack:

- TypeScript + Node.js + Fastify.
- REST endpoints for normal operations.
- WebSocket or Server-Sent Events for real-time transcript updates.
- PostgreSQL access through `pg`.
- Background tasks for WeChat push and logging.
- API-key protection for non-development environments.
- CORS allowlist and basic rate limiting.

Core APIs:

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

### data

Purpose: persist visitor sessions, completed registrations, conversation turns, and guard notifications.

Start simple:

- PostgreSQL for the active backend path.
- Store generated timestamps as China standard time (`Asia/Shanghai`) text in `YYYY-MM-DD HH:mm:ss` format.

Main tables:

```text
visitor_sessions
- session_id
- status
- current_fields_json
- started_at
- last_activity_at
- completed_at

visitor_registrations
- registration_id
- session_id
- visitor_name
- plate_number
- target_company
- phone
- visit_reason
- entry_time
- status

conversation_turns
- turn_id
- session_id
- turn_index
- user_message
- agent_reply
- fields_snapshot_json
- missing_fields_json
- rejected_fields_json
- latency_ms

guard_notifications
- notification_id
- registration_id
- session_id
- channel
- message
- status
- sent_at
```

### ai-agent

Purpose: keep local Qwen loaded and handle conversation intelligence.

Responsibilities:

- Run Qwen as a persistent local service.
- Keep model weights loaded on `cuda:0`.
- Return model candidate fields and model intent from natural conversation.
- Decide the next concise question.
- Leave field validation, completion state, and next action to the TypeScript backend.
- Do not persist records, push notifications, open gates, or generate the authoritative `entry_time`.

Recommended split:

```text
ai-agent/
  qwen_server.py
  visitor_agent.py
  schemas.py
backend/
  domain/fieldValidator.ts
  domain/visitorTurnPolicy.ts
```

Important: Qwen is text-only here. Audio still needs ASR and TTS.

## Voice Pipeline

Target production-like flow:

```text
Phone/SIP/Vapi/LiveKit
  -> ASR
  -> backend session
  -> ai-agent dialog manager
  -> TTS
  -> caller hears response
  -> backend pushes WeChat/WeCom message
```

Recommended implementation path:

1. Text-only Agent first.
2. Browser microphone or local audio demo second.
3. Real phone integration last.

This avoids debugging phone, ASR, TTS, LLM, and WeChat all at once.

## Technology Direction

### LLM

Use the local Qwen model already in this repo for the first self-hosted path.

Current model:

```text
ai-agent/models/qwen2.5-1.5b-instruct
```

Run it as a persistent service so weights load once:

```text
backend -> HTTP -> ai-agent/qwen_server.py -> Qwen on GPU
```

For the demo, the agent should return both:

- user-facing reply text
- extracted structured fields

Example internal response:

```json
{
  "reply": "收到，手机号方便留一下吗？",
  "fields": {
    "plate_number": "沪A12345",
    "target_company": "蓝色鲸鱼科技",
    "visit_reason": "送货",
    "phone": null
  },
  "is_complete": false
}
```

### ASR

Shortlist:

- Faster-Whisper: practical local baseline.
- SenseVoice: strong Chinese speech recognition option.
- Cloud ASR: acceptable if phone integration needs faster stability.

Choose based on latency and Chinese plate/number recognition accuracy.

### TTS

Shortlist:

- Edge TTS: fastest to demo, good enough voice quality.
- Qwen3-TTS or other local TTS: better alignment with local AI story, but more integration risk.
- Provider TTS from phone/voice platform: fastest if using Vapi/Retell/Twilio-style services.

### Phone Integration

This is a major risk area and should be isolated behind an adapter.

Possible paths:

- Fastest demo: Vapi/Retell/Twilio-style voice platform with webhook callbacks.
- More self-built: LiveKit Agents or Pipecat with SIP trunk.
- China-oriented exploration: local SIP provider, enterprise voice provider, or a phone-call gateway service.

Do not hard-code the phone provider into business logic. Use:

```text
backend/adapters/phone/
```

### WeChat Push

Preferred first implementation:

- WeCom group robot webhook.

Reason:

- Stable.
- Easy to demo.
- Avoids fragile personal WeChat automation.

Fallbacks:

- Enterprise WeChat API.
- PushPlus/ServerChan-style notification.
- Personal WeChat automation only if explicitly justified and tested.

## Conversation Strategy

The scoring point is not just extraction accuracy, but natural speed.

Bad:

```text
请问您的车牌号是多少？
请问您来访哪家公司？
请问您的来访事由？
请问您的手机号？
```

Good:

```text
您好，请问车牌号多少，今天找哪家公司，什么事儿？
```

Agent rules:

- Ask for multiple fields in the first turn.
- Extract whatever the user already provided.
- Only ask for missing required fields.
- Keep each response under 2 short sentences.
- Confirm all fields once complete.
- Ask the backend to push WeChat immediately after confirmation.

Required visitor fields:

```text
plate_number
target_company
phone
visit_reason
```

System-generated registration field:

```text
entry_time
```

`entry_time` is owned by the backend when it creates the completed registration and final guard notification.

## MVP Milestones

### Milestone 1: Persistent Qwen Text Agent

Deliver:

- `ai-agent/qwen_server.py`
- Qwen loads once and stays resident.
- `POST /chat` returns reply plus structured fields.
- GPU device printed at startup.

Goal:

- Avoid model reload on every request.
- Establish the core Agent behavior.

### Milestone 2: Backend Session Flow

Deliver:

- TypeScript + Fastify backend.
- Session creation.
- Multi-turn visitor field extraction.
- Backend-owned `entry_time` generation after required visitor fields are complete.
- PostgreSQL persistence.
- WeCom webhook push.

Goal:

- Text-only full business flow works before voice.

### Milestone 3: Local Voice Demo

Deliver:

- Microphone or uploaded audio input.
- ASR converts speech to text.
- Agent replies.
- TTS plays response.

Goal:

- Validate the conversation experience and latency locally.

### Milestone 4: Phone Demo

Deliver:

- Real call enters the system.
- Agent talks with caller.
- Complete message reaches guard WeChat/WeCom.
- Demo recording under 1-2 minutes.

Goal:

- Meet the take-home exam's required full-chain demo.

### Milestone 5: README and Defense Prep

Deliver:

- One-page README.
- Architecture diagram.
- Setup steps.
- Environment variables.
- Trade-off explanation.
- Known limitations and next steps.

Goal:

- Make the technical defense easy to explain.

## Evaluation Metrics

Track these during testing:

```text
total_time_to_wechat
agent_first_response_latency
asr_latency
llm_latency
tts_latency
field_completion_turns
extraction_accuracy
failed_calls
manual_guard_interventions
```

Minimum demo target:

- 3-turn normal flow.
- Under 25 seconds.
- Correctly extracts plate/company/phone/reason.
- WeChat/WeCom message is complete and readable.

## Immediate Next Step

Run the full text integration with both services:

```text
ai-agent service + backend POST /api/chat
```

Then build the frontend dashboard against:

```text
GET  /api/sessions
GET  /api/sessions/:sessionId
GET  /api/registrations
GET  /api/notifications
```

This is the right next move because the persistent AI service, PostgreSQL schema, and initial backend orchestration now exist. The remaining product surface is a frontend dashboard plus real WeCom, voice, and gate-control adapters.
