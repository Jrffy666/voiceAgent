import type {
  AgentChatResponse,
  BackendHealth,
  GuardNotification,
  RegistrationSearch,
  SessionDetail,
  VisitorRegistration,
  VisitorSession,
} from "./types";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
const API_KEY = import.meta.env.VITE_BACKEND_API_KEY ?? "";

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function endpoint(path: string): string {
  return `${API_BASE_URL}${path}`;
}

async function fetchJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (API_KEY) {
    headers.set("X-API-Key", API_KEY);
  }

  const response = await fetch(endpoint(path), {
    ...init,
    headers,
  });

  if (!response.ok) {
    const message = await response.text();
    throw new ApiError(response.status, message || `Request failed: ${response.status}`);
  }

  return (await response.json()) as T;
}

export async function getHealth(): Promise<BackendHealth> {
  return fetchJson<BackendHealth>("/health");
}

export async function sendAgentMessage(input: {
  sessionId?: string | null;
  userMessage: string;
  maxNewTokens?: number;
}): Promise<AgentChatResponse> {
  return fetchJson<AgentChatResponse>("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      session_id: input.sessionId || undefined,
      user_message: input.userMessage,
      max_new_tokens: input.maxNewTokens ?? 128,
    }),
  });
}

export async function getRegistrations(search: RegistrationSearch, limit = 100): Promise<VisitorRegistration[]> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (search.plateNumber.trim()) {
    params.set("plate_number", search.plateNumber.trim());
  }
  if (search.phone.trim()) {
    params.set("phone", search.phone.trim());
  }

  const body = await fetchJson<{ registrations: VisitorRegistration[] }>(`/api/registrations?${params.toString()}`);
  return body.registrations;
}

export async function getSessions(): Promise<VisitorSession[]> {
  const body = await fetchJson<{ sessions: VisitorSession[] }>("/api/sessions");
  return body.sessions;
}

export async function getNotifications(): Promise<GuardNotification[]> {
  const body = await fetchJson<{ notifications: GuardNotification[] }>("/api/notifications");
  return body.notifications;
}

export async function getSessionDetail(sessionId: string): Promise<SessionDetail> {
  return fetchJson<SessionDetail>(`/api/sessions/${encodeURIComponent(sessionId)}`);
}

export { ApiError };
