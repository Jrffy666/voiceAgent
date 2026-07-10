import type { CoreVapiEventRequest, CoreVapiRegistrationRequest } from "./contracts";

interface VapiToolCall {
  id: string;
  name: string;
  parameters: Record<string, unknown>;
}

class IngressError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "IngressError";
  }
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nestedRecord(value: unknown, key: string): Record<string, unknown> | null {
  return isRecord(value) && isRecord(value[key]) ? value[key] : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function timingSafeEqual(left: string, right: string): Promise<boolean> {
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(left)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(right)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean;
  };
  return subtle.timingSafeEqual(leftHash, rightHash);
}

async function authenticate(request: Request, env: VapiIngressEnv): Promise<void> {
  if (!env.VAPI_WEBHOOK_SECRET) throw new IngressError(503, "Webhook authentication is not configured");
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const supplied = bearer || request.headers.get("x-vapi-secret")?.trim();
  if (!supplied || !(await timingSafeEqual(supplied, env.VAPI_WEBHOOK_SECRET))) {
    throw new IngressError(401, "Unauthorized");
  }
}

async function readJsonBody(request: Request, maximumBytes = 1024 * 1024): Promise<{
  value: unknown;
  rawText: string;
}> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new IngressError(413, "Webhook body is too large");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new IngressError(400, "Webhook body is required");
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maximumBytes) {
      await reader.cancel();
      throw new IngressError(413, "Webhook body is too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const rawText = new TextDecoder().decode(bytes);
  try {
    return { value: JSON.parse(rawText), rawText };
  } catch {
    throw new IngressError(400, "Webhook body must be valid JSON");
  }
}

function parseParameters(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractToolCalls(message: Record<string, unknown>): VapiToolCall[] {
  const calls = new Map<string, VapiToolCall>();
  const direct = Array.isArray(message.toolCallList) ? message.toolCallList : [];
  for (const value of direct) {
    if (!isRecord(value)) continue;
    const fn = nestedRecord(value, "function");
    const id = optionalString(value.id);
    const name = optionalString(value.name) ?? optionalString(fn?.name);
    const parameters = value.parameters ?? value.arguments ?? fn?.arguments;
    if (id && name) calls.set(id, { id, name, parameters: parseParameters(parameters) });
  }
  const wrapped = Array.isArray(message.toolWithToolCallList) ? message.toolWithToolCallList : [];
  for (const value of wrapped) {
    if (!isRecord(value) || !isRecord(value.toolCall)) continue;
    const fn = nestedRecord(value.toolCall, "function");
    const id = optionalString(value.toolCall.id);
    const name = optionalString(value.name) ?? optionalString(value.toolCall.name) ?? optionalString(fn?.name);
    const parameters = value.toolCall.parameters ?? value.toolCall.arguments ?? fn?.arguments;
    if (id && name) {
      calls.set(id, { id, name, parameters: parseParameters(parameters) });
    }
  }
  return [...calls.values()];
}

function callMetadata(message: Record<string, unknown>): {
  id?: string;
  callerNumber?: string;
  calleeNumber?: string;
  startedAt?: string;
  endedAt?: string;
} {
  const call = isRecord(message.call) ? message.call : {};
  const customer = nestedRecord(call, "customer");
  const phoneNumber = nestedRecord(call, "phoneNumber");
  return {
    id: optionalString(call.id),
    callerNumber: optionalString(customer?.number),
    calleeNumber: optionalString(phoneNumber?.number),
    startedAt: optionalString(call.createdAt) ?? optionalString(call.startedAt),
    endedAt: optionalString(call.endedAt),
  };
}

async function coreJson(env: VapiIngressEnv, pathname: string, body: unknown): Promise<{
  status: number;
  value: unknown;
}> {
  const response = await env.CORE.fetch(
    new Request(`https://voice-agent-core.internal${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  let value: unknown = { error: "Core service returned an invalid response" };
  if (text.length <= 64 * 1024) {
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      // Keep the safe fallback above; never reflect arbitrary upstream text to Vapi.
    }
  }
  return { status: response.status, value };
}

async function handleToolCalls(
  message: Record<string, unknown>,
  env: VapiIngressEnv,
): Promise<Response> {
  const call = callMetadata(message);
  const calls = extractToolCalls(message);
  const results = await Promise.all(calls.map(async (toolCall) => {
    if (toolCall.name !== env.VAPI_REGISTRATION_TOOL_NAME) {
      return {
        name: toolCall.name,
        toolCallId: toolCall.id,
        result: JSON.stringify({ ok: false, code: "unsupported_tool", message: "后端未启用这个工具。" }),
      };
    }
    if (!call.id) {
      return {
        name: toolCall.name,
        toolCallId: toolCall.id,
        result: JSON.stringify({ ok: false, code: "missing_call_id", message: "Vapi 请求缺少 call.id。" }),
      };
    }
    const payload: CoreVapiRegistrationRequest = {
      provider_call_id: call.id,
      tool_call_id: toolCall.id,
      tool_name: toolCall.name,
      parameters: toolCall.parameters,
      caller_number: call.callerNumber,
      callee_number: call.calleeNumber,
      call_started_at: call.startedAt,
    };
    const core = await coreJson(env, "/internal/vapi/register", payload);
    if (core.status >= 500) throw new IngressError(502, "Core registration service is temporarily unavailable");
    const result = core.status >= 400
      ? { ok: false, code: "backend_rejected", message: "后端拒绝了本次登记，请重新核对信息。" }
      : core.value;
    return { name: toolCall.name, toolCallId: toolCall.id, result: JSON.stringify(result) };
  }));
  return json({ results });
}

async function handleLifecycleEvent(
  message: Record<string, unknown>,
  messageType: "status-update" | "end-of-call-report",
  rawText: string,
  env: VapiIngressEnv,
): Promise<Response> {
  const call = callMetadata(message);
  if (!call.id) throw new IngressError(400, "Vapi request is missing call.id");
  const status = optionalString(message.status);
  const endedReason = optionalString(message.endedReason);
  const payload: CoreVapiEventRequest = {
    provider_event_id: `vapi:${messageType}:${await sha256Hex(rawText)}`,
    provider_call_id: call.id,
    message_type: messageType,
    status,
    occurred_at:
      optionalString(message.timestamp) ??
      (typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
        ? new Date(message.timestamp).toISOString()
        : call.endedAt),
    ended_reason: endedReason,
    caller_number: call.callerNumber,
    callee_number: call.calleeNumber,
    call_started_at: call.startedAt,
    summary: {
      duration_seconds: optionalNumber(message.durationSeconds) ?? null,
      cost: optionalNumber(message.cost) ?? null,
    },
  };
  const core = await coreJson(env, "/internal/vapi/events", payload);
  if (core.status >= 400) throw new IngressError(502, "Core lifecycle service is temporarily unavailable");
  return json({ ok: true });
}

async function handleFetch(request: Request, env: VapiIngressEnv): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/live") return json({ status: "ok" });
  if (request.method !== "POST" || url.pathname !== "/webhooks/vapi") {
    return json({ error: "Not Found" }, 404);
  }
  await authenticate(request, env);
  const { value, rawText } = await readJsonBody(request);
  if (!isRecord(value) || !isRecord(value.message)) {
    throw new IngressError(400, "Webhook body must contain a message object");
  }
  const message = value.message;
  const messageType = optionalString(message.type);
  if (messageType === "tool-calls") return handleToolCalls(message, env);
  if (messageType === "status-update" || messageType === "end-of-call-report") {
    return handleLifecycleEvent(message, messageType, rawText, env);
  }
  return json({ ok: true, ignored: true });
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await handleFetch(request, env);
    } catch (error) {
      const status = error instanceof IngressError ? error.statusCode : 500;
      console.error(JSON.stringify({
        event: "vapi_ingress_failed",
        path: new URL(request.url).pathname,
        status,
        error: error instanceof Error ? error.message : String(error),
      }));
      return json({ error: status >= 500 ? "Service unavailable" : error instanceof Error ? error.message : "Bad request" }, status);
    }
  },
} satisfies ExportedHandler<VapiIngressEnv>;
