import { LocalConsoleSender } from "../adapters/notifications/localConsoleSender";
import type { NotificationSender } from "../adapters/notifications/notificationSender";
import { WeComWebhookSender } from "../adapters/notifications/wecomWebhookSender";
import { AiAgentClient } from "../clients/aiAgentClient";
import { D1Repository } from "../db/d1Repository";
import { getRandomGreeting } from "../domain/greetings";
import { ChatService } from "../services/chatService";
import {
  deliverQueuedNotification,
  type NotificationQueueMessage,
} from "../services/notificationQueueService";
import { StructuredRegistrationService } from "../services/structuredRegistrationService";
import { TelephonyDomainError } from "../telephony/lifecycle";
import { TelephonyService } from "../telephony/service";
import type { TelephonyCallStatus, TelephonyEventType } from "../telephony/types";
import type { ApiChatRequestBody, VisitorSessionRow } from "../types";
import { HttpError } from "../utils/httpError";
import { parseJson } from "../utils/json";
import type { CoreVapiEventRequest, CoreVapiRegistrationRequest } from "../vapi/contracts";

type WorkerEnv = Env & {
  AI_AGENT_ENABLED?: string;
  AI_AGENT_URL?: string;
  AI_AGENT_TIMEOUT_MS?: string;
  AI_AGENT_ACCESS_CLIENT_ID?: string;
  AI_AGENT_ACCESS_CLIENT_SECRET?: string;
  WECOM_WEBHOOK_URL?: string;
};

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function positiveInteger(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new HttpError(400, `Value must be an integer from 1 to ${maximum}`);
  }
  return parsed;
}

async function requestJson<T>(request: Request): Promise<T> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > 16 * 1024) throw new HttpError(413, "Request body is too large");
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
}

function notificationSender(env: WorkerEnv): NotificationSender {
  return env.NOTIFICATION_CHANNEL === "wecom_webhook"
    ? new WeComWebhookSender(env.WECOM_WEBHOOK_URL ?? "")
    : new LocalConsoleSender();
}

function aiClient(env: WorkerEnv): AiAgentClient {
  if (!isAiEnabled(env) || !env.AI_AGENT_URL) {
    throw new HttpError(503, "The optional local AI Agent is disabled in this deployment");
  }
  const headers: Record<string, string> = {};
  if (env.AI_AGENT_ACCESS_CLIENT_ID && env.AI_AGENT_ACCESS_CLIENT_SECRET) {
    headers["CF-Access-Client-Id"] = env.AI_AGENT_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] = env.AI_AGENT_ACCESS_CLIENT_SECRET;
  }
  return new AiAgentClient(env.AI_AGENT_URL, Number(env.AI_AGENT_TIMEOUT_MS ?? "180000"), headers);
}

function isAiEnabled(env: WorkerEnv): boolean {
  if (env.AI_AGENT_ENABLED !== undefined) return env.AI_AGENT_ENABLED.toLowerCase() === "true";
  return Boolean(env.AI_AGENT_URL);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, name: string, maxLength = 200): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `\`${name}\` is required`);
  const result = value.trim();
  if (result.length > maxLength) throw new HttpError(400, `\`${name}\` is too long`);
  return result;
}

