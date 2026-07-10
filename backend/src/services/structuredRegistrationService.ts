import { buildGuardMessage, getMissingFields, nowChinaTimeText, REQUIRED_FIELDS, withEntryTime } from "../domain/fields";
import { mergeValidatedFields, modelFieldCandidates } from "../domain/fieldValidator";
import type {
  RegistrationFields,
  StructuredRegistrationRepository,
} from "../db/repositoryContracts";
import type { TelephonyRepository } from "../telephony/repository";
import { TelephonyService } from "../telephony/service";
import type { GuardNotificationRow, VisitorFields, VisitorRegistrationRow, VapiToolCallRow } from "../types";
import { HttpError } from "../utils/httpError";
import { parseJson } from "../utils/json";

const FIELD_ALIASES = {
  visitor_name: ["visitor_name", "visitorName"],
  plate_number: ["plate_number", "plateNumber"],
  target_company: ["target_company", "targetCompany"],
  phone: ["phone", "phoneNumber"],
  visit_reason: ["visit_reason", "visitReason"],
} as const;

export interface StructuredRegistrationInput {
  providerCallId: string;
  toolCallId: string;
  toolName: string;
  parameters: Record<string, unknown>;
  callerNumber?: string | null;
  calleeNumber?: string | null;
  callStartedAt?: string;
}

export interface StructuredRegistrationSuccess {
  ok: true;
  code: "registered" | "already_registered";
  message: string;
  call_id: string;
  session_id: string;
  registration_id: string;
  notification_id: string;
  notification_status: GuardNotificationRow["status"];
}

export interface StructuredRegistrationValidationFailure {
  ok: false;
  code: "validation_failed";
  message: string;
  missing_fields: string[];
  rejected_fields: Record<string, string>;
}

export type StructuredRegistrationResult =
  | StructuredRegistrationSuccess
  | StructuredRegistrationValidationFailure;

export interface NotificationQueueLike {
  enqueue(notificationId: string): Promise<void>;
}

type Repository = StructuredRegistrationRepository & TelephonyRepository;

function requiredText(value: string, name: string, maxLength = 200): string {
  const result = value?.trim();
  if (!result) throw new HttpError(400, `\`${name}\` is required`);
  if (result.length > maxLength) throw new HttpError(400, `\`${name}\` is too long`);
  return result;
}

function candidateFields(parameters: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [fieldName, aliases] of Object.entries(FIELD_ALIASES)) {
    for (const alias of aliases) {
      const value = parameters[alias];
      if (typeof value === "string" && value.trim()) {
        result[fieldName] = value;
        break;
      }
    }
  }
  return result;
}

function canonicalRegistration(fields: VisitorFields): Record<string, string | null> {
  return {
    visitor_name: fields.visitor_name ?? null,
    plate_number: fields.plate_number ?? null,
    plate_region_type: fields.plate_region_type ?? null,
    plate_verification_note: fields.plate_verification_note ?? null,
    target_company: fields.target_company ?? null,
    phone: fields.phone ?? null,
    visit_reason: fields.visit_reason ?? null,
  };
}

async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sameRegistration(existing: VisitorRegistrationRow, fields: VisitorFields): boolean {
  const left = canonicalRegistration(existing);
  const right = canonicalRegistration(fields);
  return JSON.stringify(left) === JSON.stringify(right);
}

function successResult(input: {
  code: StructuredRegistrationSuccess["code"];
  callId: string;
  sessionId: string;
  registration: VisitorRegistrationRow | { registration_id: string };
  notification: GuardNotificationRow | { notification_id: string; status: GuardNotificationRow["status"] };
}): StructuredRegistrationSuccess {
  return {
    ok: true,
    code: input.code,
    message: "访客信息登记成功，门卫通知已进入发送队列。",
    call_id: input.callId,
    session_id: input.sessionId,
    registration_id: input.registration.registration_id,
    notification_id: input.notification.notification_id,
    notification_status: input.notification.status,
  };
}

function responseFromReceipt(receipt: VapiToolCallRow): StructuredRegistrationSuccess {
  const response = parseJson<StructuredRegistrationSuccess | null>(receipt.response_json, null);
  if (
    !response ||
    response.ok !== true ||
    typeof response.registration_id !== "string" ||
    typeof response.notification_id !== "string"
  ) {
    throw new Error(`Invalid stored Vapi tool response: ${receipt.tool_call_id}`);
  }
  return response;
}

function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint|unique/i.test(error.message);
}

export class StructuredRegistrationService {
  private readonly telephony: TelephonyService;

  constructor(
    private readonly repository: Repository,
    private readonly notificationChannel: string,
    private readonly notificationQueue: NotificationQueueLike,
  ) {
    this.telephony = new TelephonyService(repository);
  }

