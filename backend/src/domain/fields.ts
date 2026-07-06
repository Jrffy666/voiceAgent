import type { VisitorFields } from "../types";

export const REQUIRED_FIELDS = ["plate_number", "target_company", "phone", "visit_reason"] as const;

export const FIELD_LABELS: Record<(typeof REQUIRED_FIELDS)[number], string> = {
  plate_number: "车牌号",
  target_company: "来访单位",
  phone: "手机号",
  visit_reason: "来访事由",
};

export function getMissingFields(fields: VisitorFields): string[] {
  return REQUIRED_FIELDS.filter((field) => !fields[field]);
}

export function isComplete(fields: VisitorFields): boolean {
  return getMissingFields(fields).length === 0;
}

export function withEntryTime(fields: VisitorFields, entryTime: string): VisitorFields {
  return {
    ...fields,
    entry_time: entryTime,
  };
}

export function buildGuardMessage(fields: VisitorFields): string {
  const lines = ["访客车辆登记"];
  if (fields.visitor_name) {
    lines.push(`访客姓名：${fields.visitor_name}`);
  }
  lines.push(
    `车牌号：${fields.plate_number}`,
    `车牌类型：${plateRegionTypeText(fields.plate_region_type)}`,
    `来访单位：${fields.target_company}`,
    `手机号：${fields.phone}`,
    `来访事由：${fields.visit_reason}`,
    `入场时间：${fields.entry_time}`,
  );
  if (fields.plate_verification_note) {
    lines.push(`核查提示：${fields.plate_verification_note}`);
  }
  return lines.join("\n");
}

function plateRegionTypeText(type: VisitorFields["plate_region_type"]): string {
  if (type === "cross_border_hk_mo") {
    return "粤港/粤澳两地牌照";
  }
  if (type === "hk_mo_tw") {
    return "港澳台牌照";
  }
  if (type === "military_police_embassy") {
    return "军警/使馆特殊牌照";
  }
  if (type === "overseas") {
    return "海外牌照";
  }
  return "大陆普通牌照";
}

export function nowChinaTimeText(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")} ${value("hour")}:${value("minute")}:${value("second")}`;
}