function optionalText(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function vapiEventType(messageType: string, status?: string): TelephonyEventType | null {
  if (messageType === "end-of-call-report") return "hung_up";
  if (messageType !== "status-update") return null;
  if (["scheduled", "queued", "ringing"].includes(status ?? "")) return "call_started";
  if (status === "in-progress") return "answered";
  if (status === "ended") return "hung_up";
  return null;
}

function serializedSession(repository: D1Repository, session: VisitorSessionRow) {
  return { ...session, current_fields: repository.getSessionFields(session) };
}

async function handleFetch(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (request.method === "GET" && pathname === "/live") return json({ status: "ok" });

  const repository = new D1Repository(env.DB);
  if (request.method === "GET" && (pathname === "/health" || pathname === "/ready")) {
    await env.DB.prepare("SELECT 1 AS ok").first();
    const ai =
      pathname !== "/ready"
        ? { ok: true, status: "not_probed" }
        : isAiEnabled(env)
          ? await aiClient(env).health()
          : { ok: true, status: "disabled" };
    const ready = ai.ok;
    return json(
      {
        status: ready ? "ok" : "not_ready",
        dependencies: {
          database: { type: "d1", ok: true },
          ai_agent: ai,
        },
        config: {
          persistence_mode: "d1",
          notification_channel: env.NOTIFICATION_CHANNEL,
          local_ai_enabled: isAiEnabled(env),
        },
      },
      ready ? 200 : 503,
    );
  }

  if (request.method === "POST" && pathname === "/internal/vapi/register") {
    const body = await requestJson<unknown>(request);
    if (!isRecord(body)) throw new HttpError(400, "Request body must be a JSON object");
    if (!isRecord(body.parameters)) throw new HttpError(400, "`parameters` must be a JSON object");
    const payload: CoreVapiRegistrationRequest = {
      provider_call_id: requiredText(body.provider_call_id, "provider_call_id"),
      tool_call_id: requiredText(body.tool_call_id, "tool_call_id"),
      tool_name: requiredText(body.tool_name, "tool_name", 128),
      parameters: body.parameters,
      caller_number: optionalText(body.caller_number),
      callee_number: optionalText(body.callee_number),
      call_started_at: optionalText(body.call_started_at) ?? undefined,
    };
    const service = new StructuredRegistrationService(
      repository,
      env.NOTIFICATION_CHANNEL,
      { enqueue: async (notificationId) => { await env.NOTIFICATION_QUEUE.send({ notificationId }); } },
    );
    return json(await service.register({
      providerCallId: payload.provider_call_id,
      toolCallId: payload.tool_call_id,
      toolName: payload.tool_name,
      parameters: payload.parameters,
      callerNumber: payload.caller_number,
      calleeNumber: payload.callee_number,
      callStartedAt: payload.call_started_at,
    }));
  }

  if (request.method === "POST" && pathname === "/internal/vapi/events") {
    const body = await requestJson<unknown>(request);
    if (!isRecord(body)) throw new HttpError(400, "Request body must be a JSON object");
    const messageType = requiredText(body.message_type, "message_type", 64);
    if (messageType !== "status-update" && messageType !== "end-of-call-report") {
      throw new HttpError(400, "Unsupported Vapi message type");
    }
    const payload: CoreVapiEventRequest = {
      provider_event_id: requiredText(body.provider_event_id, "provider_event_id"),
      provider_call_id: requiredText(body.provider_call_id, "provider_call_id"),
      message_type: messageType,
      status: optionalText(body.status) ?? undefined,
      occurred_at: optionalText(body.occurred_at) ?? undefined,
      ended_reason: optionalText(body.ended_reason),
      caller_number: optionalText(body.caller_number),
      callee_number: optionalText(body.callee_number),
      call_started_at: optionalText(body.call_started_at) ?? undefined,
      summary: isRecord(body.summary) ? body.summary : {},
    };
    const telephony = new TelephonyService(repository);
    const started = await telephony.startCall({
      provider: "vapi",
      providerCallId: payload.provider_call_id,
      callerNumber: payload.caller_number,
      calleeNumber: payload.callee_number,
      startedAt: payload.call_started_at,
    });
    const eventType = vapiEventType(payload.message_type, payload.status);
    if (!eventType) {
      return json({ ok: true, call_id: started.call.call_id, event_recorded: false });
    }
    const recorded = await telephony.recordEvent({
      callId: started.call.call_id,
      providerEventId: payload.provider_event_id,
      eventType,
      occurredAt: payload.occurred_at,
      hangupCause: eventType === "hung_up" ? payload.ended_reason : null,
      rawPayload: {
        message_type: payload.message_type,
        status: payload.status ?? null,
        ended_reason: payload.ended_reason ?? null,
        ...payload.summary,
      },
    });
    return json({
      ok: true,
      call_id: recorded.call.call_id,
      event_id: recorded.event.event_id,
      event_recorded: recorded.created,
    });
  }

  if (request.method === "GET" && pathname === "/api/greeting") {
    const mode = url.searchParams.get("mode") ?? "voice";
    if (mode !== "voice" && mode !== "chat") {
      throw new HttpError(400, "`mode` must be either 'voice' or 'chat'");
    }
    return json(getRandomGreeting(mode));
  }

  const sender = notificationSender(env);
  if (request.method === "POST" && pathname === "/api/chat") {
    const agent = aiClient(env);
    const service = new ChatService(
      repository,
      agent,
      sender,
      {
        enqueue: async (notificationId) => {
          await env.NOTIFICATION_QUEUE.send({ notificationId });
        },
      },
    );
    return json(await service.handleChat(await requestJson<ApiChatRequestBody>(request)));
  }

  if (request.method === "GET" && pathname === "/api/models") return json(await aiClient(env).listModels());
  if (request.method === "GET" && pathname === "/api/model") return json(await aiClient(env).getCurrentModel());
  if (request.method === "POST" && pathname === "/api/model") {
    const body = await requestJson<{ model_id?: string }>(request);
    if (!body.model_id?.trim()) throw new HttpError(400, "`model_id` is required");
    return json(await aiClient(env).switchModel(body.model_id.trim()));
  }

  if (request.method === "GET" && pathname === "/api/sessions") {
    return json({
      sessions: (await repository.listSessions()).map((session) => serializedSession(repository, session)),
    });
  }
  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (request.method === "GET" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]);
    const session = await repository.getSession(sessionId);
    if (!session) throw new HttpError(404, `Session not found: ${sessionId}`);
    return json({
      session: serializedSession(repository, session),
      turns: (await repository.listConversationTurns(sessionId)).map((turn) => ({
        ...turn,
        fields_snapshot: parseJson(turn.fields_snapshot_json, {}),
        missing_fields: parseJson(turn.missing_fields_json, []),
        field_confidence: parseJson(turn.field_confidence_json, {}),
        rejected_fields: parseJson(turn.rejected_fields_json, {}),
      })),
      registration: await repository.getRegistrationBySession(sessionId),
      notifications: await repository.listNotificationsBySession(sessionId),
    });
  }
  if (request.method === "GET" && pathname === "/api/registrations") {
    return json({
      registrations: await repository.listRegistrations({
        plateNumber: url.searchParams.get("plate_number") ?? undefined,
        phone: url.searchParams.get("phone") ?? undefined,
        limit: positiveInteger(url.searchParams.get("limit"), 50, 200),
      }),
    });
  }
  if (request.method === "GET" && pathname === "/api/notifications") {
    return json({ notifications: await repository.listNotifications() });
  }

  const telephony = new TelephonyService(repository);
  if (request.method === "POST" && pathname === "/api/telephony/calls") {
    const body = await requestJson<Record<string, unknown>>(request);
    const result = await telephony.startCall({
      provider: String(body.provider ?? ""),
      providerCallId: String(body.provider_call_id ?? ""),
      sessionId: typeof body.session_id === "string" ? body.session_id : undefined,
      callerNumber: typeof body.caller_number === "string" ? body.caller_number : null,
      calleeNumber: typeof body.callee_number === "string" ? body.callee_number : null,
      startedAt: typeof body.started_at === "string" ? body.started_at : undefined,
    });
    return json(result, result.created ? 201 : 200);
  }
  const eventMatch = pathname.match(/^\/api\/telephony\/calls\/([^/]+)\/events$/);
  if (request.method === "POST" && eventMatch) {
    const body = await requestJson<Record<string, unknown>>(request);
    const result = await telephony.recordEvent({
      callId: decodeURIComponent(eventMatch[1]),
      providerEventId: String(body.provider_event_id ?? ""),
      eventType: String(body.event_type ?? "") as never,
      occurredAt: typeof body.occurred_at === "string" ? body.occurred_at : undefined,
      hangupCause: typeof body.hangup_cause === "string" ? body.hangup_cause : null,
      failureReason: typeof body.failure_reason === "string" ? body.failure_reason : null,
      rawPayload:
        typeof body.raw_payload === "object" && body.raw_payload !== null
          ? (body.raw_payload as Record<string, unknown>)
          : {},
    });
    return json(result, result.created ? 201 : 200);
  }
  const turnMatch = pathname.match(/^\/api\/telephony\/calls\/([^/]+)\/turns\/(\d+)$/);
  if (request.method === "PUT" && turnMatch) {
    const body = await requestJson<Record<string, unknown>>(request);
    const optionalNumber = (name: string) => (typeof body[name] === "number" ? (body[name] as number) : null);
    const optionalText = (name: string) => (typeof body[name] === "string" ? (body[name] as string) : null);
    const result = await telephony.recordTurn({
      callId: decodeURIComponent(turnMatch[1]),
      turnIndex: Number(turnMatch[2]),
      status: String(body.status ?? "") as never,
      recordingUri: optionalText("recording_uri"),
      transcript: optionalText("transcript"),
      agentReply: optionalText("agent_reply"),
      asrConfidence: optionalNumber("asr_confidence"),
      silenceMs: optionalNumber("silence_ms"),
      audioInputMs: optionalNumber("audio_input_ms"),
      asrMs: optionalNumber("asr_ms"),
      llmMs: optionalNumber("llm_ms"),
      validationMs: optionalNumber("validation_ms"),
      notificationMs: optionalNumber("notification_ms"),
      ttsMs: optionalNumber("tts_ms"),
      audioOutputMs: optionalNumber("audio_output_ms"),
      totalMs: optionalNumber("total_ms"),
      startedAt: optionalText("started_at") ?? undefined,
      speechFinalAt: optionalText("speech_final_at"),
      agentAudioStartedAt: optionalText("agent_audio_started_at"),
      completedAt: optionalText("completed_at"),
      failureReason: optionalText("failure_reason"),
    });
    return json(result, result.created ? 201 : 200);
  }
  const callMatch = pathname.match(/^\/api\/telephony\/calls\/([^/]+)$/);
  if (request.method === "GET" && callMatch) {
    return json(await telephony.getCall(decodeURIComponent(callMatch[1])));
  }
  if (request.method === "GET" && pathname === "/api/telephony/calls") {
    return json({
      calls: await telephony.listCalls({
        limit: positiveInteger(url.searchParams.get("limit"), 50, 200),
        status: (url.searchParams.get("status") ?? undefined) as TelephonyCallStatus | undefined,
        callerNumber: url.searchParams.get("caller_number") ?? undefined,
      }),
    });
  }
  return json({ error: "Not Found" }, 404);
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await handleFetch(request, env);
    } catch (error) {
      const status = error instanceof HttpError || error instanceof TelephonyDomainError ? error.statusCode : 500;
      console.error(
        JSON.stringify({
          event: "request_failed",
          path: new URL(request.url).pathname,
          status,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return json({ error: error instanceof Error ? error.message : "Internal Server Error" }, status);
    }
  },

  async queue(batch, env): Promise<void> {
    const repository = new D1Repository(env.DB);
    const sender = notificationSender(env);
    await Promise.all(
      batch.messages.map(async (message) => {
        const outcome = await deliverQueuedNotification({
          repository,
          sender,
          notificationId: message.body.notificationId,
          retryDelaySeconds: Number(env.NOTIFICATION_RETRY_DELAY_SECONDS),
        });
        if (outcome === "retry") {
          message.retry({ delaySeconds: Number(env.NOTIFICATION_RETRY_DELAY_SECONDS) });
        }
      }),
    );
  },

  async scheduled(_controller, env): Promise<void> {
    const repository = new D1Repository(env.DB);
    const notificationIds = await repository.listRetryableNotificationIds({
      channel: env.NOTIFICATION_CHANNEL,
      limit: 100,
    });
    if (notificationIds.length > 0) {
      await env.NOTIFICATION_QUEUE.sendBatch(
        notificationIds.map((notificationId) => ({ body: { notificationId } })),
      );
    }
  },
} satisfies ExportedHandler<WorkerEnv, NotificationQueueMessage>;
