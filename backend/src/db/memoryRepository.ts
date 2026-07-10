import crypto from "node:crypto";

import type {
  ConversationTurnRow,
  GuardNotificationRow,
  NotificationStatus,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
} from "../types";
import { parseJson } from "../utils/json";
import { deriveTelephonyCallPatch, TelephonyDomainError } from "../telephony/lifecycle";
import type { TelephonyRepository } from "../telephony/repository";
import type {
  RecordTelephonyEventInput,
  RecordTelephonyTurnInput,
  StartTelephonyCallInput,
  TelephonyCallRow,
  TelephonyCallStatus,
  TelephonyEventRow,
  TelephonyTurnRow,
} from "../telephony/types";

function nowChinaTimeText(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return formatter.format(new Date()).replace(",", "");
}

export class MemoryRepository implements TelephonyRepository {
  private readonly sessions = new Map<string, VisitorSessionRow>();
  private readonly turns = new Map<string, ConversationTurnRow[]>();
  private readonly registrations = new Map<string, VisitorRegistrationRow>();
  private readonly notifications = new Map<string, GuardNotificationRow>();
  private readonly telephonyCalls = new Map<string, TelephonyCallRow>();
  private readonly telephonyCallProviders = new Map<string, string>();
  private readonly telephonyEvents = new Map<string, TelephonyEventRow[]>();
  private readonly telephonyTurns = new Map<string, TelephonyTurnRow[]>();
  async createSession(sessionId: string = crypto.randomUUID()): Promise<VisitorSessionRow> {
    const now = nowChinaTimeText();
    const session: VisitorSessionRow = {
      session_id: sessionId,
      status: "collecting",
      current_fields_json: "{}",
      model_id: null,
      model_device: null,
      started_at: now,
      last_activity_at: now,
      completed_at: null,
      failure_reason: null,
      created_at: now,
      updated_at: now,
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  async getSession(sessionId: string): Promise<VisitorSessionRow | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  getSessionFields(session: VisitorSessionRow): VisitorFields {
    return parseJson<VisitorFields>(session.current_fields_json, {});
  }

  async getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null> {
    return this.registrations.get(sessionId) ?? null;
  }

  async updateNotificationStatus(input: {
    notificationId: string;
    status: "sent" | "failed";
    failureReason?: string | null;
    sentAt?: string | null;
  }): Promise<GuardNotificationRow> {
    for (const notification of this.notifications.values()) {
      if (notification.notification_id === input.notificationId) {
        notification.status = input.status;
        notification.failure_reason = input.failureReason ?? null;
        notification.sent_at = input.sentAt ?? null;
        notification.next_retry_at = input.status === "sent" ? null : (notification.next_retry_at ?? nowChinaTimeText());
        return notification;
      }
    }
    throw new Error(`Notification not found: ${input.notificationId}`);
  }

  async listSessions(limit = 50): Promise<VisitorSessionRow[]> {
    return [...this.sessions.values()]
      .sort((left, right) => right.last_activity_at.localeCompare(left.last_activity_at))
      .slice(0, limit);
  }

  async listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]> {
    return this.turns.get(sessionId) ?? [];
  }

  async listRegistrations(
    options: {
      limit?: number;
      plateNumber?: string;
      phone?: string;
    } = {},
  ): Promise<VisitorRegistrationRow[]> {
    const plateNumber = options.plateNumber?.trim().toUpperCase().replace(/\s+/g, "");
    const phone = options.phone?.replace(/\D+/g, "");
    return [...this.registrations.values()]
      .filter((registration) => {
        const plateMatches =
          !plateNumber || registration.plate_number.toUpperCase().replace(/\s+/g, "").includes(plateNumber);
        const phoneMatches = !phone || registration.phone.replace(/\D+/g, "").includes(phone);
        return plateMatches && phoneMatches;
      })
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .slice(0, options.limit ?? 50);
  }

  async listNotifications(limit = 50): Promise<GuardNotificationRow[]> {
    return [...this.notifications.values()]
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .slice(0, limit);
  }

  async listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]> {
    return [...this.notifications.values()].filter((notification) => notification.session_id === sessionId);
  }

