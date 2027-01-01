import { readActivity } from "../../../../foundation/sec-filings/sec-events/activity.ts";
import { createFilingReader } from "../../../../foundation/filing-material/on-demand.ts";
import { readYahooRegularQuote } from "../../../../foundation/financials/market/yahoo.ts";
import { macroSeriesById, readMacroSeriesRow } from "../../../../foundation/macro/index.ts";
import { secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { TaskInputError, type TaskPlan } from "./plan.ts";
import { checkPublicNews, scheduledWebSettings } from "./web.ts";

// Only compact comparison data persists. No private chat, positions, or tools
// that can take actions are available to a scheduled check.
export type Observation = {
  checkedAt?: number;
  seen?: string[];
  pendingSEC?: string[];
  recent?: string[];
  value?: number;
  asOf?: string;
  met?: boolean;
};
export type CheckInput = {
  plan: TaskPlan;
  startedAt: number;
  now: number;
  previous: Observation;
  runId: string;
  signal?: AbortSignal;
};
export type CheckResult = {
  matched: boolean;
  summary: string;
  links?: { label: string; url: string }[];
  observation: Observation;
};

type NumericSource = Extract<TaskPlan["source"], { kind: "price" | "macro" }>;
function compare(input: CheckInput, source: NumericSource, value: number, asOf: string) {
  const { previous } = input;
  const { operator, threshold } = source;
  const met = threshold === undefined ? true :
    operator === "gt" ? value > threshold : operator === "gte" ? value >= threshold :
    operator === "lt" ? value < threshold : value <= threshold;
  const changed = operator ? !previous.met : previous.value !== value || (source.kind === "macro" && previous.asOf !== asOf);
  return {
    matched: met && (input.plan.notify === "always" || changed),
    observation: { value, asOf, met },
    verdict: operator ? (met ? "，已达到设定条件" : "，未达到设定条件") : "",
  };
}

async function macroReading(env: AnalysisEnv, source: Extract<NumericSource, { kind: "macro" }>, now: number) {
  const series = macroSeriesById(source.seriesId);
  const row = series && env.DB && await readMacroSeriesRow(env.DB, source.seriesId);
  if (!series || !row?.enabled || row.status !== "ok" || row.lastError || !row.latestDate ||
    row.unit !== source.unit || row.unit !== series.unit || row.latestValue == null || !Number.isFinite(row.latestValue)) {
    throw new TaskInputError("该宏观指标尚无可用数据或已停用。");
  }
  const age = now - Date.parse(row.latestDate);
  const maxDays = { daily: 7, weekly: 21, monthly: 90, quarterly: 210 }[series.frequency];
  if (!Number.isFinite(age) || age < 0 || age > maxDays * 86_400_000) throw new TaskInputError("宏观指标日期异常或数据过期。");
  return { value: row.latestValue, asOf: row.latestDate, series };
}

export async function checkConfiguration(env: AnalysisEnv, plan: TaskPlan): Promise<Observation | undefined> {
  if (plan.source.kind === "macro") {
    const { value, asOf } = await macroReading(env, plan.source, Date.now());
    if (!plan.source.operator) return { value, asOf };
  }
  if (plan.source.kind === "sec" && (!env.SEC_USER_AGENT?.trim() || env.SEC_DATA_COLLECTION_ENABLED === "false")) {
    throw new TaskInputError("SEC 采集未开启，暂时无法跟踪新申报。");
  }
  if (plan.source.kind === "web") await scheduledWebSettings(env);
}

export async function checkScheduledTask(env: AnalysisEnv, input: CheckInput, userHash: string,
  fetcher: typeof fetch = fetch): Promise<CheckResult> {
  const { source } = input.plan;
  const { previous, now, startedAt, signal } = input;
  signal?.throwIfAborted();
  const guardedFetch: typeof fetch = signal ? (url, init) => fetcher(url, {
    ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
  }) : fetcher;
  switch (source.kind) {
    case "reminder":
      return { matched: true, summary: source.text, observation: {} };
    case "price": {
      const quote = await readYahooRegularQuote(source.ticker, new Date(now), guardedFetch);
      if (!quote || (previous.asOf && quote.asOf < previous.asOf)) throw new Error("quote_unavailable");
      const { price, asOf, url } = quote;
      const { matched, observation, verdict } = compare(input, source, price, asOf);
      return {
        matched: matched && (input.plan.notify === "always" || Date.parse(asOf) >= startedAt), observation,
        summary: `${source.ticker} 常规交易时段最近报价为 ${price} 美元${verdict}。报价时间 ${asOf.slice(0, 16).replace("T", " ")} UTC。`,
        links: [{ label: "Yahoo Finance", url }],
      };
    }
    case "macro": {
      const { value, asOf, series } = await macroReading(env, source, now);
      if (previous.asOf && asOf < previous.asOf) throw new Error("macro_date_regressed");
      const { matched, observation, verdict } = compare(input, source, value, asOf);
      return {
        matched, observation,
        summary: `${series.titleZh}在 ${asOf} 的观测值为 ${value} ${series.unit}${verdict}。`,
        links: [{ label: series.sourceName, url: series.sourceUrl }],
      };
    }
    case "sec": {
      await checkConfiguration(env, input.plan);
      const reader = createFilingReader(env, AbortSignal.timeout(30_000), guardedFetch);
      const filings = await reader.discover(source.ticker,true);
      // Never flag an older cached filing as a new arrival. Require the SEC
      // acceptance timestamp and a link under the matched issuer/accession.
      const seen = new Set(previous.seen);
      const fresh = filings.filter(f => {
        if (source.forms && !source.forms.some(form => form === f.form)) return false;
        const accepted = Date.parse(f.acceptedAt ?? "");
        if (!Number.isFinite(accepted) || accepted < startedAt || accepted > now || seen.has(f.accessionNumber)) return false;
        if (!/^\d{10}-\d{2}-\d{6}$/.test(f.accessionNumber) || !/^[\w.-]+$/.test(f.primaryDocument)
          || f.documentUrl !== secArchiveRoot(f.cikNumber, f.accessionNumber) + "/" + f.primaryDocument) return false;
        seen.add(f.accessionNumber);
        return true;
      });
      // A watch may see EDGAR before the shared report is published.
      const pending = new Set(previous.pendingSEC);
      const ids = [...new Set([...fresh.map(f=>f.accessionNumber), ...pending])].slice(0,200);
      const notices = env.DB && ids.length ? await readActivity(env.DB,source.ticker,ids) : [];
      const reports = notices.flatMap(n => n.summary ? [n.filing.form + " · " + n.summary.headline + "\n" + n.summary.analystView] : []);
      const completed = new Set(notices.filter(n=>n.summary).map(n=>n.filing.accession));
      const arrived = filings.filter(f=>pending.has(f.accessionNumber) && completed.has(f.accessionNumber));
      const waiting = filings.filter(f => (pending.has(f.accessionNumber) || fresh.includes(f)) && !completed.has(f.accessionNumber)
        && Date.parse(f.acceptedAt ?? "") > now - 7*86400_000).map(f=>f.accessionNumber);
      const intro = fresh.length ? source.ticker + " 新增 " + fresh.length + " 份申报，表单为 " +
        [...new Set(fresh.map(f=>f.form))].join("、") + "。" : "";
      return {
        matched: fresh.length > 0 || reports.length > 0,
        summary: [intro,...reports].filter(Boolean).join("\n\n") || "这次没有查到符合条件的新申报。",
        links: [...fresh,...arrived].slice(0, 8).map(f => ({ label: f.form + " · " + f.filingDate, url: f.documentUrl })),
        observation: { seen: [...seen].slice(-1000), pendingSEC: waiting.slice(0,200) },
      };
    }
    case "web":
      return checkPublicNews(env, input, source, userHash, guardedFetch);
  }
}
