import type { VisitorFields } from "../types";

const FIELD_LABELS: Record<string, string> = {
  plate_number: "车牌号",
  target_company: "访问单位",
  phone: "手机号",
  visit_reason: "来访事由",
};

const PRIMARY_FIELDS = ["plate_number", "target_company", "visit_reason"];

export function buildTelephonyMissingFieldsReply(missingFields: string[]): string {
  const missing = new Set(missingFields);
  if (missing.size === 1 && missing.has("phone")) {
    return "好的，请再报一下您的手机号。";
  }

  const primaryMissing = PRIMARY_FIELDS.filter((fieldName) => missing.has(fieldName));
  if (primaryMissing.length > 0) {
    return `还需要${formatFieldLabels(primaryMissing)}，请一起告诉我。`;
  }

  return `还需要${formatFieldLabels(missingFields)}，请再说一遍。`;
}

export function buildTelephonyRejectedFieldReply(rejectedFields: Record<string, string>): string | null {
  const fieldName = Object.keys(rejectedFields)[0];
  if (!fieldName) {
    return null;
  }
  return `刚才的${FIELD_LABELS[fieldName] ?? "信息"}没有确认清楚，请重新说一遍。`;
}

export function buildTelephonyCompletionReply(fields: VisitorFields): string {
  const plateNumber = fields.plate_number?.trim() || "您的车辆";
  const targetCompany = fields.target_company?.trim() || "园区单位";
  const visitReason = fields.visit_reason?.trim() || "来访";
  const phoneTail = fields.phone?.replace(/\D+/g, "").slice(-4);
  const phoneSummary = phoneTail ? `，手机号尾号${phoneTail}` : "";

  return `已登记${plateNumber}前往${targetCompany}，事由是${visitReason}${phoneSummary}。正在通知门岗，请稍等。`;
}

function formatFieldLabels(fieldNames: string[]): string {
  const labels = fieldNames.map((fieldName) => FIELD_LABELS[fieldName] ?? fieldName);
  if (labels.length === 0) {
    return "登记信息";
  }
  if (labels.length === 1) {
    return labels[0];
  }
  return `${labels.slice(0, -1).join("、")}和${labels.at(-1)}`;
}
