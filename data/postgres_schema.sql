CREATE OR REPLACE FUNCTION china_now_text()
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS');
$$;

CREATE TABLE IF NOT EXISTS visitor_sessions (
    session_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'collecting'
        CHECK (status IN ('collecting', 'completed', 'cancelled', 'failed')),
    current_fields_json TEXT NOT NULL DEFAULT '{}',
    model_id TEXT,
    model_device TEXT,
    started_at TEXT NOT NULL DEFAULT china_now_text(),
    last_activity_at TEXT NOT NULL DEFAULT china_now_text(),
    completed_at TEXT,
    failure_reason TEXT,
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    updated_at TEXT NOT NULL DEFAULT china_now_text()
);

CREATE TABLE IF NOT EXISTS visitor_registrations (
    registration_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE
        REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
    visitor_name TEXT,
    plate_number TEXT NOT NULL,
    plate_region_type TEXT NOT NULL DEFAULT 'mainland'
        CHECK (plate_region_type IN ('mainland', 'cross_border_hk_mo', 'hk_mo_tw', 'military_police_embassy', 'overseas')),
    plate_verification_note TEXT,
    target_company TEXT NOT NULL,
    phone TEXT NOT NULL,
    visit_reason TEXT NOT NULL,
    entry_time TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed'
        CHECK (status IN ('completed', 'cancelled', 'revoked')),
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    updated_at TEXT NOT NULL DEFAULT china_now_text()
);

ALTER TABLE visitor_registrations
    ADD COLUMN IF NOT EXISTS plate_region_type TEXT NOT NULL DEFAULT 'mainland'
        CHECK (plate_region_type IN ('mainland', 'cross_border_hk_mo', 'hk_mo_tw', 'military_police_embassy', 'overseas'));

ALTER TABLE visitor_registrations
    ADD COLUMN IF NOT EXISTS plate_verification_note TEXT;

CREATE TABLE IF NOT EXISTS conversation_turns (
    turn_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL
        REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
    turn_index INTEGER NOT NULL,
    user_message TEXT NOT NULL,
    agent_reply TEXT NOT NULL,
    fields_snapshot_json TEXT NOT NULL DEFAULT '{}',
    missing_fields_json TEXT NOT NULL DEFAULT '[]',
    field_confidence_json TEXT NOT NULL DEFAULT '{}',
    rejected_fields_json TEXT NOT NULL DEFAULT '{}',
    next_action TEXT,
    raw_model_output TEXT,
    model_id TEXT,
    latency_ms INTEGER,
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    UNIQUE (session_id, turn_index)
);

CREATE TABLE IF NOT EXISTS guard_notifications (
    notification_id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL UNIQUE
        REFERENCES visitor_registrations(registration_id) ON DELETE CASCADE,
    session_id TEXT NOT NULL
        REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
    channel TEXT NOT NULL DEFAULT 'local_console',
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed')),
    failure_reason TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT,
    next_retry_at TEXT,
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    sent_at TEXT
);

ALTER TABLE guard_notifications
    ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE guard_notifications
    ADD COLUMN IF NOT EXISTS last_attempt_at TEXT;

ALTER TABLE guard_notifications
    ADD COLUMN IF NOT EXISTS next_retry_at TEXT;

CREATE TABLE IF NOT EXISTS telephony_calls (
    call_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_call_id TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE
        REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
    caller_number TEXT,
    caller_number_normalized TEXT,
    callee_number TEXT,
    status TEXT NOT NULL DEFAULT 'ringing'
        CHECK (status IN ('ringing', 'answered', 'listening', 'processing', 'speaking', 'completed', 'failed', 'cancelled', 'hung_up')),
    started_at TEXT NOT NULL,
    answered_at TEXT,
    agent_first_audio_at TEXT,
    notification_sent_at TEXT,
    ended_at TEXT,
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    hangup_cause TEXT,
    failure_reason TEXT,
    last_event_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    updated_at TEXT NOT NULL DEFAULT china_now_text(),
    UNIQUE (provider, provider_call_id)
);

CREATE TABLE IF NOT EXISTS telephony_events (
    event_id TEXT PRIMARY KEY,
    call_id TEXT NOT NULL
        REFERENCES telephony_calls(call_id) ON DELETE CASCADE,
    provider_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL
        CHECK (event_type IN (
            'call_started', 'answered', 'speech_started', 'speech_final', 'processing',
            'agent_audio_started', 'listening', 'notification_sent', 'completed',
            'failed', 'cancelled', 'hung_up'
        )),
    occurred_at TEXT NOT NULL,
    raw_payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    UNIQUE (call_id, provider_event_id)
);

CREATE TABLE IF NOT EXISTS telephony_turns (
    telephony_turn_id TEXT PRIMARY KEY,
    call_id TEXT NOT NULL
        REFERENCES telephony_calls(call_id) ON DELETE CASCADE,
    session_id TEXT NOT NULL
        REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
    turn_index INTEGER NOT NULL CHECK (turn_index > 0),
    status TEXT NOT NULL
        CHECK (status IN ('completed', 'failed', 'cancelled')),
    recording_uri TEXT,
    transcript TEXT,
    agent_reply TEXT,
    asr_confidence DOUBLE PRECISION
        CHECK (asr_confidence IS NULL OR (asr_confidence >= 0 AND asr_confidence <= 1)),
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
    created_at TEXT NOT NULL DEFAULT china_now_text(),
    updated_at TEXT NOT NULL DEFAULT china_now_text(),
    UNIQUE (call_id, turn_index),
    CHECK (
        (silence_ms IS NULL OR silence_ms >= 0) AND
        (audio_input_ms IS NULL OR audio_input_ms >= 0) AND
        (asr_ms IS NULL OR asr_ms >= 0) AND
        (llm_ms IS NULL OR llm_ms >= 0) AND
        (validation_ms IS NULL OR validation_ms >= 0) AND
        (notification_ms IS NULL OR notification_ms >= 0) AND
        (tts_ms IS NULL OR tts_ms >= 0) AND
        (audio_output_ms IS NULL OR audio_output_ms >= 0) AND
        (total_ms IS NULL OR total_ms >= 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_visitor_sessions_status
    ON visitor_sessions(status);

CREATE INDEX IF NOT EXISTS idx_visitor_sessions_started_at
    ON visitor_sessions(started_at);

CREATE INDEX IF NOT EXISTS idx_visitor_registrations_plate_number
    ON visitor_registrations(plate_number);

CREATE INDEX IF NOT EXISTS idx_visitor_registrations_plate_region_type
    ON visitor_registrations(plate_region_type);

CREATE INDEX IF NOT EXISTS idx_visitor_registrations_phone
    ON visitor_registrations(phone);

CREATE INDEX IF NOT EXISTS idx_visitor_registrations_entry_time
    ON visitor_registrations(entry_time);

CREATE INDEX IF NOT EXISTS idx_conversation_turns_session_id
    ON conversation_turns(session_id);

CREATE INDEX IF NOT EXISTS idx_guard_notifications_status
    ON guard_notifications(status);

CREATE INDEX IF NOT EXISTS idx_guard_notifications_retry
    ON guard_notifications(channel, status, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_telephony_calls_status
    ON telephony_calls(status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_telephony_calls_caller
    ON telephony_calls(caller_number_normalized, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_telephony_calls_last_event
    ON telephony_calls(last_event_at DESC);

CREATE INDEX IF NOT EXISTS idx_telephony_events_call
    ON telephony_events(call_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_telephony_turns_session
    ON telephony_turns(session_id, turn_index);
