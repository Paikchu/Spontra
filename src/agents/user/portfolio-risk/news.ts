import { requireDb } from "../../../core.ts";
import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import { getYahooNews, type YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { NewsLead, getNewsRunResult } from "../../research/index.ts";
import { portfolioNewsRecipient } from "../chat/events.ts";
import type { PortfolioNewsStatus } from "./contract.ts";
import { readNewsCoverage } from "./news-coverage.ts";
import { isNewsUpdate } from "./news-personalization.ts";
import { collectCandidates, type Candidate } from "./news-review.ts";
import { claimNewsRun, HOUR, newsJobs, readNewsStatus, setNewsEnabled, type NewsJob } from "./news-store.ts";
import { portfolioOwnerKey } from "./service.ts";

const SYMBOLS_PER_RUN = 24;
const STARTS_PER_TICK = 6;
const MAX_ATTEMPTS = 3;

export async function portfolioNewsStatus(env: AnalysisEnv, now = Date.now()) {
  return readNewsStatus(requireDb(env), await portfolioOwnerKey(env), now);
}

export async function configurePortfolioNews(env: AnalysisEnv, enabled: boolean) {
  if (enabled && !resolveSnapTradePersonalConfig(env)) throw new Error("请先配置 SnapTrade 持仓连接。");
  await setNewsEnabled(requireDb(env), await portfolioOwnerKey(env), enabled);
  return portfolioNewsStatus(env);
}

async function getFeeds(tickers: string[], fetcher: typeof fetch) {
  const feeds = new Map<string, YahooNewsItem[]>();
  for (let i = 0; i < tickers.length; i += 5) {
    const group = tickers.slice(i, i + 5);
    const results = await Promise.allSettled(group.map(ticker => getYahooNews(ticker, fetcher)));
    results.forEach((result, index) => {
      if (result.status === "fulfilled") feeds.set(group[index], result.value);
    });
  }
  return feeds;
}

type RunOptions = {
  manual?: boolean;
  now?: number;
  fetcher?: typeof fetch;
  resolveAgent?: Parameters<typeof portfolioNewsRecipient>[1];
  launch?: (lead: NewsLead) => Promise<string>;
  result?: typeof getNewsRunResult;
};

async function startNews(env: AnalysisEnv, lead: NewsLead) {
  const { launchResearchRun } = await import("../../research/index.ts");
  const { run } = await launchResearchRun(env, { skillId: "news", triggerMode: "auto", ticker: lead.ticker, news: lead });
  return run.runId;
}

type Coverage = NonNullable<Awaited<ReturnType<typeof readNewsCoverage>>>;

async function dispatch(
  env: AnalysisEnv, coverage: Coverage, now: number, options: RunOptions, lease: string | null, runId?: string,
) {
  const db = requireDb(env);
  const jobs = newsJobs(db, coverage.owner, now, lease);
  const work = await jobs.load(coverage.tickers, runId);
  const counts = { started: 0, delivered: 0, failed: 0 };
  let recipient: ReturnType<typeof portfolioNewsRecipient> | undefined;

  async function retry(job: NewsJob, attempts: number) {
    counts.failed++;
    if (attempts >= MAX_ATTEMPTS) await jobs.complete(job, null, "failed");
    else await jobs.update(job, null, now + attempts * 10 * 60_000, attempts);
  }

  for (const job of work) {
    if (!await jobs.active()) break;
    const { lead, alternatives } = JSON.parse(job.candidate_json) as Candidate;
    if (Date.parse(lead.publishedAt) < now - 24 * HOUR) {
      await jobs.complete(job, null, "skipped");
      continue;
    }
    if (!coverage.tickers.includes(lead.ticker)) {
      const next = alternatives.find(ticker => coverage.tickers.includes(ticker));
      if (next) {
        const replacement: Candidate = { lead: { ...lead, ticker: next }, alternatives: alternatives.filter(t => t !== next) };
        if (!await jobs.update(job, null, 0, 0, JSON.stringify(replacement))) continue;
        lead.ticker = next;
      } else {
        // Partial coverage is not a sale. Park these rows instead of taking every slot on each tick.
        if (coverage.alerts.length) await jobs.update(job, job.research_run_id, now + HOUR / 2, job.attempts);
        else await jobs.complete(job, null, "skipped");
        continue;
      }
    }
    if (!job.research_run_id) {
      // Event callbacks only settle the associated run. Only the lease holder starts research.
      if (runId || counts.started >= STARTS_PER_TICK) continue;
      counts.started++;
      let id: string;
      try {
        id = await (options.launch ? options.launch(lead) : startNews(env, lead));
      } catch {
        await retry(job, job.attempts + 1);
        continue;
      }
      if (!await jobs.update(job, id, 0, job.attempts + 1)) continue;
    }

    const id = job.research_run_id!;
    const read = options.result ?? (await import("../../research/index.ts")).getNewsRunResult;
    const state = await read(db, id, { ticker: lead.ticker, sourceFingerprint: job.source_key }).catch(() => undefined);
    if (state === undefined) {
      counts.failed++;
      await jobs.update(job, id, now + 10 * 60_000, job.attempts);
      continue;
    }
    if (!state || state.status === "failed") {
      await retry(job, job.attempts);
      continue;
    }
    if (state.status === "cancelled") {
      await jobs.complete(job, null, "skipped");
      continue;
    }
    if (state.status !== "completed") continue;
    const finding = state.result;
    if (!finding || finding.ticker !== lead.ticker || finding.sourceUrl !== lead.url ||
        finding.eventKey !== "portfolio-news:" + job.source_key) {
      await retry(job, job.attempts);
      continue;
    }
    if (!isNewsUpdate(finding)) {
      await jobs.complete(job, finding, "skipped");
      continue;
    }

    // The outbox event and the cron fallback can race. Reserve delivery, then rely on the
    // recipient's eventKey transaction to handle a crash after the RPC and before the receipt.
    if (!await jobs.update(job, id, now + 5 * 60_000, job.attempts)) continue;
    recipient ??= portfolioNewsRecipient(env, options.resolveAgent).catch(() => null);
    const send = await recipient;
    const result = send ? await send(finding).catch(() => "failed" as const) : "failed";
    if (result === "delivered") counts.delivered++;
    if (result === "failed") counts.failed++;
    await jobs.complete(job, finding, result === "failed" ? "retry" : result);
  }
  return counts;
}

// The shared research event carries only the run ID. Resolve private links in the user layer.
export async function deliverNewsResearch(env: AnalysisEnv, runId: string, options: RunOptions = {}): Promise<void> {
  if (!runId) return;
  const now = options.now ?? Date.now();
  const coverage = await readNewsCoverage(env, now);
  if (coverage) await dispatch(env, coverage, now, options, null, runId);
}

export async function runPortfolioNews(env: AnalysisEnv, options: RunOptions = {}) {
  if (!env.DB || !env.PORTFOLIO_OWNER_EMAIL?.trim()) return;
  const now = options.now ?? Date.now();
  const db = env.DB;
  const owner = await portfolioOwnerKey(env);
  const run = await claimNewsRun(db, owner, now, !!options.manual);
  if (!run) return;
  let cursor = run.cursor;
  let totalCount = run.totalCount;
  let checkedCount = run.checkedCount;
  let failure = "读取持仓失败，请检查券商同步状态。";
  const finish = async (state: PortfolioNewsStatus["state"], message: string, counts = { started: 0, delivered: 0, failed: 0 }) => {
    const result = { state, message, checkedCount, totalCount };
    await run.finish(result, cursor);
    return { ...result, ...counts, scanned: run.scan };
  };
  try {
    const coverage = await readNewsCoverage(env, now, run.scan);
    if (!coverage) {
      checkedCount = totalCount = 0;
      return finish("error", "持仓未同步、同步不完整或已过期。请刷新持仓，稍后会自动重试。");
    }
    const { tickers, alerts: warnings, notes } = coverage;
    let summary = "";
    if (run.scan) {
      totalCount = tickers.length;
      if (cursor >= totalCount || totalCount <= SYMBOLS_PER_RUN) cursor = 0;
      const selected = tickers.slice(cursor, cursor + SYMBOLS_PER_RUN);
      const feeds = await getFeeds(selected, options.fetcher ?? fetch);
      checkedCount = feeds.size;
      if (checkedCount < selected.length) warnings.push(`${selected.length - checkedCount} 个标的的新闻源暂时不可用。`);
      cursor = cursor + selected.length < totalCount ? cursor + selected.length : 0;
      if (selected.length < totalCount) warnings.push("标的较多，按批次轮流检查。");
      failure = "保存新闻线索失败，稍后重试。";
      const candidates = await collectCandidates(db, feeds, await run.seen(), now);
      await run.enqueue(candidates);
      if (!totalCount) summary = warnings.length ? "暂时无法确认是否空仓。" : "当前没有需要监控的股票、ETF 或股票期权。";
      else if (checkedCount) summary = candidates.length ? `本轮新增 ${candidates.length} 条新闻线索。` : "本轮没有新增新闻。";
    }
    failure = "新闻调研任务暂不可用，已保留进度，稍后重试。";
    const result = await dispatch(env, coverage, now, options, run.runId);
    if (result.failed) warnings.push(`${result.failed} 条任务处理异常。`);
    const state = !checkedCount && warnings.length ? "error" : warnings.length ? "partial" : "ok";
    return finish(state, summary + warnings.join("") + notes.join(""), result);
  } catch {
    return finish("error", failure);
  }
}
