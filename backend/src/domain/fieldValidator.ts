import type { PlateRegionType, VisitorFields } from "../types";
import { REQUIRED_FIELDS } from "./fields";

export const REASON_KEYWORDS = ["送货", "面试", "拜访", "开会", "维修", "取货", "送文件", "接人", "施工", "办事"] as const;
export const COMPANY_SUFFIXES = ["公司", "科技", "园区", "中心", "工厂", "厂", "有限", "有限公司", "集团", "大厦", "实验室"] as const;

const SPOKEN_DIGITS: Record<string, string> = {
  零: "0",
  "〇": "0",
  洞: "0",
  一: "1",
  幺: "1",
  二: "2",
  两: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
};

const COMPANY_STOPWORDS = new Set([
  "我是",
  "我是来",
  "我来",
  "来",
  "去",
  "送货",
  "面试",
  "拜访",
  "开会",
  "维修",
  "取货",
  "手机号",
  "车牌",
  "车牌号",
  "车牌号码",
]);

const VISITOR_NAME_STOPWORDS = new Set(["你好", "您好", "放行", "师傅", "司机", "访客"]);
const MAINLAND_PLATE_PREFIXES = new Set([
  "京",
  "津",
  "沪",
  "渝",
  "冀",
  "豫",
  "云",
  "辽",
  "黑",
  "湘",
  "皖",
  "鲁",
  "新",
  "苏",
  "浙",
  "赣",
  "鄂",
  "桂",
  "甘",
  "晋",
  "蒙",
  "陕",
  "吉",
  "闽",
  "贵",
  "粤",
  "青",
  "藏",
  "川",
  "宁",
  "琼",
]);
const HK_MO_TW_PREFIXES = new Set(["港", "澳", "台"]);
const OVERSEAS_PLATE_NOTE = "海外牌照，需要保安现场面对面核查";
const SPECIAL_PLATE_NOTE = "特殊牌照（军警或使馆），需要保安现场面对面核查";
const HK_MO_TW_PLATE_KEYWORDS = ["香港", "澳门", "澳門", "台湾", "臺灣", "港澳台", "港澳臺"];
const OVERSEAS_PLATE_KEYWORDS = [
  "海外",
  "国外",
  "外国",
  "境外",
  "欧洲",
  "欧盟",
  "北美",
  "美国",
  "加拿大",
  "英国",
  "德国",
  "法国",
  "日本",
  "韩国",
  "澳大利亚",
];

type RequiredField = (typeof REQUIRED_FIELDS)[number];
type CandidateField = RequiredField | "visitor_name";

interface PlateValidation {
  plateNumber: string;
  regionType: PlateRegionType;
  verificationNote: string | null;
}

export interface FieldCandidate {
  fieldName: CandidateField;
  value: string;
  confidence: number;
  source: string;
  plateRegionHint?: PlateRegionType;
}

export interface ValidationResult {
  fields: VisitorFields;
  confidence: Record<string, number>;
  rejected: Record<string, string>;
}

