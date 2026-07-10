export type HealthState = "ok" | "not_ready" | "offline" | "unknown";

export type SessionStatus = "collecting" | "completed" | "cancelled" | "failed";
export type NotificationStatus = "pending" | "sent" | "failed";

export interface VisitorFields {
  visitor_name?: string | null;
  plate_number?: string | null;
  target_company?: string | null;
  phone?: string | null;
  visit_reason?: string | null;
  entry_time?: string | null;
}

export interface VisitorRegistration {
  registration_id: string;
  session_id: string;
  visitor_name: string | null;
  plate_number: string;
  target_company: string;
  phone: string;
  visit_reason: string;
  entry_time: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface GuardNotification {
  notification_id: string;
  registration_id: string;
  session_id: string;
  channel: string;
  message: string;
  status: NotificationStatus;
  failure_reason: string | null;
  attempt_count?: number;
  last_attempt_at?: string | null;
  next_retry_at?: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface VisitorSession {
  session_id: string;
  status: SessionStatus;
  current_fields_json: string;
  current_fields?: VisitorFields;
  model_id: string | null;
  model_device: string | null;
  started_at: string;
  last_activity_at: string;
  completed_at: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationTurn {
  turn_id: string;
  session_id: string;
  turn_index: number;
  user_message: string;
  agent_reply: string;
  fields_snapshot_json: string;
  missing_fields_json: string;
  field_confidence_json: string;
  rejected_fields_json: string;
  next_action: string | null;
  raw_model_output: string | null;
  model_id: string | null;
  latency_ms: number | null;
  created_at: string;
}

export interface SessionDetail {
  session: VisitorSession;
  turns: ConversationTurn[];
  registration: VisitorRegistration | null;
  notifications: GuardNotification[];
}

export interface AgentChatResponse {
  session_id: string;
  session_status: SessionStatus;
  reply: string;
  fields: VisitorFields;
  missing_fields: string[];
  is_complete: boolean;
  next_action?: string | null;
  guard_message?: string | null;
  registration?: VisitorRegistration | null;
  notification?: GuardNotification | null;
  rejected_fields: Record<string, string>;
  field_confidence: Record<string, number>;
  latency_ms: number;
  model_id?: string | null;
  model_device?: string | null;
  speech?: {
    ok: boolean;
    provider: string;
    model_id: string;
    speaker: string;
    language: string;
    audio_url: string;
    audio_path?: string;
    filename?: string;
    sample_rate: number;
    duration_sec: number;
    latency_ms: number;
    cached: boolean;
    error?: string;
  } | null;
}

export interface AgentModelInfo {
  model_id: string;
  path: string;
  is_loaded: boolean;
}

export interface AgentModelsResponse {
  current_model_id: string | null;
  current_model_device: string | null;
  models: AgentModelInfo[];
}

export interface SwitchModelResponse {
  status: string;
  model_id: string;
  model_device: string;
  model_path: string;
}

export interface GreetingResponse {
  greeting: string;
  mode: "chat" | "voice";
}

export interface BackendHealth {
  status?: "ok" | "not_ready";
  dependencies?: {
    database?: {
      type?: string;
      ok?: boolean;
      timezone?: string;
      schema_ready?: boolean;
      missing?: string[];
      error?: string;
    };
    ai_agent?: {
      ok?: boolean;
      status?: string;
      model_loaded?: boolean;
      model_device?: string | null;
      model_id?: string | null;
      error?: string;
    };
    tts?: {
      ok?: boolean;
      status?: string;
      provider?: string;
      model_loaded?: boolean;
      model_id?: string;
      device?: string;
      dtype?: string;
      allowed_speakers?: string[];
      default_speaker?: string;
      error?: string;
    };
  };
  config?: {
    ai_agent_url?: string;
    tts_enabled?: boolean;
    tts_service_url?: string;
    tts_default_speaker?: string;
    database_timezone?: string;
    notification_channel?: string;
    notification_retry_interval_ms?: number;
  };
}

export interface RegistrationSearch {
  plateNumber: string;
  phone: string;
}


