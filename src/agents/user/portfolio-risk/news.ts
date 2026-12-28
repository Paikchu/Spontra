import { requireDb } from "../../../core.ts";
import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import { getYahooNews, type YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { isFreshNews, isFreshPublication, type NewsLead, type getNewsRunResult } from "../../research/index.ts";
import { portfolioNewsRecipient } from "../chat/events.ts";
import type { PortfolioNewsStatus } from "./contract.ts";
import { readNewsCoverage } from "./news-coverage.ts";
import { isNewsUpdate } from "./news-personalization.ts";
import { compareNewsBatch } from "./news-compare.ts";
import type { CompareBatch } from "./news-intake.ts";
import { collectCandidates, readCandidate } from "./news-review.ts";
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
  compare?: CompareBatch;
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
  const clock = () => options.now ?? Date.now();
  const jobs = newsJobs(db, coverage.owner, now, lease);
  const work = await jobs.load(coverage.tickers, runId);
  const counts = { started: 0, delivered: 0, failed: 0 };
  let recipient: ReturnType<typeof portfolioNewsRecipient> | undefined;

  async function retry(job: NewsJob, attempts: number, candidate: string) {
    counts.failed++;
    if (attempts >= MAX_ATTEMPTS) await jobs.complete(job, null, "failed");
    else await jobs.update(job, null, now + attempts * 10 * 60_000, attempts, candidate);
  }

  function parkOrSkip(job: NewsJob) {
    // Missing coverage from a disabled broker is not proof of a sale.
    return coverage.alerts.length
      ? jobs.update(job, job.research_run_id, now + HOUR / 2, job.attempts)
      : jobs.complete(job, null, "skipped");
  }

  for (const job of work) {
    if (!await jobs.active()) break;
    const candidate = readCandidate(job.candidate_json);
    if (!isFreshPublication(candidate.lead.publishedAt, clock())) {
      await jobs.complete(job, null, "skipped");
      continue;
    }

    const tickers = candidate.tickers.filter(ticker => coverage.tickers.includes(ticker));
    if (!tickers.length && (!coverage.tickers.length || !job.research_run_id)) {
      await parkOrSkip(job);
      continue;
    }

    // The article has one public research anchor, even when several stocks match it.
    // Legacy jobs can have additional in-flight runs. Read them, never launch siblings.
    const runs = new Map<string, string>();
    if (job.research_run_id) runs.set(job.research_run_id, candidate.lead.ticker);
    for (const branch of candidate.branches ?? []) {
      if (branch.runId && !branch.stopped) runs.set(branch.runId, branch.ticker);
    }
    const lead = candidate.lead;
    const serialize = (ticker: string) => JSON.stringify({ lead: { ...lead, ticker }, tickers });
    if (!runs.size) {
      if (runId || counts.started >= STARTS_PER_TICK) continue;
      if (job.attempts >= MAX_ATTEMPTS) {
        await jobs.complete(job, null, "failed");
        continue;
      }
      // An update may be discovered before its predecessor has finished. Do not
      // start a parallel full investigation or send private routing data to research.
      if (candidate.after && !lead.previous) {
        const prior = await db.prepare(`SELECT s.candidate_json, r.status, r.run_id
          FROM portfolio_news_sources s LEFT JOIN research_runs r ON r.run_id=s.research_run_id
            AND r.source_fingerprint=s.source_key AND r.skill_id='news' AND r.trigger_mode='auto'
          WHERE s.owner_key=? AND s.source_key=?`).bind(coverage.owner, candidate.after)
          .first<{ candidate_json: string | null; status: string | null; run_id: string | null }>();
        if (prior?.status === "completed" && prior.run_id) lead.previous = {runId: prior.run_id};
        else if (prior?.candidate_json) {
          await jobs.update(job, null, now + 5 * 60_000, job.attempts);
          continue;
        }
        else if (lead.revision) {
          await jobs.complete(job, null, "skipped");
          continue;
        }
      }
      counts.started++;
      const article: NewsLead = {
        ticker: tickers[0], url: lead.url, title: lead.title, summary: lead.summary, publishedAt: lead.publishedAt,
        ...(lead.previous ? { previous: { runId: lead.previous.runId } } : {}),
        ...(lead.revision ? { revision: lead.revision } : {}),
      };
      let id: string;
      try {
        id = await (options.launch ? options.launch(article) : startNews(env, article));
      } catch {
        await retry(job, job.attempts + 1, serialize(article.ticker));
        continue;
      }
      if (!await jobs.update(job, id, 0, job.attempts + 1, serialize(article.ticker))) continue;
      runs.set(id, article.ticker);
    }

    const read = options.result ?? (await import("../../research/index.ts")).getNewsRunResult;
    const states = await Promise.all([...runs].map(async ([id, ticker]) => {
      const state = await read(db, id, { ticker, sourceFingerprint: job.source_key }).catch(() => undefined);
      const finding = state?.result;
      if (state?.status === "completed" && finding && !("related" in finding) && !("newsBatch" in finding)
          && finding.sourceUrl === lead.url && finding.eventKey === "portfolio-news:" + job.source_key) {
        return { id, finding };
      }
      return { state: state?.status, readError: state === undefined };
    }));
    const ready = states.filter(s => s.finding !== undefined);
    const selected = ready.find(s => isNewsUpdate(s.finding) && isFreshNews(s.finding, clock())) ?? ready[0];
    // Wait for in-flight legacy runs only if there is no usable material result yet.
    if (!selected || !isNewsUpdate(selected.finding)) {
      if (states.some(s => s.readError)) {
        counts.failed++;
        await jobs.update(job, job.research_run_id, now + 10 * 60_000, job.attempts);
        continue;
      }
      if (states.some(s => s.state && ["planning", "running", "writing", "awaiting_plan_approval"].includes(s.state))) continue;
    }
    if (!selected) {
      if (!tickers.length || states.some(s => s.state === "cancelled")) await jobs.complete(job, null, "skipped");
      else await retry(job, Math.max(1, job.attempts), serialize(tickers[0]));
      continue;
    }
    const { id, finding } = selected;
    // A republished URL must not bring an expired research result back to life.
    if (!isFreshPublication(finding.publishedAt, clock()) || (isNewsUpdate(finding) && !isFreshNews(finding, clock()))) {
      await jobs.complete(job, null, "skipped");
      continue;
    }
    // The full article can name participants that were missing from the RSS
    // excerpt. Match only held issuers here; the UserAgent checks them again.
    if (Array.isArray(finding.participants)) {
      for (const party of finding.participants) {
        const ticker = party?.ticker;
        if (typeof ticker === "string" && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(ticker) &&
            coverage.tickers.includes(ticker) && !tickers.includes(ticker)) tickers.push(ticker);
      }
    }
    if (!tickers.length) {
      await parkOrSkip(job);
      continue;
    }

    // Claim the complete article before the private call. Queue events and cron
    // can race, and a later matching feed can add symbols to an existing receipt.
    if (!await jobs.update(job, id, now + 5 * 60_000, job.attempts, serialize(finding.ticker))) continue;
    if (!isNewsUpdate(finding)) {
      await jobs.complete(job, finding, "skipped");
      continue;
    }
    recipient ??= portfolioNewsRecipient(env, options.resolveAgent).catch(() => null);
    const send = await recipient;
    if (!isFreshNews(finding, clock())) {
      await jobs.complete(job, null, "skipped");
      continue;
    }
    const result = await send?.(finding, { tickers, runId: id }).catch(() => null);
    const status = result?.status ?? "failed";
    if (status === "delivered") counts.delivered++;
    if (status === "failed") counts.failed++;
    // Do not replace a previous private receipt with the public anchor if a
    // late update is interrupted or fails its final authorization check.
    const item = result?.item ?? (job.delivered_at !== null ? null : finding);
    await jobs.complete(job, item, status === "failed" ? "retry" : status);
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
      const intake = await run.enqueue(candidates, options.compare ?? (pairs => compareNewsBatch(env, pairs, now)));
      const { added, merged, stale, updates } = intake;
      console.log(JSON.stringify({ event: "portfolio-news-intake", ...intake }));
      if (!totalCount) summary = warnings.length ? "暂时无法确认是否空仓。" : "当前没有需要监控的股票、ETF 或股票期权。";
      else if (checkedCount) summary = [
        added ? `本轮新增 ${added} 条新闻线索。` : "本轮没有新增新闻。",
        merged ? `已合并 ${merged} 条重复报道。` : "",
        intake.expanded ? `${intake.expanded} 条已有报道匹配到其他持仓。` : "",
        updates ? `${updates} 条涉及新进展。` : "",
        stale ? `已跳过 ${stale} 条旧闻。` : "",
        intake.deferred ? `${intake.deferred} 条线索待下次采集再判断。` : "",
      ].join("");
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
