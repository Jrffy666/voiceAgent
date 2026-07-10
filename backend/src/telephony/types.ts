export const TELEPHONY_CALL_STATUSES = [
  "ringing",
  "answered",
  "listening",
  "processing",
  "speaking",
  "completed",
  "failed",
  "cancelled",
  "hung_up",
] as const;

export type TelephonyCallStatus = (typeof TELEPHONY_CALL_STATUSES)[number];

export const TELEPHONY_EVENT_TYPES = [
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
] as const;

export type TelephonyEventType = (typeof TELEPHONY_EVENT_TYPES)[number];
export type TelephonyTurnStatus = "completed" | "failed" | "cancelled";

export interface TelephonyCallRow {
  call_id: string;
  provider: string;
  provider_call_id: string;
  session_id: string;
  caller_number: string | null;
  caller_number_normalized: string | null;
  callee_number: string | null;
  status: TelephonyCallStatus;
  started_at: string;
  answered_at: string | null;
  agent_first_audio_at: string | null;
  notification_sent_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  hangup_cause: string | null;
  failure_reason: string | null;
  last_event_at: string;
  created_at: string;
  updated_at: string;
}

export interface TelephonyEventRow {
  event_id: string;
  call_id: string;
  provider_event_id: string;
  event_type: TelephonyEventType;
  occurred_at: string;
  raw_payload_json: string;
  created_at: string;
}

export interface TelephonyTurnRow {
  telephony_turn_id: string;
  call_id: string;
  session_id: string;
  turn_index: number;
  status: TelephonyTurnStatus;
  recording_uri: string | null;
  transcript: string | null;
  agent_reply: string | null;
  asr_confidence: number | null;
  silence_ms: number | null;
  audio_input_ms: number | null;
  asr_ms: number | null;
  llm_ms: number | null;
  validation_ms: number | null;
  notification_ms: number | null;
  tts_ms: number | null;
  audio_output_ms: number | null;
  total_ms: number | null;
  started_at: string;
  speech_final_at: string | null;
  agent_audio_started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface StartTelephonyCallInput {
  provider: string;
  providerCallId: string;
  sessionId?: string;
  callerNumber?: string | null;
  calleeNumber?: string | null;
  startedAt?: string;
}

export interface RecordTelephonyEventInput {
  callId: string;
  providerEventId: string;
  eventType: TelephonyEventType;
  occurredAt?: string;
  hangupCause?: string | null;
  failureReason?: string | null;
  rawPayload?: Record<string, unknown>;
}

export interface RecordTelephonyTurnInput {
  callId: string;
  turnIndex: number;
  status: TelephonyTurnStatus;
  recordingUri?: string | null;
  transcript?: string | null;
  agentReply?: string | null;
  asrConfidence?: number | null;
  silenceMs?: number | null;
  audioInputMs?: number | null;
  asrMs?: number | null;
  llmMs?: number | null;
  validationMs?: number | null;
  notificationMs?: number | null;
  ttsMs?: number | null;
  audioOutputMs?: number | null;
  totalMs?: number | null;
  startedAt?: string;
  speechFinalAt?: string | null;
  agentAudioStartedAt?: string | null;
  completedAt?: string | null;
  failureReason?: string | null;
}

export interface TelephonyCallDetails {
  call: TelephonyCallRow;
  events: TelephonyEventRow[];
  turns: TelephonyTurnRow[];
  agent_to_notification_ms: number | null;
}
