import { requireDb } from "../../../core.ts";
import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import { getYahooNews, type YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { NewsFinding, NewsLead, getNewsRunResult } from "../../research/index.ts";
import { portfolioNewsRecipient } from "../chat/events.ts";
import type { PortfolioNewsItem, PortfolioNewsStatus } from "./contract.ts";
import { readNewsCoverage } from "./news-coverage.ts";
import { isNewsUpdate } from "./news-personalization.ts";
import { branchesOf, collectCandidates, type Branch, type Candidate } from "./news-review.ts";
import { claimNewsRun, HOUR, newsJobs, readNewsStatus, setNewsEnabled } from "./news-store.ts";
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

  function retry(branch: Branch) {
    counts.failed++;
    branch.runId = undefined;
    if ((branch.attempts ?? 0) >= MAX_ATTEMPTS) branch.stopped = "failed";
    else branch.retryAt = now + (branch.attempts || 1) * 10 * 60_000;
  }

  for (const job of work) {
    if (!await jobs.active()) break;
    const candidate: Candidate = JSON.parse(job.candidate_json);
    if (Date.parse(candidate.lead.publishedAt) < now - 24 * HOUR) {
      await jobs.complete(job, null, "skipped");
      continue;
    }
    const branches = branchesOf(candidate, job.research_run_id, job.attempts)
      .filter(b => coverage.tickers.includes(b.ticker));
    if (!branches.length) {
      // Partial coverage is not a sale. Park disconnected rows without blocking current holdings.
      if (coverage.alerts.length) await jobs.update(job, job.research_run_id, now + HOUR / 2, job.attempts);
      else await jobs.complete(job, null, "skipped");
      continue;
    }
    const lead = { ...candidate.lead, ticker: branches[0].ticker };
    const save = (primary: Branch, retryAt: number) => jobs.update(job, primary.runId ?? null, retryAt,
      primary.attempts ?? 0, JSON.stringify({ lead, branches }));

    // The private job is one article. Each public request still contains only one ticker.
    // Only the lease holder can start runs, including additional issuers found on later scans.
    if (!runId) {
      for (const branch of branches) {
        if (counts.started >= STARTS_PER_TICK) break;
        if (branch.stopped || branch.runId || (branch.retryAt ?? 0) > now) continue;
        if (!await jobs.active()) return counts;
        counts.started++;
        branch.attempts = (branch.attempts ?? 0) + 1;
        branch.retryAt = undefined;
        try {
          const article: NewsLead = {
            ticker: branch.ticker, url: lead.url, title: lead.title, summary: lead.summary, publishedAt: lead.publishedAt,
          };
          branch.runId = await (options.launch ? options.launch(article) : startNews(env, article));
        } catch {
          retry(branch);
        }
      }
    }

    // Publish the full set of associations together, then poll once to catch very fast completions.
    const primary = branches.find(b => b.runId) ?? branches[0];
    if (JSON.stringify({ lead, branches }) !== job.candidate_json && !await save(primary, 0)) continue;
    const read = options.result ?? (await import("../../research/index.ts")).getNewsRunResult;
    let retryAt = Infinity;
    const results = await Promise.all(branches.map(async (branch): Promise<NewsFinding | null> => {
      if (branch.stopped) return null;
      if (!branch.runId || (branch.retryAt ?? 0) > now) {
        retryAt = Math.min(retryAt, branch.retryAt ?? 0);
        return null;
      }
      const state = await read(db, branch.runId, {
        ticker: branch.ticker, sourceFingerprint: job.source_key,
      }).catch(() => undefined);
      if (state === undefined) {
        counts.failed++;
        branch.retryAt = now + 10 * 60_000;
      } else if (state?.status === "cancelled") {
        branch.stopped = "cancelled";
      } else if (state && state.status !== "failed" && state.status !== "completed") {
        retryAt = 0;
      } else {
        const result = state?.result;
        if (state?.status === "completed" && result && !("related" in result) && result.ticker === branch.ticker &&
            result.sourceUrl === lead.url && result.eventKey === "portfolio-news:" + job.source_key) {
          return result;
        }
        retry(branch);
      }
      if (branch.retryAt) retryAt = Math.min(retryAt, branch.retryAt);
      return null;
    }));

    const findings = results.filter((item): item is NewsFinding => !!item);
    const updates = findings.filter(isNewsUpdate);
    const notify = results.some((result, i) => result && isNewsUpdate(result) && !branches[i].delivered);
    // Zero means that at least one branch is running or waiting for a launch slot.
    // Backing-off branches can fill in the same private message later without a second push.
    const deferredUntil = Number.isFinite(retryAt) ? retryAt : undefined;
    if (deferredUntil !== undefined && (!notify || deferredUntil <= now)) {
      if (job.next_retry !== retryAt || JSON.stringify({ lead, branches }) !== job.candidate_json) {
        await save(branches.find(b => b.runId) ?? branches[0], retryAt);
      }
      continue;
    }
    const first = updates[0] ?? findings[0];
    if (!first) {
      await jobs.complete(job, null, branches.some(b => b.stopped === "failed") ? "failed" : "skipped");
      continue;
    }
    const selected = branches.find(b => b.ticker === first.ticker)!;
    const item: PortfolioNewsItem = updates.length > 1 ? { ...first, related: updates.slice(1) } : first;
    // The queue callback and cron can race. Reserve the whole article, never an individual branch.
    if (!await save(selected, now + 5 * 60_000)) continue;
    if (!notify) {
      await jobs.complete(job, item, "skipped");
      continue;
    }
    recipient ??= portfolioNewsRecipient(env, options.resolveAgent).catch(() => null);
    const send = await recipient;
    const result = send ? await send(item).catch(() => "failed" as const) : "failed";
    if (result === "delivered") counts.delivered++;
    if (result === "failed") counts.failed++;
    await jobs.complete(job, item, result === "failed" ? "retry" : result, deferredUntil);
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
      const candidates = await collectCandidates(db, feeds, tickers, now);
      const added = await run.enqueue(candidates);
      if (!totalCount) summary = warnings.length ? "暂时无法确认是否空仓。" : "当前没有需要监控的股票、ETF 或股票期权。";
      else if (checkedCount) summary = added ? `本轮新增 ${added} 条新闻线索。` : "本轮没有新增新闻。";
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
