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
    intent TEXT,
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
