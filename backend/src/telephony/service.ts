import crypto from "node:crypto";

import { TelephonyDomainError } from "./lifecycle";
import type { TelephonyRepository } from "./repository";
import {
  TELEPHONY_CALL_STATUSES,
  TELEPHONY_EVENT_TYPES,
  type RecordTelephonyEventInput,
  type RecordTelephonyTurnInput,
  type StartTelephonyCallInput,
  type TelephonyCallDetails,
  type TelephonyCallStatus,
} from "./types";

function requiredText(value: string, name: string, maxLength = 200): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new TelephonyDomainError(400, `\`${name}\` is required`);
  }
  if (trimmed.length > maxLength) {
    throw new TelephonyDomainError(400, `\`${name}\` must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function optionalText(value: string | null | undefined, name: string, maxLength = 500): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw new TelephonyDomainError(400, `\`${name}\` must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function timestamp(value: string | null | undefined, name: string): string {
  if (!value) {
    return new Date().toISOString();
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new TelephonyDomainError(400, `\`${name}\` must be a valid ISO-8601 timestamp`);
  }
  return new Date(time).toISOString();
}

function optionalTimestamp(value: string | null | undefined, name: string): string | null {
  return value ? timestamp(value, name) : null;
}

function nonNegativeInteger(value: number | null | undefined, name: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new TelephonyDomainError(400, `\`${name}\` must be a non-negative integer`);
  }
  return value;
}

function normalizeProvider(provider: string): string {
  const normalized = requiredText(provider, "provider", 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(normalized)) {
    throw new TelephonyDomainError(400, "`provider` contains unsupported characters");
  }
  return normalized;
}

export function normalizeCallerNumber(value: string | null | undefined): string | null {
  const caller = optionalText(value, "caller_number", 64);
  if (!caller || /^(anonymous|unknown|restricted|private)$/i.test(caller)) {
    return null;
  }
  const compact = caller.replace(/[\s().-]+/g, "");
  if (!/^\+?\d{2,20}$/.test(compact)) {
    return null;
  }
  return compact.startsWith("+") ? `+${compact.slice(1).replace(/^0+/, "")}` : compact;
}

function latencyBetween(start: string | null, end: string | null): number | null {
  if (!start || !end) {
    return null;
  }
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  return Number.isFinite(startTime) && Number.isFinite(endTime) ? Math.max(0, Math.round(endTime - startTime)) : null;
}

export class TelephonyService {
  constructor(private readonly repository: TelephonyRepository) {}

  async startCall(input: StartTelephonyCallInput) {
    const provider = normalizeProvider(input.provider);
    const providerCallId = requiredText(input.providerCallId, "provider_call_id");
    const explicitSessionId = input.sessionId ? requiredText(input.sessionId, "session_id", 64) : null;
    const callerNumber = optionalText(input.callerNumber, "caller_number", 64);
    const calleeNumber = optionalText(input.calleeNumber, "callee_number", 64);
    const result = await this.repository.startTelephonyCall({
      provider,
      providerCallId,
      sessionId: explicitSessionId ?? crypto.randomUUID(),
      callerNumber,
      callerNumberNormalized: normalizeCallerNumber(callerNumber),
      calleeNumber,
      startedAt: timestamp(input.startedAt, "started_at"),
    });

    if (explicitSessionId && result.call.session_id !== explicitSessionId) {
      throw new TelephonyDomainError(409, "Provider call is already bound to another visitor session");
    }
    if (callerNumber && result.call.caller_number && result.call.caller_number !== callerNumber) {
      throw new TelephonyDomainError(409, "Provider call is already bound to another caller number");
    }
    if (calleeNumber && result.call.callee_number && result.call.callee_number !== calleeNumber) {
      throw new TelephonyDomainError(409, "Provider call is already bound to another callee number");
    }
    return result;
  }

