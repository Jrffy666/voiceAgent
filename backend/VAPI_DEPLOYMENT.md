# Vapi + Cloudflare deployment

This deployment assumes the Vapi assistant, Chinese ASR/TTS, and model have already been tested. Vapi submits only the final structured visitor data to Cloudflare.

## 1. Tool contract

Create or update the Vapi function tool with this contract:

```json
{
  "type": "function",
  "function": {
    "name": "submit_visitor_registration",
    "description": "Submit the visitor registration only after all required fields have been collected and confirmed.",
    "parameters": {
      "type": "object",
      "properties": {
        "visitor_name": {
          "type": "string",
          "description": "Optional visitor name"
        },
        "plate_number": {
          "type": "string",
          "description": "Vehicle plate number"
        },
        "target_company": {
          "type": "string",
          "description": "Company or unit being visited"
        },
        "phone": {
          "type": "string",
          "description": "Mainland China mobile number"
        },
        "visit_reason": {
          "type": "string",
          "description": "Reason for the visit"
        }
      },
      "required": ["plate_number", "target_company", "phone", "visit_reason"]
    }
  }
}
```

In the assistant instructions, require the assistant to:

- collect and confirm all four required fields;
- call the tool exactly once after confirmation;
- treat `ok: true` as successful registration;
- when `code` is `validation_failed`, ask again for the fields listed in `missing_fields` or `rejected_fields`;
- after `ok: true`, say that registration is complete and the guard notification has entered the sending queue; do not claim that the guard has already read or received it.

## 2. Create cloud resources

The D1 database already exists. Create the notification queues if they have not been created:

```powershell
npx.cmd wrangler queues create voice-agent-notifications
npx.cmd wrangler queues create voice-agent-notifications-dlq
```

Apply the additive Vapi receipt migration:

```powershell
npx.cmd wrangler d1 migrations apply voice-agent --remote --config wrangler.jsonc
```

The migration adds `vapi_tool_calls`. It does not modify or remove existing visitor data.

## 3. Configure secrets

Set the Enterprise WeChat group-robot webhook on Core:

```powershell
npx.cmd wrangler secret put WECOM_WEBHOOK_URL --config wrangler.jsonc
```

Generate a separate high-entropy secret for Vapi and set it on ingress:

```powershell
npx.cmd wrangler secret put VAPI_WEBHOOK_SECRET --config wrangler.vapi.jsonc
```

Keep the same Vapi secret available temporarily while creating the Vapi credential. Do not place it in `wrangler*.jsonc` or Git.

## 4. Deploy in dependency order

Deploy private Core first, then public ingress:

```powershell
npm.cmd run deploy:worker
npm.cmd run deploy:vapi-worker
```

For normal production releases, use `.github/workflows/voiceagent-ci-cd.yml` instead of running these commands manually. The workflow also performs the D1 baseline guard, schema verification, frontend deployment, and smoke tests. Complete the one-time setup in [`docs/CI_CD.md`](../docs/CI_CD.md) first.

Core has no public `workers.dev` URL. Ingress receives a URL similar to:

```text
https://voice-agent-vapi-ingress.<account-subdomain>.workers.dev
```

Verify liveness:

```text
GET https://voice-agent-vapi-ingress.<account-subdomain>.workers.dev/live
```

## 5. Connect Vapi

In Vapi:

1. Create a custom Bearer credential whose token exactly matches `VAPI_WEBHOOK_SECRET`.
2. Set the assistant server URL to `https://voice-agent-vapi-ingress.<account-subdomain>.workers.dev/webhooks/vapi` and attach that credential. This is where lifecycle messages are sent.
3. Enable these assistant server messages: `tool-calls`, `status-update`, and `end-of-call-report`.
4. Attach `submit_visitor_registration` to the assistant. Either leave its tool-specific server unset so it inherits the assistant server, or set the same URL and credential on the tool.

The ingress also accepts the legacy `X-Vapi-Secret` header, but a Vapi Bearer credential is preferred.

## 6. End-to-end acceptance check

Place a Vapi test call and complete one registration. Confirm all of the following:

- the assistant reports success only after the function result;
- one row appears in `visitor_registrations`;
- one row appears in `guard_notifications` and progresses from `pending` to `sent`;
- the WeCom group receives one message;
- retrying the same Vapi tool call does not create another registration or notification;
- the dashboard can query the new registration through the existing frontend Service Binding.

Useful read-only checks:

```powershell
npx.cmd wrangler d1 execute voice-agent --remote --command "SELECT tool_call_id, provider_call_id, registration_id, created_at FROM vapi_tool_calls ORDER BY created_at DESC LIMIT 10" --config wrangler.jsonc
npx.cmd wrangler d1 execute voice-agent --remote --command "SELECT registration_id, plate_number, target_company, status, created_at FROM visitor_registrations ORDER BY created_at DESC LIMIT 10" --config wrangler.jsonc
npx.cmd wrangler d1 execute voice-agent --remote --command "SELECT notification_id, status, attempt_count, failure_reason FROM guard_notifications ORDER BY created_at DESC LIMIT 10" --config wrangler.jsonc
```

## Runtime boundary

Cloudflare Workers are appropriate here for webhook authentication, validation, orchestration, D1 writes, Queue processing, dashboard APIs, and outbound WeCom HTTP calls.

The following are not part of this backend and remain owned by Vapi or the telephony provider:

- GPU-backed conversational model inference;
- ASR/TTS engines and model files;
- FFmpeg-style long-running audio processing;
- raw phone media streaming or persistent SIP/TCP processes.

Those responsibilities are now covered by Vapi, so they are no longer deployment blockers for this backend.
