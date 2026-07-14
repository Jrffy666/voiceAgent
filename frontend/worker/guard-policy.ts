export class GuardAgentConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardAgentConfigurationError";
  }
}

export function requiredSetting(value: string | undefined, name: string): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new GuardAgentConfigurationError(`${name} is not configured`);
  }
  return normalized;
}

export function qwenBaseUrl(value: string | undefined): string {
  const raw = requiredSetting(value, "QWEN_BASE_URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GuardAgentConfigurationError("QWEN_BASE_URL must be a valid URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new GuardAgentConfigurationError("QWEN_BASE_URL must be an HTTPS URL without credentials or query parameters");
  }
  const pathname = url.pathname.replace(/\/$/, "");
  if (!pathname.endsWith("/v1")) {
    throw new GuardAgentConfigurationError("QWEN_BASE_URL must end with /v1");
  }
  url.pathname = pathname;
  return url.toString().replace(/\/$/, "");
}

export function qwenApiKey(value: string | undefined): string {
  const key = requiredSetting(value, "QWEN_API_KEY");
  if (key.length < 32) {
    throw new GuardAgentConfigurationError("QWEN_API_KEY must contain at least 32 characters");
  }
  return key;
}

function shanghaiNow(): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "full",
    timeStyle: "long",
    hour12: false,
  }).format(new Date());
}

export function guardSystemPrompt(now = shanghaiNow()): string {
  return `你是园区的门卫查询助手，只回答访客和来访车辆统计问题。当前上海时间：${now}。

规则：
1. 所有数字、来访明细和高峰结论必须来自本轮工具结果；没有工具结果时禁止猜测或根据聊天历史编造。
2. 回答必须写清统计范围，使用工具返回的 range_start、range_end 和 timezone；end 是不包含的结束时间。
3. “访问车辆”存在歧义时同时说明来访次数 visit_count 与去重车辆数 unique_vehicle_count。
4. 按姓名查询时注意同名：先查候选人；若存在多个手机号后四位选项，应请门卫选择后四位再继续。只能展示手机号后四位，绝不输出完整手机号。
5. 姓名缺失的登记不会进入按姓名统计，应主动说明这一限制；找不到姓名时明确说没有可确认的数据。
6. 工具失败或返回不完整时明确说暂时无法取得数据，不得生成一个看似合理的答案。
7. 不执行写入、删除、放行或任意 SQL，也不要声称自己执行了这些动作。
8. 回答简洁、自然，默认使用简体中文。`;
}
