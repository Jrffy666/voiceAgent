import type { FastifyInstance } from "fastify";

import type { TelephonyService } from "../telephony/service";
import type { TelephonyCallStatus, TelephonyEventType, TelephonyTurnStatus } from "../telephony/types";

const timestampSchema = { type: "string", format: "date-time" } as const;
const nullableTextSchema = { anyOf: [{ type: "string" }, { type: "null" }] } as const;
const nullableTimestampSchema = { anyOf: [timestampSchema, { type: "null" }] } as const;
const nullableDurationSchema = {
  anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }],
} as const;

const startCallSchema = {
  type: "object",
  additionalProperties: false,
  required: ["provider", "provider_call_id"],
  properties: {
    provider: { type: "string", minLength: 1, maxLength: 64 },
    provider_call_id: { type: "string", minLength: 1, maxLength: 200 },
    session_id: {
      type: "string",
      pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    },
    caller_number: nullableTextSchema,
    callee_number: nullableTextSchema,
    started_at: timestampSchema,
  },
} as const;

const eventSchema = {
  type: "object",
  additionalProperties: false,
  required: ["provider_event_id", "event_type"],
  properties: {
    provider_event_id: { type: "string", minLength: 1, maxLength: 200 },
    event_type: {
      type: "string",
      enum: [
        "call_started",
        "answered",
        "speech_started",
        "speech_final",
        "processing",
        "agent_audio_started",
        "listening",
        "notification_sent",
        "completed",
        "failed",
        "cancelled",
        "hung_up",
      ],
    },
    occurred_at: timestampSchema,
    hangup_cause: nullableTextSchema,
    failure_reason: nullableTextSchema,
    raw_payload: { type: "object", additionalProperties: true },
  },
} as const;

const turnSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["completed", "failed", "cancelled"] },
    recording_uri: nullableTextSchema,
    transcript: nullableTextSchema,
    agent_reply: nullableTextSchema,
    asr_confidence: { anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }] },
    silence_ms: nullableDurationSchema,
    audio_input_ms: nullableDurationSchema,
    asr_ms: nullableDurationSchema,
    llm_ms: nullableDurationSchema,
    validation_ms: nullableDurationSchema,
    notification_ms: nullableDurationSchema,
    tts_ms: nullableDurationSchema,
    audio_output_ms: nullableDurationSchema,
    total_ms: nullableDurationSchema,
    started_at: timestampSchema,
    speech_final_at: nullableTimestampSchema,
    agent_audio_started_at: nullableTimestampSchema,
    completed_at: nullableTimestampSchema,
    failure_reason: nullableTextSchema,
  },
} as const;

interface StartCallBody {
  provider: string;
  provider_call_id: string;
  session_id?: string;
  caller_number?: string | null;
  callee_number?: string | null;
  started_at?: string;
}

interface EventBody {
  provider_event_id: string;
  event_type: TelephonyEventType;
  occurred_at?: string;
  hangup_cause?: string | null;
  failure_reason?: string | null;
  raw_payload?: Record<string, unknown>;
}

interface TurnBody {
  status: TelephonyTurnStatus;
  recording_uri?: string | null;
  transcript?: string | null;
  agent_reply?: string | null;
  asr_confidence?: number | null;
  silence_ms?: number | null;
  audio_input_ms?: number | null;
  asr_ms?: number | null;
  llm_ms?: number | null;
  validation_ms?: number | null;
  notification_ms?: number | null;
  tts_ms?: number | null;
  audio_output_ms?: number | null;
  total_ms?: number | null;
  started_at?: string;
  speech_final_at?: string | null;
  agent_audio_started_at?: string | null;
  completed_at?: string | null;
  failure_reason?: string | null;
}

export async function registerTelephonyRoutes(app: FastifyInstance, service: TelephonyService): Promise<void> {
  app.post<{ Body: StartCallBody }>(
    "/api/telephony/calls",
    { schema: { body: startCallSchema } },
    async (request, reply) => {
      const result = await service.startCall({
        provider: request.body.provider,
        providerCallId: request.body.provider_call_id,
        sessionId: request.body.session_id,
        callerNumber: request.body.caller_number,
        calleeNumber: request.body.callee_number,
        startedAt: request.body.started_at,
      });
      reply.status(result.created ? 201 : 200);
      return result;
    },
  );

  app.post<{ Params: { callId: string }; Body: EventBody }>(
    "/api/telephony/calls/:callId/events",
    { schema: { body: eventSchema } },
    async (request, reply) => {
      const result = await service.recordEvent({
        callId: request.params.callId,
        providerEventId: request.body.provider_event_id,
        eventType: request.body.event_type,
        occurredAt: request.body.occurred_at,
        hangupCause: request.body.hangup_cause,
        failureReason: request.body.failure_reason,
        rawPayload: request.body.raw_payload,
      });
      reply.status(result.created ? 201 : 200);
      return result;
    },
  );

  app.put<{ Params: { callId: string; turnIndex: string }; Body: TurnBody }>(
    "/api/telephony/calls/:callId/turns/:turnIndex",
    { schema: { body: turnSchema } },
    async (request, reply) => {
      const result = await service.recordTurn({
        callId: request.params.callId,
        turnIndex: Number(request.params.turnIndex),
        status: request.body.status,
        recordingUri: request.body.recording_uri,
        transcript: request.body.transcript,
        agentReply: request.body.agent_reply,
        asrConfidence: request.body.asr_confidence,
        silenceMs: request.body.silence_ms,
        audioInputMs: request.body.audio_input_ms,
        asrMs: request.body.asr_ms,
        llmMs: request.body.llm_ms,
        validationMs: request.body.validation_ms,
        notificationMs: request.body.notification_ms,
        ttsMs: request.body.tts_ms,
        audioOutputMs: request.body.audio_output_ms,
        totalMs: request.body.total_ms,
        startedAt: request.body.started_at,
        speechFinalAt: request.body.speech_final_at,
        agentAudioStartedAt: request.body.agent_audio_started_at,
        completedAt: request.body.completed_at,
        failureReason: request.body.failure_reason,
      });
      reply.status(result.created ? 201 : 200);
      return result;
    },
  );

  app.get<{ Params: { callId: string } }>("/api/telephony/calls/:callId", async (request) => {
    return service.getCall(request.params.callId);
  });

  app.get<{
    Querystring: { limit?: string; status?: TelephonyCallStatus; caller_number?: string };
  }>("/api/telephony/calls", async (request) => {
    return {
      calls: await service.listCalls({
        limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
        status: request.query.status,
        callerNumber: request.query.caller_number,
      }),
    };
  });
}
