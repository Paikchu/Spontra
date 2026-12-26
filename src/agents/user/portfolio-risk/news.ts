import { requireDb } from "../../../core.ts";
import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import { getYahooNews, type YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { portfolioNewsRecipient } from "../chat/events.ts";
import type { PortfolioNewsStatus, PortfolioPosition } from "./contract.ts";
import { collectCandidates, reviewNews, type NewsResearch } from "./news-review.ts";
import { canDeliverNews } from "./news-assessment.ts";
import { claimNewsRun, HOUR, readNewsStatus, setNewsEnabled } from "./news-store.ts";
import { readPortfolioCache } from "./store.ts";
import { portfolioOwnerKey } from "./service.ts";

const SYMBOLS_PER_RUN = 24;
const BATCH_SIZE = 32;
const MAX_BATCHES = 3;

export async function portfolioNewsStatus(env: AnalysisEnv, now = Date.now()) {
  return readNewsStatus(requireDb(env), await portfolioOwnerKey(env), now);
}

export async function configurePortfolioNews(env: AnalysisEnv, enabled: boolean) {
  if (enabled && !resolveSnapTradePersonalConfig(env)) throw new Error("请先配置 SnapTrade 持仓连接。");
  await setNewsEnabled(requireDb(env), await portfolioOwnerKey(env), enabled);
  return portfolioNewsStatus(env);
}

function symbols(positions: PortfolioPosition[]): string[] {
  const tickers = new Set<string>();
  for (const pos of positions) {
    if (!Number.isFinite(pos.quantity) || !pos.quantity || !["equity", "etf", "option"].includes(pos.assetType)) continue;
    const ticker = (pos.optionDetails?.underlyingTicker || pos.ticker).trim().toUpperCase();
    if (ticker && ticker !== "UNKNOWN") tickers.add(ticker);
  }
  return [...tickers].sort();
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
  research?: NewsResearch;
};

export async function runPortfolioNews(env: AnalysisEnv, options: RunOptions = {}) {
  if (!env.DB || !env.PORTFOLIO_OWNER_EMAIL?.trim()) return;
  const now = options.now ?? Date.now();
  const fetcher = options.fetcher ?? fetch;
  const owner = await portfolioOwnerKey(env);
  const run = await claimNewsRun(env.DB, owner, now, !!options.manual);
  if (!run) return;

  let cursor = run.cursor;
  let totalCount = 0;
  let checkedCount = 0;
  let failure = "读取持仓失败，请检查券商同步状态。";
  const finish = async (state: PortfolioNewsStatus["state"], message: string) => {
    const result = { state, message, checkedCount, totalCount };
    await run.finish(result, cursor);
    return result;
  };
  try {
    const cache = await readPortfolioCache(env.DB);
    if (!resolveSnapTradePersonalConfig(env) || !cache || cache.payload.ownerKey !== owner || cache.lastSyncError ||
        !Number.isFinite(Date.parse(cache.syncedAt)) || now - Date.parse(cache.syncedAt) > HOUR ||
        cache.payload.snapshot?.status !== "ready" || !cache.payload.accounts.length ||
        cache.payload.connections.some(c => c.disabled && c.accountsCount > 0) ||
        cache.payload.partialFailures.some(f => ["accounts", "positions", "connections"].includes(f.scope))) {
      return finish("error", "持仓未同步、同步不完整或已过期。请刷新持仓，稍后会自动重试。");
    }
    const tickers = symbols(cache.payload.snapshot.positions);
    totalCount = tickers.length;
    const warnings: string[] = [];
    if (cache.payload.accounts.some(account => account.isStale)) warnings.push("券商报告的账户数据可能滞后。");
    if (!tickers.length) return warnings.length ? finish("error", "持仓数据过期，暂时无法确认是否空仓。")
      : finish("ok", "当前没有需要监控的股票、ETF 或股票期权。");
    if (cursor >= totalCount || totalCount <= SYMBOLS_PER_RUN) cursor = 0;
    const selected = tickers.slice(cursor, cursor + SYMBOLS_PER_RUN);
    const feeds = await getFeeds(selected, fetcher);
    checkedCount = feeds.size;
    if (checkedCount < selected.length) warnings.push(`${selected.length - checkedCount} 个标的的新闻源暂时不可用。`);
    cursor = cursor + selected.length < totalCount ? cursor + selected.length : 0;
    if (selected.length < totalCount) warnings.push("标的较多，按批次轮流检查。");

    failure = "新闻记录读取失败，稍后重试。";
    const { seen, recent, pending } = await run.history();
    const candidates = await collectCandidates(feeds, seen, now);
    let added = 0;
    let quiet = 0;
    let deferred = 0;
    let reviewFailed = false;
    for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
      if (offset >= BATCH_SIZE * MAX_BATCHES) {
        warnings.push("新增新闻较多，剩余内容将在后续检查中处理。");
        break;
      }
      if (!await run.active()) return;
      const batch = candidates.slice(offset, offset + BATCH_SIZE);
      let reviewed;
      try {
        const result = await reviewNews(env, run.runId, batch, recent, fetcher, now, run.active, options.research);
        reviewed = result.reviewed;
        deferred += result.deferred;
        if (result.failures) {
          reviewFailed = true;
          warnings.push(`${result.failures} 条线索未完成原文核查，将重试。`);
        }
      } catch {
        reviewFailed = true;
        warnings.push("新闻筛选未完成，请检查分析模型配置。未完成的内容将重试。");
        break;
      }
      failure = "新闻保存失败，稍后重试。";
      if (reviewed.length && !await run.save(reviewed)) return;
      for (const { alert } of reviewed) {
        if (!alert) continue;
        if (!canDeliverNews(alert, now)) {
          quiet++;
          continue;
        }
        added++;
        pending.push(alert);
        recent.unshift(alert);
      }
    }

    if (deferred) warnings.push(`${deferred} 条线索尚待核查，下次将重新筛选仍在新闻源中的内容。`);
    failure = "简报暂未送达，稍后重试。";
    const outstanding = pending.filter(item => tickers.includes(item.ticker) && canDeliverNews(item, now));
    if (outstanding.length) {
      const send = await portfolioNewsRecipient(env, options.resolveAgent);
      if (!send) {
        warnings.push("请用持仓账户打开一次个人助手，以便接收简报。");
      } else {
        let failed = false;
        for (const item of outstanding) {
          if (!await run.active()) return;
          if (!await send(item).catch(() => false)) {
            failed = true;
            continue;
          }
          await run.markDelivered(item);
        }
        if (failed) warnings.push(failure);
      }
    }
    const state = !checkedCount || (reviewFailed && !added) ? "error" : warnings.length ? "partial" : "ok";
    const summary = (added ? `核实 ${added} 条重要变化。` : state === "ok" ? "本次未核实到新的重要变化。" : "")
      + (quiet ? `${quiet} 条线索证据不足或没有实质变化，仅保留核查记录。` : "");
    return finish(state, summary + warnings.join(""));
  } catch {
    return finish("error", failure);
  }
}
