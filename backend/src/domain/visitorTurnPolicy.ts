import type { VisitorFields } from "../types";
import { isComplete } from "./fields";

export type VisitorCorrectionTarget = "phone" | "plate_number" | "target_company" | "visit_reason";
export type VisitorNextAction = "ask_correction" | "cancel_session" | "send_guard_message" | "ask_missing_info";

const CORRECTION_TARGETS = new Set<VisitorCorrectionTarget>(["phone", "plate_number", "target_company", "visit_reason"]);
const NON_COMPLETING_INTENTS = new Set(["cancel", "greeting", "identity_question", "frustration", "other"]);
const COMPLETING_INTENTS = new Set(["provide_info", "confirm", "gate_request"]);

export function normalizeVisitorIntent(intent: string | null | undefined): string {
  return typeof intent === "string" && intent.trim() ? intent.trim() : "provide_info";
}

function isCorrectionTarget(value: string | null | undefined): value is VisitorCorrectionTarget {
  return typeof value === "string" && CORRECTION_TARGETS.has(value as VisitorCorrectionTarget);
}

export function getCorrectionTarget(
  intent: string | null | undefined,
  modelCorrectionTarget: string | null | undefined,
  userMessage: string,
): VisitorCorrectionTarget | null {
  if (normalizeVisitorIntent(intent) !== "correction") {
    return null;
  }
  if (isCorrectionTarget(modelCorrectionTarget)) {
    return modelCorrectionTarget;
  }

  const text = userMessage.trim();
  if (["电话", "手机号", "手机"].some((keyword) => text.includes(keyword))) {
    return "phone";
  }
  if (["车牌", "牌照"].some((keyword) => text.includes(keyword))) {
    return "plate_number";
  }
  if (["公司", "单位", "来访单位", "地方"].some((keyword) => text.includes(keyword))) {
    return "target_company";
  }
  if (["事由", "原因", "不是来", "不送货"].some((keyword) => text.includes(keyword))) {
    return "visit_reason";
  }
  return null;
}

export function clearField(fields: VisitorFields, fieldName: VisitorCorrectionTarget | null): VisitorFields {
  if (fieldName === null) {
    return fields;
  }
  if (fieldName === "plate_number") {
    return {
      ...fields,
      plate_number: null,
      plate_region_type: null,
      plate_verification_note: null,
    };
  }
  return {
    ...fields,
    [fieldName]: null,
  };
}

export function shouldCompleteRegistration(input: {
  intent: string | null | undefined;
  fields: VisitorFields;
  acceptedFieldCount: number;
}): boolean {
  const intent = normalizeVisitorIntent(input.intent);
  return (
    isComplete(input.fields) &&
    !NON_COMPLETING_INTENTS.has(intent) &&
    (COMPLETING_INTENTS.has(intent) || input.acceptedFieldCount > 0)
  );
}

export function resolveVisitorNextAction(intent: string | null | undefined, complete: boolean): VisitorNextAction {
  const normalizedIntent = normalizeVisitorIntent(intent);
  if (normalizedIntent === "cancel") {
    return "cancel_session";
  }
  if (complete) {
    return "send_guard_message";
  }
  if (normalizedIntent === "correction") {
    return "ask_correction";
  }
  return "ask_missing_info";
}