function textLength(value: string): number {
  return Array.from(value).length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function cleanText(value: string): string {
  return value.trim().replace(/^[\s，。!！?？、：:]+|[\s，。!！?？、：:]+$/gu, "");
}

function normalizeReason(value: string): string {
  const reason = cleanText(value)
    .replace(/^(?:我是|我|这次|今天|过来|来|去|到)+/u, "")
    .replace(/(?:的|一下)$/u, "");
  return cleanText(reason);
}

export function normalizePlate(value: string): string {
  return cleanText(value).toUpperCase().replace(/[\s·.]+/gu, "");
}

function looksLikeOverseasPlate(plate: string): boolean {
  return (
    /^[A-Z0-9][A-Z0-9-]{2,14}$/u.test(plate) &&
    (/[A-Z]/u.test(plate) || /^\d{3,10}$/u.test(plate)) &&
    /\d/u.test(plate)
  );
}

function validatePlateDetailed(value: string, plateRegionHint?: PlateRegionType): [PlateValidation | null, string | null] {
  const plate = normalizePlate(value);
  const firstChar = Array.from(plate)[0] ?? "";

  if (/^粤Z[A-Z0-9]{4,6}[港澳]$/u.test(plate)) {
    return [
      {
        plateNumber: plate,
        regionType: "cross_border_hk_mo",
        verificationNote: "粤港/粤澳两地牌照，按两地牌照规则登记",
      },
      null,
    ];
  }

  if (HK_MO_TW_PREFIXES.has(firstChar) && /^[港澳台][A-Z0-9]{5,8}$/u.test(plate)) {
    return [
      {
        plateNumber: plate,
        regionType: "hk_mo_tw",
        verificationNote: "港澳台牌照，按港澳台牌照规则登记",
      },
      null,
    ];
  }

  if (/^[军警使领][A-Z0-9]{4,8}$/u.test(plate) || /^(WJ|JING|POLICE|CONSUL|DIP|EMBASSY|EMB)[A-Z0-9]{3,10}$/u.test(plate)) {
    return [
      {
        plateNumber: plate,
        regionType: "military_police_embassy",
        verificationNote: SPECIAL_PLATE_NOTE,
      },
      null,
    ];
  }

  if (/^[\u4e00-\u9fff][A-Z][A-Z0-9]{5,6}$/u.test(plate)) {
    if (!MAINLAND_PLATE_PREFIXES.has(firstChar)) {
      return [null, "车牌号省级简称不合法"];
    }
    return [
      {
        plateNumber: plate,
        regionType: "mainland",
        verificationNote: null,
      },
      null,
    ];
  }

  if (looksLikeOverseasPlate(plate)) {
    if (plateRegionHint === "hk_mo_tw") {
      return [
        {
          plateNumber: plate,
          regionType: "hk_mo_tw",
          verificationNote: "港澳台牌照，按港澳台牌照规则登记",
        },
        null,
      ];
    }
    return [
      {
        plateNumber: plate,
        regionType: "overseas",
        verificationNote: OVERSEAS_PLATE_NOTE,
      },
      null,
    ];
  }

  return [null, "车牌号格式不可信"];
}

export function normalizePhone(value: string): string {
  const digits: string[] = [];
  for (const char of value) {
    if (/\d/u.test(char)) {
      digits.push(char);
    } else if (SPOKEN_DIGITS[char]) {
      digits.push(SPOKEN_DIGITS[char]);
    }
  }
  return digits.join("");
}

export function normalizeCompany(value: string): string {
  const company = cleanText(value)
    .replace(/^(?:我是|我叫|本人|师傅|张师傅|我|是|来|去|到|找|给|拜访|访问)+/u, "")
    .replace(/(?:这边|这里|那边)$/u, "");
  return cleanText(company);
}

export function validatePlate(value: string): [string | null, string | null] {
  const [validation, reason] = validatePlateDetailed(value);
  return [validation?.plateNumber ?? null, reason];
}

export function validatePhone(value: string): [string | null, string | null] {
  const phone = normalizePhone(value);
  if (/^1[3-9]\d{9}$/u.test(phone)) {
    return [phone, null];
  }
  return [null, "手机号格式不可信"];
}

export function validateReason(value: string): [string | null, string | null] {
  const reason = normalizeReason(value);
  for (const keyword of REASON_KEYWORDS) {
    if (reason.includes(keyword)) {
      return [keyword, null];
    }
  }
  if (textLength(reason) >= 2 && textLength(reason) <= 12) {
    return [reason, null];
  }
  return [null, "来访事由不可信"];
}

export function validateCompany(value: string): [string | null, string | null] {
  const company = normalizeCompany(value);
  if (!company) {
    return [null, "来访单位为空"];
  }
  if (COMPANY_STOPWORDS.has(company)) {
    return [null, "来访单位是动作词或停用词"];
  }
  if (["我是", "手机号", "车牌", "号码"].some((stopword) => company.includes(stopword))) {
    return [null, "来访单位包含明显非单位内容"];
  }
  if (
    REASON_KEYWORDS.some(
      (keyword) => company === keyword || (company.endsWith(keyword) && textLength(company) <= textLength(keyword) + 1),
    )
  ) {
    return [null, "来访单位像来访事由"];
  }
  if (textLength(company) < 2 || textLength(company) > 30) {
    return [null, "来访单位长度不可信"];
  }
  return [company, null];
}

export function validateCandidate(candidate: FieldCandidate): [string | null, string | null] {
  if (candidate.fieldName === "plate_number") {
    return validatePlate(candidate.value);
  }
  if (candidate.fieldName === "phone") {
    return validatePhone(candidate.value);
  }
  if (candidate.fieldName === "visit_reason") {
    return validateReason(candidate.value);
  }
  if (candidate.fieldName === "target_company") {
    return validateCompany(candidate.value);
  }
  if (candidate.fieldName === "visitor_name") {
    const name = cleanText(candidate.value);
    if (VISITOR_NAME_STOPWORDS.has(name)) {
      return [null, "访客姓名是问候语或泛称"];
    }
    if (textLength(name) >= 2 && textLength(name) <= 8 && !name.includes("手机") && !name.includes("车牌")) {
      return [name, null];
    }
    return [null, "访客姓名不可信"];
  }
  return [null, "未知字段"];
}

function addCandidate(
  candidates: FieldCandidate[],
  fieldName: CandidateField,
  value: string,
  confidence: number,
  source: string,
  plateRegionHint?: PlateRegionType,
): void {
  const cleaned = cleanText(value);
  if (cleaned) {
    candidates.push({ fieldName, value: cleaned, confidence, source, plateRegionHint });
  }
}

function hasFieldValue(fields: VisitorFields, fieldName: CandidateField): boolean {
  const value = fields[fieldName];
  return typeof value === "string" && value.trim().length > 0;
}

function isRuleCandidate(candidate: FieldCandidate): boolean {
  return candidate.source.startsWith("rule:");
}

function extractKeywordPlateCandidates(
  candidates: FieldCandidate[],
  upperMessage: string,
  keywords: readonly string[],
  source: string,
  confidence: number,
  plateRegionHint: PlateRegionType,
): void {
  const keywordPattern = keywords.map(escapeRegExp).join("|");
  const plateBodyPattern = "([A-Z0-9][A-Z0-9\\s·.-]{2,14})";
  const patterns = [
    new RegExp(`(?:${keywordPattern})(?:车牌|牌照|车牌号)?\\s*(?:是|为|:|：)?\\s*${plateBodyPattern}`, "gu"),
    new RegExp(`(?:车牌|牌照|车牌号)\\s*(?:是|为|:|：)?\\s*${plateBodyPattern}\\s*(?:是|为|属于)?\\s*(?:${keywordPattern})`, "gu"),
  ];

  for (const pattern of patterns) {
    for (const match of upperMessage.matchAll(pattern)) {
      const plate = match[1] ?? "";
      if (looksLikeOverseasPlate(normalizePlate(plate))) {
        addCandidate(candidates, "plate_number", plate, confidence, source, plateRegionHint);
      }
    }
  }
}

export function extractRuleCandidates(userMessage: string): FieldCandidate[] {
  const candidates: FieldCandidate[] = [];
  const upperMessage = userMessage.toUpperCase();

  for (const match of upperMessage.matchAll(/粤Z[A-Z0-9]{4,6}[港澳]/gu)) {
    addCandidate(candidates, "plate_number", match[0], 0.99, "rule:cross_border_plate_pattern");
  }

  for (const match of upperMessage.matchAll(/[港澳台][A-Z0-9]{5,8}/gu)) {
    addCandidate(candidates, "plate_number", match[0], 0.98, "rule:hk_mo_tw_plate_pattern");
  }

  for (const match of upperMessage.matchAll(/(?:[军警使领][A-Z0-9]{4,8}|(?:WJ|JING|POLICE|CONSUL|DIP|EMBASSY|EMB)[A-Z0-9]{3,10})/gu)) {
    addCandidate(candidates, "plate_number", match[0], 0.98, "rule:special_plate_pattern");
  }

  for (const match of upperMessage.matchAll(/[\u4e00-\u9fff][A-Z][A-Z0-9]{5,6}/gu)) {
    addCandidate(candidates, "plate_number", match[0], 0.98, "rule:plate_pattern");
  }

  extractKeywordPlateCandidates(candidates, upperMessage, HK_MO_TW_PLATE_KEYWORDS, "rule:hk_mo_tw_keyword_plate", 0.87, "hk_mo_tw");
  extractKeywordPlateCandidates(candidates, upperMessage, OVERSEAS_PLATE_KEYWORDS, "rule:overseas_keyword_plate", 0.86, "overseas");

  for (const match of upperMessage.matchAll(/(?:车牌|牌照|车牌号)\s*(?:是|为|:|：)?\s*([A-Z0-9][A-Z0-9-]{2,14})/gu)) {
    addCandidate(candidates, "plate_number", match[1], 0.82, "rule:keyword_overseas_plate", "overseas");
  }

  for (const match of userMessage.matchAll(/(?<!\d)1[3-9]\d{9}(?!\d)/gu)) {
    addCandidate(candidates, "phone", match[0], 0.99, "rule:phone_pattern");
  }

  const phoneSegmentPatterns = [
    /(?:手机号|手机号码|电话|联系电话|手机)\s*(?:是|为|:|：)?\s*([0-9零〇洞一幺二两三四五六七八九\s-]{7,24})/gu,
    /([0-9零〇洞一幺二两三四五六七八九\s-]{11,24})/gu,
  ];
  for (const pattern of phoneSegmentPatterns) {
    for (const match of userMessage.matchAll(pattern)) {
      const phone = normalizePhone(match[1] ?? "");
      if (/^1[3-9]\d{9}$/u.test(phone)) {
        addCandidate(candidates, "phone", phone, 0.96, "rule:spoken_phone_pattern");
        break;
      }
    }
  }

  for (const keyword of REASON_KEYWORDS) {
    if (userMessage.includes(keyword)) {
      addCandidate(candidates, "visit_reason", keyword, 0.9, "rule:reason_keyword");
      break;
    }
  }

  const explicitReasonPatterns = [
    /(?:来访事由|事由|原因)\s*(?:是|为|:|：)?\s*([\u4e00-\u9fffA-Za-z0-9（）()·-]{2,20})/u,
    /(?:我是|我|今天|这次)?(?:来|过来|进来)?\s*(送(?:点|些|一下)?[\u4e00-\u9fffA-Za-z0-9（）()·-]{1,10})(?:的|，|,|。|、|$)/u,
  ];
  for (const pattern of explicitReasonPatterns) {
    const match = userMessage.match(pattern);
    if (match?.[1]) {
      addCandidate(candidates, "visit_reason", match[1], 0.86, "rule:reason_phrase");
      break;
    }
  }

  const nameMatch = userMessage.match(/(?:我是|我叫)([\u4e00-\u9fff]{2,4}师傅|[\u4e00-\u9fff]{2,4})/u);
  if (nameMatch?.[1]) {
    addCandidate(candidates, "visitor_name", nameMatch[1], 0.65, "rule:visitor_name");
  }

  const reasonPattern = REASON_KEYWORDS.map(escapeRegExp).join("|");
  const boundaryPattern = `${reasonPattern}|手机号|手机号码|手机|电话|联系电话|车牌|车牌号|牌照|事由|原因|，|,|。|、|$`;
  const destinationPatterns = [
    new RegExp(`(?:去|到|找|拜访|访问|联系|送到|送去|给)\\s*([\\u4e00-\\u9fffA-Za-z0-9（）()·-]{2,30}?)\\s*(?:${boundaryPattern})`, "u"),
    new RegExp(`(?:来|去|到|找)\\s*([\\u4e00-\\u9fffA-Za-z0-9（）()·-]{2,30}?)\\s*(?:${boundaryPattern})`, "u"),
    new RegExp(`给\\s*([\\u4e00-\\u9fffA-Za-z0-9（）()·-]{2,30}?)\\s*(?:${reasonPattern})`, "u"),
  ];
  for (const pattern of destinationPatterns) {
    const match = userMessage.match(pattern);
    if (match?.[1]) {
      addCandidate(candidates, "target_company", match[1], 0.88, "rule:destination_phrase");
      break;
    }
  }

  const companyBeforeReason = userMessage.match(new RegExp(`([\\u4e00-\\u9fffA-Za-z0-9（）()·-]{2,30}?)(?:${reasonPattern})`, "u"));
  if (companyBeforeReason?.[1]) {
    addCandidate(candidates, "target_company", companyBeforeReason[1], 0.55, "rule:company_before_reason");
  }

  return candidates;
}

export function modelFieldCandidates(modelFields: VisitorFields | Record<string, unknown>): FieldCandidate[] {
  const candidates: FieldCandidate[] = [];
  for (const fieldName of [...REQUIRED_FIELDS, "visitor_name"] as const) {
    const value = modelFields[fieldName];
    if (typeof value === "string" && value.trim()) {
      addCandidate(candidates, fieldName, value, 0.7, "model:json_fields");
    }
  }
  return candidates;
}

export function mergeValidatedFields(current: VisitorFields, candidates: FieldCandidate[]): ValidationResult {
  const values: VisitorFields = { ...current };
  const confidence: Record<string, number> = {};
  const rejected: Record<string, string> = {};
  const acceptedFields = new Set<CandidateField>();

  for (const candidate of candidates) {
    if (acceptedFields.has(candidate.fieldName)) {
      continue;
    }
    if (isRuleCandidate(candidate) && candidate.fieldName === "visitor_name") {
      continue;
    }
    if (isRuleCandidate(candidate) && hasFieldValue(values, candidate.fieldName)) {
      continue;
    }

    if (candidate.fieldName === "plate_number") {
      const [plateValidation, reason] = validatePlateDetailed(candidate.value, candidate.plateRegionHint);
      if (plateValidation === null) {
        rejected[candidate.fieldName] = `${candidate.value}: ${reason}`;
        continue;
      }
      values.plate_number = plateValidation.plateNumber;
      values.plate_region_type = plateValidation.regionType;
      values.plate_verification_note = plateValidation.verificationNote;
      confidence[candidate.fieldName] = candidate.confidence;
      delete rejected[candidate.fieldName];
      acceptedFields.add(candidate.fieldName);
      continue;
    }

    const [normalized, reason] = validateCandidate(candidate);
    if (normalized === null) {
      rejected[candidate.fieldName] = `${candidate.value}: ${reason}`;
      continue;
    }

    values[candidate.fieldName] = normalized;
    confidence[candidate.fieldName] = candidate.confidence;
    delete rejected[candidate.fieldName];
    acceptedFields.add(candidate.fieldName);
  }

  return { fields: values, confidence, rejected };
}