  async startTelephonyCall(
    input: Required<Pick<StartTelephonyCallInput, "provider" | "providerCallId" | "sessionId" | "startedAt">> &
      Pick<StartTelephonyCallInput, "callerNumber" | "calleeNumber"> & {
        callerNumberNormalized?: string | null;
      },
  ): Promise<{ call: TelephonyCallRow; created: boolean }> {
    const providerKey = `${input.provider}\u0000${input.providerCallId}`;
    const existingId = this.telephonyCallProviders.get(providerKey);
    if (existingId) {
      const existing = this.telephonyCalls.get(existingId);
      if (!existing) {
        throw new Error(`Telephony call index is inconsistent: ${existingId}`);
      }
      existing.caller_number ??= input.callerNumber ?? null;
      existing.caller_number_normalized ??= input.callerNumberNormalized ?? null;
      existing.callee_number ??= input.calleeNumber ?? null;
      existing.updated_at = nowChinaTimeText();
      return { call: existing, created: false };
    }
    if ([...this.telephonyCalls.values()].some((call) => call.session_id === input.sessionId)) {
      throw new TelephonyDomainError(409, "Visitor session is already bound to another telephony call");
    }
    if (!this.sessions.has(input.sessionId)) {
      await this.createSession(input.sessionId);
    }
    const now = nowChinaTimeText();
    const call: TelephonyCallRow = {
      call_id: crypto.randomUUID(),
      provider: input.provider,
      provider_call_id: input.providerCallId,
      session_id: input.sessionId,
      caller_number: input.callerNumber ?? null,
      caller_number_normalized: input.callerNumberNormalized ?? null,
      callee_number: input.calleeNumber ?? null,
      status: "ringing",
      started_at: input.startedAt,
      answered_at: null,
      agent_first_audio_at: null,
      notification_sent_at: null,
      ended_at: null,
      duration_ms: null,
      hangup_cause: null,
      failure_reason: null,
      last_event_at: input.startedAt,
      created_at: now,
      updated_at: now,
    };
    this.telephonyCalls.set(call.call_id, call);
    this.telephonyCallProviders.set(providerKey, call.call_id);
    return { call, created: true };
  }

  async getTelephonyCall(callId: string): Promise<TelephonyCallRow | null> {
    return this.telephonyCalls.get(callId) ?? null;
  }

  async getTelephonyCallByProvider(provider: string, providerCallId: string): Promise<TelephonyCallRow | null> {
    const callId = this.telephonyCallProviders.get(`${provider}\u0000${providerCallId}`);
    return callId ? (this.telephonyCalls.get(callId) ?? null) : null;
  }

  async listTelephonyCalls(
    options: {
      limit?: number;
      status?: TelephonyCallStatus;
      callerNumberNormalized?: string;
    } = {},
  ): Promise<TelephonyCallRow[]> {
    return [...this.telephonyCalls.values()]
      .filter((call) => !options.status || call.status === options.status)
      .filter(
        (call) => !options.callerNumberNormalized || call.caller_number_normalized === options.callerNumberNormalized,
      )
      .sort((left, right) => right.started_at.localeCompare(left.started_at))
      .slice(0, options.limit ?? 50);
  }

