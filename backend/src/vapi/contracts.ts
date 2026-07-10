export interface CoreVapiRegistrationRequest {
  provider_call_id: string;
  tool_call_id: string;
  tool_name: string;
  parameters: Record<string, unknown>;
  caller_number?: string | null;
  callee_number?: string | null;
  call_started_at?: string;
}

export interface CoreVapiEventRequest {
  provider_event_id: string;
  provider_call_id: string;
  message_type: "status-update" | "end-of-call-report";
  status?: string;
  occurred_at?: string;
  ended_reason?: string | null;
  caller_number?: string | null;
  callee_number?: string | null;
  call_started_at?: string;
  summary?: Record<string, unknown>;
}
