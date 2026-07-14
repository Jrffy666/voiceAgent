import { tool } from "ai";
import { z } from "zod";

export const guardToolPaths = {
  findVisitors: "/internal/guard-query/find-visitors",
  peakPeriod: "/internal/guard-query/peak-period",
  visitSummary: "/internal/guard-query/visit-summary",
  visitorStats: "/internal/guard-query/visitor-stats",
} as const;

export type GuardToolPath = (typeof guardToolPaths)[keyof typeof guardToolPaths];

const dateTimeDescription = "上海时区日期或时间，格式 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss";
const periodSchema = z.enum([
  "today",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "custom",
]);

const timeRangeFields = {
  period: periodSchema.describe("查询周期；只有用户明确给出起止日期时才使用 custom"),
  start_date: z.string().describe(dateTimeDescription).optional(),
  end_date: z.string().describe(`${dateTimeDescription}；结束时间不包含在统计范围内`).optional(),
};

export interface GuardToolContext {
  api: Fetcher;
  actor: string;
}

export class GuardAnalyticsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GuardAnalyticsError";
  }
}

function validateActor(actor: string): string {
  const normalized = actor.trim();
  if (!normalized || normalized.length > 200) {
    throw new GuardAnalyticsError("门卫身份无效", 401);
  }
  return normalized;
}

export async function callGuardAnalytics(
  context: GuardToolContext,
  path: GuardToolPath,
  input: unknown,
): Promise<unknown> {
  const actor = validateActor(context.actor);
  const request = new Request(new URL(path, "https://voice-agent-api.internal"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guard-Actor": actor,
    },
    body: JSON.stringify(input),
  });

  let response: Response;
  try {
    response = await context.api.fetch(request);
  } catch {
    throw new GuardAnalyticsError("统计服务暂时不可用", 502);
  }

  const payload = await response.json<unknown>().catch(() => null);
  if (!response.ok) {
    const backendMessage =
      payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
        ? payload.error
        : "统计查询失败";
    throw new GuardAnalyticsError(backendMessage, response.status);
  }
  return payload;
}

export function createGuardTools(context: GuardToolContext) {
  return {
    get_visit_summary: tool({
      description: "查询一个周期内的来访总次数和去重车辆数。回答本周、本月有多少来访或车辆时使用。",
      inputSchema: z.object(timeRangeFields).strict(),
      execute: (input) => callGuardAnalytics(context, guardToolPaths.visitSummary, input),
    }),
    get_peak_visit_period: tool({
      description: "查询指定周期内访问量最高的小时、日期或星期。回答什么时间段访问最多时使用。",
      inputSchema: z
        .object({
          ...timeRangeFields,
          bucket: z.enum(["hour", "day", "weekday"]).describe("按小时、日期或星期聚合"),
          limit: z.number().int().min(1).max(24).optional(),
        })
        .strict(),
      execute: (input) => callGuardAnalytics(context, guardToolPaths.peakPeriod, input),
    }),
    find_visitors: tool({
      description: "按姓名查找访客候选人。姓名可能同名时先调用它，并用手机号后四位让门卫消歧。",
      inputSchema: z
        .object({
          name: z.string().trim().min(1).max(80),
          limit: z.number().int().min(1).max(20).optional(),
        })
        .strict(),
      execute: (input) => callGuardAnalytics(context, guardToolPaths.findVisitors, input),
    }),
    get_visitor_visit_stats: tool({
      description: "按姓名（可加手机号后四位）统计访客来访次数、去重车辆和最近来访。",
      inputSchema: z
        .object({
          ...timeRangeFields,
          name: z.string().trim().min(1).max(80),
          phone_last4: z.string().regex(/^\d{4}$/).optional(),
          recent_limit: z.number().int().min(1).max(20).optional(),
        })
        .strict(),
      execute: (input) => callGuardAnalytics(context, guardToolPaths.visitorStats, input),
    }),
  };
}