  async recordTelephonyEvent(
    input: Required<
      Pick<RecordTelephonyEventInput, "callId" | "providerEventId" | "eventType" | "occurredAt">
    > &
      Pick<RecordTelephonyEventInput, "hangupCause" | "failureReason"> & {
        rawPayloadJson: string;
      },
  ): Promise<{ call: TelephonyCallRow; event: TelephonyEventRow; created: boolean }> {
    const call = this.telephonyCalls.get(input.callId);
    if (!call) {
      throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
    }
    const events = this.telephonyEvents.get(input.callId) ?? [];
    const existing = events.find((event) => event.provider_event_id === input.providerEventId);
    if (existing) {
      if (existing.event_type !== input.eventType) {
        throw new TelephonyDomainError(409, "Provider event ID was already used for another event type");
      }
      return { call, event: existing, created: false };
    }

    const patch = deriveTelephonyCallPatch(call, input);
    const event: TelephonyEventRow = {
      event_id: crypto.randomUUID(),
      call_id: input.callId,
      provider_event_id: input.providerEventId,
      event_type: input.eventType,
      occurred_at: input.occurredAt,
      raw_payload_json: input.rawPayloadJson,
      created_at: nowChinaTimeText(),
    };
    events.push(event);
    this.telephonyEvents.set(input.callId, events);
    call.status = patch.status ?? call.status;
    call.answered_at ??= patch.answeredAt ?? null;
    call.agent_first_audio_at ??= patch.agentFirstAudioAt ?? null;
    call.notification_sent_at ??= patch.notificationSentAt ?? null;
    call.ended_at ??= patch.endedAt ?? null;
    call.duration_ms ??= patch.durationMs ?? null;
    call.hangup_cause ??= patch.hangupCause ?? null;
    call.failure_reason ??= patch.failureReason ?? null;
    if (call.last_event_at < input.occurredAt) {
      call.last_event_at = input.occurredAt;
    }
    call.updated_at = nowChinaTimeText();
    return { call, event, created: true };
  }

  async listTelephonyEvents(callId: string): Promise<TelephonyEventRow[]> {
    return [...(this.telephonyEvents.get(callId) ?? [])].sort(
      (left, right) => left.occurred_at.localeCompare(right.occurred_at) || left.created_at.localeCompare(right.created_at),
    );
  }

  async recordTelephonyTurn(
    input: Required<Pick<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">> &
      Omit<RecordTelephonyTurnInput, "callId" | "turnIndex" | "status" | "startedAt">,
  ): Promise<{ turn: TelephonyTurnRow; created: boolean }> {
    const call = this.telephonyCalls.get(input.callId);
    if (!call) {
      throw new TelephonyDomainError(404, `Telephony call not found: ${input.callId}`);
    }
    const turns = this.telephonyTurns.get(input.callId) ?? [];
    const existing = turns.find((turn) => turn.turn_index === input.turnIndex);
    if (existing) {
      if (
        existing.status !== input.status ||
        (input.transcript && existing.transcript && input.transcript !== existing.transcript) ||
        (input.agentReply && existing.agent_reply && input.agentReply !== existing.agent_reply)
      ) {
        throw new TelephonyDomainError(409, "Telephony turn index was already recorded with different content");
      }
      return { turn: existing, created: false };
    }
    const now = nowChinaTimeText();
    const turn: TelephonyTurnRow = {
      telephony_turn_id: crypto.randomUUID(),
      call_id: input.callId,
      session_id: call.session_id,
      turn_index: input.turnIndex,
      status: input.status,
      recording_uri: input.recordingUri ?? null,
      transcript: input.transcript ?? null,
      agent_reply: input.agentReply ?? null,
      asr_confidence: input.asrConfidence ?? null,
      silence_ms: input.silenceMs ?? null,
      audio_input_ms: input.audioInputMs ?? null,
      asr_ms: input.asrMs ?? null,
      llm_ms: input.llmMs ?? null,
      validation_ms: input.validationMs ?? null,
      notification_ms: input.notificationMs ?? null,
      tts_ms: input.ttsMs ?? null,
      audio_output_ms: input.audioOutputMs ?? null,
      total_ms: input.totalMs ?? null,
      started_at: input.startedAt,
      speech_final_at: input.speechFinalAt ?? null,
      agent_audio_started_at: input.agentAudioStartedAt ?? null,
      completed_at: input.completedAt ?? null,
      failure_reason: input.failureReason ?? null,
      created_at: now,
      updated_at: now,
    };
    turns.push(turn);
    this.telephonyTurns.set(input.callId, turns);
    return { turn, created: true };
  }

  async listTelephonyTurns(callId: string): Promise<TelephonyTurnRow[]> {
    return [...(this.telephonyTurns.get(callId) ?? [])].sort((left, right) => left.turn_index - right.turn_index);
  }
}