  async register(input: StructuredRegistrationInput): Promise<StructuredRegistrationResult> {
    const providerCallId = requiredText(input.providerCallId, "provider_call_id");
    const toolCallId = requiredText(input.toolCallId, "tool_call_id");
    const toolName = requiredText(input.toolName, "tool_name", 128);
    const validation = mergeValidatedFields({}, modelFieldCandidates(candidateFields(input.parameters)));
    const missingFields = getMissingFields(validation.fields);
    const rejectedFields = Object.fromEntries(
      Object.entries(validation.rejected).filter(([field]) => REQUIRED_FIELDS.includes(field as never)),
    );
    if (missingFields.length > 0 || Object.keys(rejectedFields).length > 0) {
      return {
        ok: false,
        code: "validation_failed",
        message: "访客信息未通过后端校验，请补充或更正后再次提交。",
        missing_fields: missingFields,
        rejected_fields: rejectedFields,
      };
    }

    const requestFingerprint = await fingerprint({
      provider_call_id: providerCallId,
      tool_name: toolName,
      fields: canonicalRegistration(validation.fields),
    });
    const priorReceipt = await this.repository.getVapiToolCall(toolCallId);
    if (priorReceipt) return this.resolveReceipt(priorReceipt, requestFingerprint);

    const started = await this.telephony.startCall({
      provider: "vapi",
      providerCallId,
      callerNumber: input.callerNumber,
      calleeNumber: input.calleeNumber,
      startedAt: input.callStartedAt,
    });

    const outcome = await this.repository.withStructuredRegistrationLock(
      started.call.session_id,
      async (repository) => {
        const receipt = await repository.getVapiToolCall(toolCallId);
        if (receipt) {
          return { result: this.resolveReceipt(receipt, requestFingerprint), enqueue: null };
        }

        const existing = await repository.getRegistrationBySession(started.call.session_id);
        if (existing) {
          if (!sameRegistration(existing, validation.fields)) {
            throw new HttpError(409, "This Vapi call is already bound to a different visitor registration");
          }
          const notification = await repository.getNotificationByRegistration(existing.registration_id);
          if (!notification) throw new Error(`Notification not found for registration: ${existing.registration_id}`);
          const result = successResult({
            code: "already_registered",
            callId: started.call.call_id,
            sessionId: started.call.session_id,
            registration: existing,
            notification,
          });
          try {
            await repository.recordStructuredRegistrationReceipt({
              toolCallId,
              providerCallId,
              callId: started.call.call_id,
              sessionId: started.call.session_id,
              toolName,
              requestFingerprint,
              responseJson: JSON.stringify(result),
              registrationId: existing.registration_id,
            });
          } catch (error) {
            if (!isConstraintError(error)) throw error;
            const raced = await repository.getVapiToolCall(toolCallId);
            if (!raced) throw error;
            return { result: this.resolveReceipt(raced, requestFingerprint), enqueue: null };
          }
          return { result, enqueue: null };
        }

        const fields = withEntryTime(validation.fields, nowChinaTimeText()) as RegistrationFields;
        const registrationId = crypto.randomUUID();
        const notificationId = crypto.randomUUID();
        const result = successResult({
          code: "registered",
          callId: started.call.call_id,
          sessionId: started.call.session_id,
          registration: { registration_id: registrationId },
          notification: { notification_id: notificationId, status: "pending" },
        });
        try {
          await repository.commitStructuredRegistration({
            toolCall: {
              toolCallId,
              providerCallId,
              callId: started.call.call_id,
              sessionId: started.call.session_id,
              toolName,
              requestFingerprint,
              responseJson: JSON.stringify(result),
            },
            registration: { registrationId, fields },
            notification: {
              notificationId,
              channel: this.notificationChannel,
              message: buildGuardMessage(fields),
            },
          });
        } catch (error) {
          if (!isConstraintError(error)) throw error;
          const raced = await repository.getVapiToolCall(toolCallId);
          if (raced) return { result: this.resolveReceipt(raced, requestFingerprint), enqueue: null };
          throw error;
        }
        return { result, enqueue: notificationId };
      },
    );

    if (outcome.enqueue) {
      try {
        await this.notificationQueue.enqueue(outcome.enqueue);
      } catch (error) {
        console.error(JSON.stringify({
          event: "notification_enqueue_failed",
          notification_id: outcome.enqueue,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
    }
    return outcome.result;
  }

  private resolveReceipt(receipt: VapiToolCallRow, requestFingerprint: string): StructuredRegistrationSuccess {
    if (receipt.request_fingerprint !== requestFingerprint) {
      throw new HttpError(409, "Vapi tool call ID was already used with different registration data");
    }
    return responseFromReceipt(receipt);
  }
}
