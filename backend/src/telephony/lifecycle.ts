import type { TelephonyCallRow, TelephonyCallStatus, TelephonyEventType } from "./types";

const TERMINAL_STATUSES = new Set<TelephonyCallStatus>(["completed", "failed", "cancelled", "hung_up"]);

const ACTIVE_TRANSITIONS: Record<TelephonyCallStatus, ReadonlySet<TelephonyCallStatus>> = {
  ringing: new Set(["ringing", "answered", "failed", "cancelled", "hung_up"]),
  answered: new Set(["answered", "listening", "processing", "speaking", "completed", "failed", "cancelled", "hung_up"]),
  listening: new Set(["listening", "processing", "speaking", "completed", "failed", "cancelled", "hung_up"]),
  processing: new Set(["processing", "listening", "speaking", "completed", "failed", "cancelled", "hung_up"]),
  speaking: new Set(["speaking", "listening", "processing", "completed", "failed", "cancelled", "hung_up"]),
  completed: new Set(["completed"]),
  failed: new Set(["failed"]),
  cancelled: new Set(["cancelled"]),
  hung_up: new Set(["hung_up"]),
};

export class TelephonyDomainError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "TelephonyDomainError";
  }
}

export interface TelephonyCallPatch {
  status?: TelephonyCallStatus;
  answeredAt?: string;
  agentFirstAudioAt?: string;
  notificationSentAt?: string;
  endedAt?: string;
  durationMs?: number;
  hangupCause?: string | null;
  failureReason?: string | null;
}

function elapsedMilliseconds(start: string, end: string): number | undefined {
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) {
    return undefined;
  }
  return Math.max(0, Math.round(endTime - startTime));
}

function nextStatusForEvent(call: TelephonyCallRow, eventType: TelephonyEventType): TelephonyCallStatus | undefined {
  switch (eventType) {
    case "call_started":
      return "ringing";
    case "answered":
      return "answered";
    case "speech_started":
    case "listening":
      return "listening";
    case "speech_final":
    case "processing":
      return "processing";
    case "agent_audio_started":
      return "speaking";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "hung_up":
      return TERMINAL_STATUSES.has(call.status) ? undefined : "hung_up";
    case "notification_sent":
      return undefined;
  }
}

export function deriveTelephonyCallPatch(
  call: TelephonyCallRow,
  input: {
    eventType: TelephonyEventType;
    occurredAt: string;
    hangupCause?: string | null;
    failureReason?: string | null;
  },
): TelephonyCallPatch {
  const nextStatus = nextStatusForEvent(call, input.eventType);
  if (nextStatus && !ACTIVE_TRANSITIONS[call.status].has(nextStatus)) {
    throw new TelephonyDomainError(
      409,
      `Invalid telephony call transition from ${call.status} to ${nextStatus}`,
    );
  }

  const patch: TelephonyCallPatch = {};
  if (nextStatus) {
    patch.status = nextStatus;
  }
  if (input.eventType === "answered" && !call.answered_at) {
    patch.answeredAt = input.occurredAt;
  }
  if (input.eventType === "agent_audio_started" && !call.agent_first_audio_at) {
    patch.agentFirstAudioAt = input.occurredAt;
  }
  if (input.eventType === "notification_sent" && !call.notification_sent_at) {
    patch.notificationSentAt = input.occurredAt;
  }
  if (["completed", "failed", "cancelled", "hung_up"].includes(input.eventType) && !call.ended_at) {
    patch.endedAt = input.occurredAt;
    patch.durationMs = elapsedMilliseconds(call.started_at, input.occurredAt);
  }
  if (input.eventType === "hung_up") {
    patch.hangupCause = input.hangupCause ?? null;
  }
  if (input.eventType === "failed") {
    patch.failureReason = input.failureReason ?? "telephony call failed";
  }
  return patch;
}
