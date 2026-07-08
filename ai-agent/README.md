# AI Agent Layer

This layer runs the local Qwen visitor-registration agent as a persistent HTTP service.

## Directory Layout

```text
ai-agent/
  models/                  local Qwen model weights
  scripts/                 Windows entry scripts
  src/voice_agent/          Python runtime package
    agent/                 prompt construction and model-output parsing
    api/                   FastAPI server
    schemas.py             shared request/response models
  tests/                   smoke and regression scripts
  requirements.txt         Python dependencies
  README.md
```

## Dialogue Strategy

- Qwen decides the visitor intent and natural reply.
- ai-agent returns model candidate fields and model correction target only.
- The TypeScript backend validates extracted fields before accepting them.
- Guard notification is controlled by backend code, not by free-form model text.
- If Qwen says "already notified the guard" but required fields are missing, backend code overrides that outcome.

## Start Server

From the project root:

```powershell
.\ai-agent\scripts\run_qwen_server.bat
```

The service listens on:

```text
http://127.0.0.1:8001
```

The model is loaded once at service startup and remains in GPU memory while the process is running.

Default model:

```text
qwen3.5-2b
```

You can override it before startup with `QWEN_MODEL_ID`.

## Health Check

```powershell
Invoke-RestMethod http://127.0.0.1:8001/health
```

Expected GPU device:

```text
cuda:0
```

## Models

Available local model IDs:

```text
qwen3.5-0.8b
qwen3.5-2b
qwen3.5-4b
```

List models:

```powershell
Invoke-RestMethod http://127.0.0.1:8001/models
```

Switch model:

```powershell
$body = @{ model_id = "qwen3.5-2b" } | ConvertTo-Json
Invoke-RestMethod `
  -Uri http://127.0.0.1:8001/model `
  -Method Post `
  -ContentType "application/json; charset=utf-8" `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

Only one model is kept in GPU memory at a time.

## Chat API

Endpoint:

```text
POST /chat
```

This endpoint is for backend integration and ai-agent regression tests. For full business verification, use the backend `POST /api/chat` endpoint or the frontend Agent page so registration persistence and WeCom notification are included.

Example request:

```json
{
  "user_message": "我是沪A12345，来蓝色鲸鱼科技送货，手机号13800001234",
  "max_new_tokens": 192
}
```

For multi-turn calls through the backend, pass the backend-owned `session_id`, `missing_fields`, and `rejected_fields`. Existing validated fields and chat history are intentionally not sent to ai-agent.

Response fields are limited to the model-service boundary:

```text
session_id
reply
intent
correction_target
fields              model candidate fields; no entry_time
latency_ms
model_device
model_id
raw_model_output
```

Business fields such as `missing_fields`, `is_complete`, `next_action`, `field_confidence`, `rejected_fields`, `guard_message`, and `entry_time` are produced by the TypeScript backend, not by ai-agent.

## Terminal Chat CLI

For model testing through the backend:

```powershell
.\ai-agent\scripts\agent_cli.bat
```

Useful commands inside the CLI:

```text
/models
/model current
/model qwen3.5-2b
/new
/session
/help
/exit
```

Any other input is sent as a chat message to backend `POST /api/chat`.

To bypass the backend and call ai-agent directly:

```powershell
.\ai-agent\scripts\agent_cli.bat --direct-agent
```

### Simple LLM check CLI

Use this when you only want to verify local LLM runs:

```powershell
.\ai-agent\scripts\check_llm_cli.bat
```

Then enter text to chat. Commands:

- `/model <model_id>`: switch between `qwen3.5-0.8b`, `qwen3.5-2b`, `qwen3.5-4b`
- `/exit`: quit

The CLI prints `reply` and `latency_ms` so you can quickly check each model is responding.

## Tests

Pure agent logic test:

```powershell
.\ai-agent\scripts\run_agent_tests.bat
```

HTTP regression scripts need the server running first:

```powershell
$env:PYTHONPATH = "$PWD\ai-agent\src"
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" .\ai-agent\tests\http_regression_test.py
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" .\ai-agent\tests\llm_first_regression_test.py
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" .\ai-agent\tests\gate_request_regression_test.py
```
