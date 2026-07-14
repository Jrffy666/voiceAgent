PRAGMA foreign_keys = ON;

CREATE INDEX idx_registrations_entry_time
  ON visitor_registrations(entry_time);

CREATE INDEX idx_registrations_name_entry_time
  ON visitor_registrations(visitor_name, entry_time);

CREATE INDEX idx_registrations_company_entry_time
  ON visitor_registrations(target_company, entry_time);

CREATE TABLE guard_agent_query_audit (
  audit_id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  tool TEXT NOT NULL CHECK (tool IN (
    'visit_summary',
    'peak_period',
    'find_visitors',
    'visitor_stats'
  )),
  args_json TEXT NOT NULL,
  result_count INTEGER NOT NULL DEFAULT 0 CHECK (result_count >= 0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  status TEXT NOT NULL CHECK (status IN ('success', 'error')),
  error TEXT,
  created_at TEXT NOT NULL,
  CHECK (json_valid(args_json)),
  CHECK (
    (status = 'success' AND error IS NULL) OR
    (status = 'error' AND error IS NOT NULL)
  )
);

CREATE INDEX idx_guard_agent_query_audit_actor_time
  ON guard_agent_query_audit(actor, created_at DESC);

CREATE INDEX idx_guard_agent_query_audit_created_at
  ON guard_agent_query_audit(created_at DESC);
