import Fastify from "fastify";

import { MemoryRepository } from "../db/memoryRepository";
import { registerTelephonyRoutes } from "../routes/telephonyRoutes";
import { TelephonyService } from "../telephony/service";

interface StartResponse {
  call: {
    call_id: string;
    session_id: string;
    caller_number_normalized: string | null;
  };
  created: boolean;
}

async function main(): Promise<void> {
  const repository = new MemoryRepository();
  const service = new TelephonyService(repository);
  const app = Fastify({ logger: false });
  await registerTelephonyRoutes(app, service);

  const startPayload = {
    provider: "asterisk",
    provider_call_id: "p0-demo-0001",
    caller_number: "+86 138-0000-1234",
    callee_number: "9000",
    started_at: "2026-07-10T02:00:00.000Z",
  };
  const started = await app.inject({ method: "POST", url: "/api/telephony/calls", payload: startPayload });
  if (started.statusCode !== 201) {
    throw new Error(`Starting a telephony call failed: ${started.statusCode} ${started.body}`);
  }
  const startResult = started.json<StartResponse>();
  if (!startResult.created || startResult.call.caller_number_normalized !== "+8613800001234") {
    throw new Error(`Caller ID was not normalized and bound: ${started.body}`);
  }
  if (!(await repository.getSession(startResult.call.session_id))) {
    throw new Error("Starting a telephony call did not create its visitor session");
  }

  const replay = await app.inject({ method: "POST", url: "/api/telephony/calls", payload: startPayload });
  const replayResult = replay.json<StartResponse>();
  if (replay.statusCode !== 200 || replayResult.created || replayResult.call.call_id !== startResult.call.call_id) {
    throw new Error(`Starting the same provider call was not idempotent: ${replay.body}`);
  }

  const recordEvent = async (providerEventId: string, eventType: string, occurredAt: string) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/telephony/calls/${startResult.call.call_id}/events`,
      payload: {
        provider_event_id: providerEventId,
        event_type: eventType,
        occurred_at: occurredAt,
        raw_payload: { source: "smoke-test" },
      },
    });
    if (response.statusCode !== 201) {
      throw new Error(`Recording ${eventType} failed: ${response.statusCode} ${response.body}`);
    }
    return response;
  };

  await recordEvent("evt-answered", "answered", "2026-07-10T02:00:01.000Z");
  await recordEvent("evt-first-audio", "agent_audio_started", "2026-07-10T02:00:02.000Z");
  await recordEvent("evt-speech-start", "speech_started", "2026-07-10T02:00:04.000Z");
  await recordEvent("evt-speech-final", "speech_final", "2026-07-10T02:00:06.000Z");
  await recordEvent("evt-reply-audio", "agent_audio_started", "2026-07-10T02:00:08.000Z");
  await recordEvent("evt-notification", "notification_sent", "2026-07-10T02:00:20.000Z");

  const turnPayload = {
    status: "completed",
    recording_uri: "file:///var/spool/asterisk/monitor/p0-demo-0001-turn-1.wav",
    transcript: "沪A12345，去他山科技送货，手机号13800001234",
    agent_reply: "好的，已经通知门岗。",
    asr_confidence: 0.96,
    silence_ms: 600,
    audio_input_ms: 3100,
    asr_ms: 480,
    llm_ms: 720,
    validation_ms: 15,
    notification_ms: 240,
    tts_ms: 390,
    audio_output_ms: 1200,
    total_ms: 6745,
    started_at: "2026-07-10T02:00:03.000Z",
    speech_final_at: "2026-07-10T02:00:06.000Z",
    agent_audio_started_at: "2026-07-10T02:00:08.000Z",
    completed_at: "2026-07-10T02:00:09.745Z",
  };
  const turn = await app.inject({
    method: "PUT",
    url: `/api/telephony/calls/${startResult.call.call_id}/turns/1`,
    payload: turnPayload,
  });
  if (turn.statusCode !== 201 || !turn.json<{ created: boolean }>().created) {
    throw new Error(`Recording a telephony turn failed: ${turn.statusCode} ${turn.body}`);
  }
  const turnReplay = await app.inject({
    method: "PUT",
    url: `/api/telephony/calls/${startResult.call.call_id}/turns/1`,
    payload: turnPayload,
  });
  if (turnReplay.statusCode !== 200 || turnReplay.json<{ created: boolean }>().created) {
    throw new Error(`Recording the same telephony turn was not idempotent: ${turnReplay.body}`);
  }

  await recordEvent("evt-completed", "completed", "2026-07-10T02:00:21.000Z");
  const detailsResponse = await app.inject({
    method: "GET",
    url: `/api/telephony/calls/${startResult.call.call_id}`,
  });
  const details = detailsResponse.json<{
    call: { status: string; duration_ms: number; agent_first_audio_at: string; notification_sent_at: string };
    events: unknown[];
    turns: Array<{ asr_ms: number; llm_ms: number; tts_ms: number; total_ms: number }>;
    agent_to_notification_ms: number;
  }>();
  if (
    detailsResponse.statusCode !== 200 ||
    details.call.status !== "completed" ||
    details.call.duration_ms !== 21_000 ||
    details.agent_to_notification_ms !== 18_000 ||
    details.events.length !== 7 ||
    details.turns.length !== 1 ||
    details.turns[0]?.asr_ms !== 480 ||
    details.turns[0]?.llm_ms !== 720 ||
    details.turns[0]?.tts_ms !== 390 ||
    details.turns[0]?.total_ms !== 6745
  ) {
    throw new Error(`Telephony details or latency metrics are incomplete: ${detailsResponse.body}`);
  }

  const duplicateEvent = await app.inject({
    method: "POST",
    url: `/api/telephony/calls/${startResult.call.call_id}/events`,
    payload: {
      provider_event_id: "evt-completed",
      event_type: "completed",
      occurred_at: "2026-07-10T02:00:21.000Z",
    },
  });
  if (duplicateEvent.statusCode !== 200 || duplicateEvent.json<{ created: boolean }>().created) {
    throw new Error(`Provider event replay was not idempotent: ${duplicateEvent.body}`);
  }

  const conflictingEvent = await app.inject({
    method: "POST",
    url: `/api/telephony/calls/${startResult.call.call_id}/events`,
    payload: {
      provider_event_id: "evt-completed",
      event_type: "failed",
      occurred_at: "2026-07-10T02:00:21.000Z",
    },
  });
  if (conflictingEvent.statusCode !== 409) {
    throw new Error(`Conflicting provider event was not rejected: ${conflictingEvent.statusCode} ${conflictingEvent.body}`);
  }

  const sessionConflict = await app.inject({
    method: "POST",
    url: "/api/telephony/calls",
    payload: {
      provider: "asterisk",
      provider_call_id: "p0-demo-0002",
      session_id: startResult.call.session_id,
    },
  });
  if (sessionConflict.statusCode !== 409) {
    throw new Error(`A visitor session was bound to two calls: ${sessionConflict.statusCode} ${sessionConflict.body}`);
  }

  const callerQuery = await app.inject({
    method: "GET",
    url: "/api/telephony/calls?caller_number=%2B8613800001234&limit=10",
  });
  if (callerQuery.statusCode !== 200 || callerQuery.json<{ calls: unknown[] }>().calls.length !== 1) {
    throw new Error(`Caller ID call lookup failed: ${callerQuery.statusCode} ${callerQuery.body}`);
  }

  await app.close();
  console.log("backend telephony persistence smoke test passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
