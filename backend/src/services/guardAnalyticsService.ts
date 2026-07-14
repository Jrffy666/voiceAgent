import {
  GUARD_QUERY_TIMEZONE,
  type GuardAnalyticsRepository,
  type GuardPeakBucket,
  type GuardQueryPeriod,
  type GuardQueryRange,
} from "../db/repositoryContracts";
import { HttpError } from "../utils/httpError";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CUSTOM_RANGE_MS = 366 * DAY_MS;
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface GuardRangeInput {
  period: GuardQueryPeriod;
  startDate?: string;
  endDate?: string;
}

function localSurrogate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date;
}

function formatLocalSurrogate(value: Date): string {
  const part = (method: "getUTCMonth" | "getUTCDate" | "getUTCHours" | "getUTCMinutes" | "getUTCSeconds") =>
    String(value[method]() + (method === "getUTCMonth" ? 1 : 0)).padStart(2, "0");
  return `${value.getUTCFullYear()}-${part("getUTCMonth")}-${part("getUTCDate")} ` +
    `${part("getUTCHours")}:${part("getUTCMinutes")}:${part("getUTCSeconds")}`;
}

function parseCustomBoundary(value: string | undefined, field: "start_date" | "end_date"): Date {
  if (!value) throw new HttpError(400, `\`${field}\` is required when period is custom`);
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (!match) {
    throw new HttpError(400, `\`${field}\` must use YYYY-MM-DD or YYYY-MM-DD HH:mm:ss`);
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0));
  const parsed = localSurrogate(year, month, day, hour, minute, second);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute ||
    parsed.getUTCSeconds() !== second
  ) {
    throw new HttpError(400, `\`${field}\` is not a valid Asia/Shanghai date and time`);
  }
  return parsed;
}

function startOfChinaDay(reference: Date): Date {
  const chinaTime = new Date(reference.getTime() + CHINA_OFFSET_MS);
  return localSurrogate(chinaTime.getUTCFullYear(), chinaTime.getUTCMonth() + 1, chinaTime.getUTCDate());
}

function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * DAY_MS);
}

function addMonths(value: Date, months: number): Date {
  return localSurrogate(value.getUTCFullYear(), value.getUTCMonth() + 1 + months, 1);
}

export function resolveGuardQueryRange(input: GuardRangeInput, reference = new Date()): GuardQueryRange {
  let start: Date;
  let end: Date;
  if (input.period === "custom") {
    start = parseCustomBoundary(input.startDate, "start_date");
    end = parseCustomBoundary(input.endDate, "end_date");
    const duration = end.getTime() - start.getTime();
    if (duration <= 0) throw new HttpError(400, "`end_date` must be later than `start_date`");
    if (duration > MAX_CUSTOM_RANGE_MS) {
      throw new HttpError(400, "Custom date range cannot exceed 366 days");
    }
  } else {
    if (input.startDate !== undefined || input.endDate !== undefined) {
      throw new HttpError(400, "`start_date` and `end_date` are only allowed when period is custom");
    }
    const today = startOfChinaDay(reference);
    if (input.period === "today") {
      start = today;
      end = addDays(today, 1);
    } else if (input.period === "this_week" || input.period === "last_week") {
      const daysSinceMonday = (today.getUTCDay() + 6) % 7;
      const thisMonday = addDays(today, -daysSinceMonday);
      start = input.period === "this_week" ? thisMonday : addDays(thisMonday, -7);
      end = input.period === "this_week" ? addDays(thisMonday, 7) : thisMonday;
    } else {
      const thisMonth = localSurrogate(today.getUTCFullYear(), today.getUTCMonth() + 1, 1);
      start = input.period === "this_month" ? thisMonth : addMonths(thisMonth, -1);
      end = input.period === "this_month" ? addMonths(thisMonth, 1) : thisMonth;
    }
  }
  return {
    start: formatLocalSurrogate(start),
    end: formatLocalSurrogate(end),
    timezone: GUARD_QUERY_TIMEZONE,
  };
}

export class GuardAnalyticsService {
  constructor(
    private readonly repository: GuardAnalyticsRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async visitSummary(input: GuardRangeInput) {
    const range = resolveGuardQueryRange(input, this.now());
    return { range, summary: await this.repository.getGuardVisitSummary(range) };
  }

  async peakPeriods(input: GuardRangeInput & { bucket: GuardPeakBucket; limit: number }) {
    const range = resolveGuardQueryRange(input, this.now());
    return {
      range,
      bucket: input.bucket,
      periods: await this.repository.getGuardPeakPeriods({ range, bucket: input.bucket, limit: input.limit }),
    };
  }

  async findVisitors(input: { name: string; limit: number }) {
    return this.repository.findGuardVisitorCandidates(input);
  }

  async visitorStats(input: GuardRangeInput & {
    name: string;
    phoneLast4?: string;
    recentLimit: number;
  }) {
    const range = resolveGuardQueryRange(input, this.now());
    return {
      range,
      stats: await this.repository.getGuardVisitorStats({
        range,
        name: input.name,
        phoneLast4: input.phoneLast4,
        recentLimit: input.recentLimit,
      }),
    };
  }
}
