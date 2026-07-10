PRAGMA foreign_keys = ON;

CREATE TABLE visitor_sessions (
  session_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('collecting', 'completed', 'cancelled', 'failed')),
  current_fields_json TEXT NOT NULL DEFAULT '{}',
  model_id TEXT,
  model_device TEXT,
  started_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  completed_at TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (json_valid(current_fields_json))
);

CREATE TABLE visitor_registrations (
  registration_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  visitor_name TEXT,
  plate_number TEXT NOT NULL,
  plate_region_type TEXT NOT NULL CHECK (plate_region_type IN ('mainland', 'cross_border_hk_mo', 'hk_mo_tw', 'military_police_embassy', 'overseas')),
  plate_verification_note TEXT,
  target_company TEXT NOT NULL,
  phone TEXT NOT NULL,
  visit_reason TEXT NOT NULL,
  entry_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE conversation_turns (
  turn_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  turn_index INTEGER NOT NULL,
  user_message TEXT NOT NULL,
  agent_reply TEXT NOT NULL,
  fields_snapshot_json TEXT NOT NULL,
  missing_fields_json TEXT NOT NULL,
  field_confidence_json TEXT NOT NULL,
  rejected_fields_json TEXT NOT NULL,
  next_action TEXT,
  raw_model_output TEXT,
  model_id TEXT,
  latency_ms INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (session_id, turn_index),
  CHECK (json_valid(fields_snapshot_json)),
  CHECK (json_valid(missing_fields_json)),
  CHECK (json_valid(field_confidence_json)),
  CHECK (json_valid(rejected_fields_json))
);

CREATE TABLE guard_notifications (
  notification_id TEXT PRIMARY KEY,
  registration_id TEXT NOT NULL UNIQUE REFERENCES visitor_registrations(registration_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  failure_reason TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_attempt_at TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE session_locks (
  session_id TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  acquired_at TEXT NOT NULL
);

CREATE TABLE telephony_calls (
  call_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_call_id TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  caller_number TEXT,
  caller_number_normalized TEXT,
  callee_number TEXT,
  status TEXT NOT NULL CHECK (status IN ('ringing', 'answered', 'listening', 'processing', 'speaking', 'completed', 'failed', 'cancelled', 'hung_up')),
  started_at TEXT NOT NULL,
  answered_at TEXT,
  agent_first_audio_at TEXT,
  notification_sent_at TEXT,
  ended_at TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  hangup_cause TEXT,
  failure_reason TEXT,
  last_event_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, provider_call_id)
);

CREATE TABLE telephony_events (
  event_id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL REFERENCES telephony_calls(call_id) ON DELETE CASCADE,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('call_started', 'answered', 'speech_started', 'speech_final', 'processing', 'agent_audio_started', 'listening', 'notification_sent', 'completed', 'failed', 'cancelled', 'hung_up')),
  occurred_at TEXT NOT NULL,
  raw_payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (call_id, provider_event_id),
  CHECK (json_valid(raw_payload_json))
);

CREATE TABLE telephony_turns (
  telephony_turn_id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL REFERENCES telephony_calls(call_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  turn_index INTEGER NOT NULL CHECK (turn_index > 0),
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled')),
  recording_uri TEXT,
  transcript TEXT,
  agent_reply TEXT,
  asr_confidence REAL CHECK (asr_confidence IS NULL OR (asr_confidence >= 0 AND asr_confidence <= 1)),
  silence_ms INTEGER,
  audio_input_ms INTEGER,
  asr_ms INTEGER,
  llm_ms INTEGER,
  validation_ms INTEGER,
  notification_ms INTEGER,
  tts_ms INTEGER,
  audio_output_ms INTEGER,
  total_ms INTEGER,
  started_at TEXT NOT NULL,
  speech_final_at TEXT,
  agent_audio_started_at TEXT,
  completed_at TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (call_id, turn_index)
);

CREATE INDEX idx_sessions_last_activity ON visitor_sessions(last_activity_at DESC);
CREATE INDEX idx_registrations_plate ON visitor_registrations(plate_number);
CREATE INDEX idx_registrations_phone ON visitor_registrations(phone);
CREATE INDEX idx_notifications_retry ON guard_notifications(channel, status, next_retry_at, created_at);
CREATE INDEX idx_telephony_calls_caller ON telephony_calls(caller_number_normalized, started_at DESC);
CREATE INDEX idx_telephony_events_call_time ON telephony_events(call_id, occurred_at, created_at);
CREATE INDEX idx_telephony_turns_call_index ON telephony_turns(call_id, turn_index);
