PRAGMA foreign_keys = ON;

CREATE TABLE vapi_tool_calls (
  tool_call_id TEXT PRIMARY KEY,
  provider_call_id TEXT NOT NULL,
  call_id TEXT NOT NULL REFERENCES telephony_calls(call_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES visitor_sessions(session_id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  response_json TEXT NOT NULL,
  registration_id TEXT NOT NULL REFERENCES visitor_registrations(registration_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  CHECK (json_valid(response_json))
);

CREATE INDEX idx_vapi_tool_calls_provider_call
  ON vapi_tool_calls(provider_call_id, created_at);

CREATE INDEX idx_vapi_tool_calls_session
  ON vapi_tool_calls(session_id, created_at);