  async recordEvent(input: RecordTelephonyEventInput) {
    const callId = requiredText(input.callId, "call_id", 64);
    const providerEventId = requiredText(input.providerEventId, "provider_event_id");
    if (!TELEPHONY_EVENT_TYPES.includes(input.eventType)) {
      throw new TelephonyDomainError(400, "Unsupported telephony event type");
    }
    return this.repository.recordTelephonyEvent({
      callId,
      providerEventId,
      eventType: input.eventType,
      occurredAt: timestamp(input.occurredAt, "occurred_at"),
      hangupCause: optionalText(input.hangupCause, "hangup_cause"),
      failureReason: optionalText(input.failureReason, "failure_reason", 1000),
      rawPayloadJson: JSON.stringify(input.rawPayload ?? {}),
    });
  }

  async recordTurn(input: RecordTelephonyTurnInput) {
    if (!Number.isInteger(input.turnIndex) || input.turnIndex < 1) {
      throw new TelephonyDomainError(400, "`turn_index` must be a positive integer");
    }
    if (!(["completed", "failed", "cancelled"] as const).includes(input.status)) {
      throw new TelephonyDomainError(400, "Unsupported telephony turn status");
    }
    const asrConfidence = input.asrConfidence ?? null;
    if (asrConfidence !== null && (!Number.isFinite(asrConfidence) || asrConfidence < 0 || asrConfidence > 1)) {
      throw new TelephonyDomainError(400, "`asr_confidence` must be from 0 to 1");
    }
    return this.repository.recordTelephonyTurn({
      callId: requiredText(input.callId, "call_id", 64),
      turnIndex: input.turnIndex,
      status: input.status,
      recordingUri: optionalText(input.recordingUri, "recording_uri", 2000),
      transcript: optionalText(input.transcript, "transcript", 10000),
      agentReply: optionalText(input.agentReply, "agent_reply", 10000),
      asrConfidence,
      silenceMs: nonNegativeInteger(input.silenceMs, "silence_ms"),
      audioInputMs: nonNegativeInteger(input.audioInputMs, "audio_input_ms"),
      asrMs: nonNegativeInteger(input.asrMs, "asr_ms"),
      llmMs: nonNegativeInteger(input.llmMs, "llm_ms"),
      validationMs: nonNegativeInteger(input.validationMs, "validation_ms"),
      notificationMs: nonNegativeInteger(input.notificationMs, "notification_ms"),
      ttsMs: nonNegativeInteger(input.ttsMs, "tts_ms"),
      audioOutputMs: nonNegativeInteger(input.audioOutputMs, "audio_output_ms"),
      totalMs: nonNegativeInteger(input.totalMs, "total_ms"),
      startedAt: timestamp(input.startedAt, "started_at"),
      speechFinalAt: optionalTimestamp(input.speechFinalAt, "speech_final_at"),
      agentAudioStartedAt: optionalTimestamp(input.agentAudioStartedAt, "agent_audio_started_at"),
      completedAt: optionalTimestamp(input.completedAt, "completed_at"),
      failureReason: optionalText(input.failureReason, "failure_reason", 1000),
    });
  }

  async getCall(callId: string): Promise<TelephonyCallDetails> {
    const call = await this.repository.getTelephonyCall(requiredText(callId, "call_id", 64));
    if (!call) {
      throw new TelephonyDomainError(404, `Telephony call not found: ${callId}`);
    }
    const [events, turns] = await Promise.all([
      this.repository.listTelephonyEvents(call.call_id),
      this.repository.listTelephonyTurns(call.call_id),
    ]);
    return {
      call,
      events,
      turns,
      agent_to_notification_ms: latencyBetween(call.agent_first_audio_at, call.notification_sent_at),
    };
  }

  async listCalls(options: { limit?: number; status?: string; callerNumber?: string } = {}) {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new TelephonyDomainError(400, "`limit` must be an integer from 1 to 200");
    }
    const status = options.status as TelephonyCallStatus | undefined;
    if (status && !TELEPHONY_CALL_STATUSES.includes(status)) {
      throw new TelephonyDomainError(400, "Unsupported telephony call status");
    }
    return this.repository.listTelephonyCalls({
      limit,
      status,
      callerNumberNormalized: normalizeCallerNumber(options.callerNumber) ?? undefined,
    });
  }
}
