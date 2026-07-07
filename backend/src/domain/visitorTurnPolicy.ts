import type { VisitorFields } from "../types";
import { isComplete } from "./fields";

export type VisitorCorrectionTarget = "phone" | "plate_number" | "target_company" | "visit_reason";
export type VisitorNextAction = "ask_correction" | "cancel_session" | "send_guard_message" | "ask_missing_info";

const CANCEL_KEYWORDS = ["取消", "不登记", "不用登记", "不进了", "算了", "不用了", "不去了"];
const CORRECTION_KEYWORDS = ["不对", "错了", "改成", "更正", "纠正", "应该是", "不是", "我说的是", "换成"];

function includesAny(text: string, keywords: readonly string[]): boolean {
  return keywords.some((keyword) => text.includes(keyword));
}

export function isCancellationRequest(userMessage: string): boolean {
  return includesAny(userMessage.trim(), CANCEL_KEYWORDS);
}

function looksLikeCorrection(userMessage: string): boolean {
  return includesAny(userMessage.trim(), CORRECTION_KEYWORDS);
}

export function getCorrectionTarget(userMessage: string): VisitorCorrectionTarget | null {
  const text = userMessage.trim();
  if (!looksLikeCorrection(text)) {
    return null;
  }

  if (["电话", "手机号", "手机"].some((keyword) => text.includes(keyword))) {
    return "phone";
  }
  if (["车牌", "牌照"].some((keyword) => text.includes(keyword))) {
    return "plate_number";
  }
  if (["公司", "单位", "来访单位", "目标单位", "地方"].some((keyword) => text.includes(keyword))) {
    return "target_company";
  }
  if (["事由", "原因", "不是来", "不是送货"].some((keyword) => text.includes(keyword))) {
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

export function shouldCompleteRegistration(input: { fields: VisitorFields }): boolean {
  return isComplete(input.fields);
}

export function resolveVisitorNextAction(input: {
  userMessage: string;
  correctionTarget: VisitorCorrectionTarget | null;
  complete: boolean;
}): VisitorNextAction {
  if (isCancellationRequest(input.userMessage)) {
    return "cancel_session";
  }
  if (input.complete) {
    return "send_guard_message";
  }
  if (input.correctionTarget !== null) {
    return "ask_correction";
  }
  return "ask_missing_info";
}
