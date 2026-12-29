import { z } from "zod";
import { BUSINESS_FILING_FORMS } from "../../../../foundation/sec-filings/sec/sec.ts";
import { macroSeriesById } from "../../../../foundation/macro/catalog.ts";
import { zonedDateParts, zonedTimeToUtc } from "../../../../foundation/user-profile/policy.ts";

const ticker = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9.-]{0,14}$/);
const plain = z.string().trim().min(2).max(160).regex(/^[^\p{Cc}\p{Cf}<>\[\]`]+$/u);
const publicTopic = plain.refine(s => !/@|https?:|www\.|\d{8,}|账户|账号|持仓|仓位|我的|成本价|my (?:account|portfolio|position)/i.test(s),
  "只可使用公开投资主题，不能包含个人或账户信息。");
const timestamp = z.iso.datetime({ offset: true }).describe("ISO 8601 with explicit UTC offset, e.g. +08:00 or Z");
const operator = z.enum(["gt", "gte", "lt", "lte"]).optional();
const source = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("web"),
    query: publicTopic.max(80).describe("Short public financial search query only. No personal data, dates added by the system."),
    condition: publicTopic.describe("What new fact would qualify, in the user's language. No commands, URLs or private context."),
  }),
  z.strictObject({
    kind: z.literal("sec"),
    ticker,
    forms: z.array(z.enum(BUSINESS_FILING_FORMS)).min(1).max(BUSINESS_FILING_FORMS.length).optional(),
  }),
  z.strictObject({
    kind: z.literal("price"), ticker, operator,
    threshold: z.number().positive().optional().describe("USD per share, regular trading only."),
  }),
  z.strictObject({
    kind: z.literal("macro"), operator,
    seriesId: z.string().min(1).max(80).describe("Exact ID from read_macro_monitor focus=catalog."),
    unit: z.string().min(1).max(32).describe("Exact catalog unit. Follow the source frequency, not real-time."),
    threshold: z.number().optional().describe("Use catalog units, e.g. 4.5 for 4.5% and 450 for 450 bps."),
  }),
  z.strictObject({ kind: z.literal("reminder"), text: plain.describe("A financial reminder only. Does not look anything up.") }),
]);

const schedule = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("once"), at: timestamp }),
  z.strictObject({ kind: z.literal("interval"), minutes: z.number().int().min(15).max(10080) }),
  z.strictObject({
    kind: z.literal("calendar"),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).describe("Local HH:mm"),
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional().describe("Monday=1 ... Sunday=7. Omit for daily."),
  }),
]);

export const TASK_ACTIONS = ["create", "list", "update", "pause", "resume", "cancel"] as const;
export const taskCommand = z.strictObject({
  operation: z.enum(TASK_ACTIONS),
  taskId: z.string().regex(/^tsk_[a-f0-9]{12}$/).optional().describe("Exact ID from list for update, pause, resume or cancel."),
  source: source.optional(),
  schedule: schedule.optional(),
  timezone: z.string().trim().min(1).max(64).optional().describe("IANA zone if explicitly specified, otherwise profile timezone."),
  notify: z.enum(["on_change", "always"]).optional().describe("Only on new matches by default. always for explicit periodic reports."),
  stopAfterMatch: z.boolean().optional().describe("Stop after the first match only if explicitly requested."),
  until: timestamp.nullable().optional().describe("Optional deadline. Set null to remove."),
});

export type TaskCommand = z.infer<typeof taskCommand>;
export class TaskInputError extends Error {}

// Exact controls keep an existing task manageable during a model outage.
// Free text, new conditions and schedules always go through the financial guard.
export function taskShortcut(text: string): TaskCommand | null {
  if (/^查看(?:我的)?定时任务[。？?]?$/.test(text)) return { operation: "list" };
  const match = /^(暂停|恢复|取消)(?:定时)?任务\s+(tsk_[a-f0-9]{12})[。]?$/.exec(text);
  if (!match) return null;
  const operation = match[1] === "暂停" ? "pause" : match[1] === "恢复" ? "resume" : "cancel";
  return { operation, taskId: match[2] };
}

export type TaskPlan = {
  source: z.infer<typeof source>;
  schedule: z.infer<typeof schedule>;
  timezone: string;
  notify: "on_change" | "always";
  stopAfterMatch: boolean;
  until: string | null;
};
export type TaskStatus = "active" | "paused" | "cancelled" | "completed";
export type ScheduledTask = TaskPlan & {
  taskId: string;
  title: string;
  status: TaskStatus;
  createdAt: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastNotifiedAt: string | null;
  lastOutcome: "notified" | "quiet" | "error" | null;
  failures: number;
};

export function planTask(input: TaskCommand, profileTimezone: string, previous?: TaskPlan): TaskPlan {
  const timezone = input.timezone ?? previous?.timezone ?? profileTimezone;
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { throw new TaskInputError("时区无效，请提供所在城市或 IANA 时区。"); }
  const source = input.source ?? previous?.source;
  if (!source) throw new TaskInputError("请说明要关注的公开信息或提醒内容。");
  if ((source.kind === "price" || source.kind === "macro") && (source.operator == null) !== (source.threshold == null)) {
    throw new TaskInputError("数值条件需要同时提供比较方向和阈值。");
  }
  if (source.kind === "macro" && macroSeriesById(source.seriesId)?.unit !== source.unit) {
    throw new TaskInputError("宏观指标或单位不匹配，请先核对指标目录。");
  }
  const schedule = input.schedule ?? previous?.schedule ??
    (source.kind === "reminder" ? undefined : { kind: "interval" as const, minutes: 60 });
  if (!schedule) throw new TaskInputError("请提供执行时间或检查频率。");
  if (schedule.kind === "interval" && source.kind === "web" && schedule.minutes < 60) {
    throw new TaskInputError("公开网页检查每次会调用搜索服务，两次检查至少间隔一小时。");
  }
  if (source.kind === "sec" && source.forms) source.forms = [...new Set(source.forms)].sort();
  if (schedule.kind === "calendar" && schedule.weekdays) schedule.weekdays = [...new Set(schedule.weekdays)].sort();
  return {
    source, schedule, timezone,
    notify: source.kind === "reminder" ? "always" : input.notify ?? previous?.notify ??
      (schedule.kind === "once" ? "always" : "on_change"),
    stopAfterMatch: input.stopAfterMatch ?? previous?.stopAfterMatch ?? false,
    until: input.until === undefined ? previous?.until ?? null : input.until,
  };
}

// Compute each local occurrence afresh. A missing spring-forward time is
// skipped and the repeated hour in autumn has just one occurrence.
export function nextRun(plan: TaskPlan, now: number, previousDue?: number): number | null {
  const { schedule, timezone, until } = plan;
  const within = (ms: number) => ms > now && (!until || ms <= Date.parse(until)) ? ms : null;
  if (schedule.kind === "once") return within(Math.ceil(Date.parse(schedule.at) / 1000) * 1000);
  if (schedule.kind === "interval") {
    const period = schedule.minutes * 60_000;
    const start = previousDue ?? Math.ceil(now / 1000) * 1000;
    return within(start + Math.max(1, Math.floor((now - start) / period) + 1) * period);
  }
  const base = zonedDateParts(new Date(now), timezone);
  const [hour, minute] = schedule.time.split(":").map(Number);
  for (let offset = 0; offset <= 14; offset++) {
    const day = new Date(Date.UTC(base.year, base.month - 1, base.day + offset));
    if (schedule.weekdays && !schedule.weekdays.includes(day.getUTCDay() || 7)) continue;
    const local = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour, minute };
    const candidate = zonedTimeToUtc(local, timezone);
    const check = zonedDateParts(candidate, timezone);
    if (check.day !== local.day || check.hour !== hour || check.minute !== minute) continue;
    if (candidate.getTime() > now) return within(candidate.getTime());
  }
  return null;
}

const directions = { gt: "高于", gte: "达到或高于", lt: "低于", lte: "达到或低于" };
export function taskTitle(source: TaskPlan["source"]) {
  switch (source.kind) {
    case "web": return source.condition;
    case "reminder": return source.text;
    case "macro": return (macroSeriesById(source.seriesId)?.titleZh ?? source.seriesId)
      + (source.operator ? directions[source.operator] + " " + source.threshold + source.unit : "更新");
    case "price": return source.ticker + " 股价" + (source.operator ? directions[source.operator] + " " + source.threshold + " 美元" : "");
    case "sec": return source.ticker + " 新增 SEC 申报" + (source.forms ? "（" + source.forms.join("、") + "）" : "");
  }
}

export function localTime(iso: string, zone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

export function taskDescription(task: ScheduledTask) {
  const { schedule, timezone, status, nextRunAt } = task;
  const state = { active: "已开启", paused: "已暂停", cancelled: "已取消", completed: "已结束" }[status];
  const cadence = schedule.kind === "once" ? "仅一次" : schedule.kind === "interval" ?
    (schedule.minutes % 60 ? `每 ${schedule.minutes} 分钟` : `每 ${schedule.minutes / 60} 小时`) :
    (schedule.weekdays ? "每周" + schedule.weekdays.map(d => "一二三四五六日"[d - 1]).join("、") : "每天") + " " + schedule.time;
  const when = nextRunAt ? `，下次 ${localTime(nextRunAt, timezone)}（${timezone}）` : "";
  const until = task.until ? `，截至 ${localTime(task.until, timezone)}（${timezone}）` : "";
  const mode = task.notify === "always" ? "每次通知" : "仅有新进展时通知";
  const last = task.lastRunAt && task.lastOutcome ? `\n上次检查 ${localTime(task.lastRunAt, timezone)} · ${
    { notified: "已通知", quiet: "没有新提醒", error: "检查或调度失败" }[task.lastOutcome]}` : "";
  const scope = task.source.kind === "price" ? "（常规交易时段报价）" : "";
  return `${state}「${task.title}」${scope} · ${task.taskId}\n${cadence} · ${mode}${task.stopAfterMatch ? "，命中后停止" : ""}${when}${until}${last}`;
}

export function taskReceipt(result: { task?: ScheduledTask; tasks?: ScheduledTask[]; existing?: boolean }) {
  if (result.task) return (result.existing ? "已有相同任务，未重复创建。\n" : "") + taskDescription(result.task);
  return result.tasks?.map(taskDescription).join("\n\n") || "目前没有定时任务。";
}
