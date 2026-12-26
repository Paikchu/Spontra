import { requireDb } from "../../../core.ts";
import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import { getYahooNews, type YahooNewsItem } from "../../../foundation/financials/market/yahoo-news.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { portfolioNewsRecipient } from "../chat/events.ts";
import type { PortfolioCachedPayload, PortfolioNewsStatus, PortfolioPosition } from "./contract.ts";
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

async function newsCoverage(db: D1Database, owner: string, payload: PortfolioCachedPayload, now: number) {
  const alerts: string[] = [];
  const notes: string[] = [];
  const excluded = new Set<string>();
  const temporary = new Set<string>();
  const disabled = payload.connections.filter(c => c.disabled && c.accountsCount > 0);
  const ids = disabled.map(c => c.connectionId);
  // A recovered or removed connection must never fall back to an earlier list.
  await db.prepare(`DELETE FROM portfolio_news_symbols WHERE owner_key = ?
      AND connection_id NOT IN (SELECT value FROM json_each(?))`).bind(owner, JSON.stringify(ids)).run();
  for (const connection of disabled) {
    const accounts = payload.accounts.filter(a => a.connectionId === connection.connectionId);
    if (!connection.connectionId || !accounts.length || accounts.some(a => !a.accountId)) {
      throw new Error("Disconnected brokerage cannot be isolated");
    }
    for (const account of accounts) excluded.add(account.accountId);
    const row = await db.prepare(`SELECT observed_at, tickers_json FROM portfolio_news_symbols
      WHERE owner_key = ? AND connection_id = ? AND observed_at > ? AND observed_at <= ?`)
      .bind(owner, connection.connectionId, now - 24 * HOUR, now)
      .first<{ observed_at: number; tickers_json: string }>();
    const list: unknown = row ? JSON.parse(row.tickers_json) : null;
    const broker = connection.brokerageName || "券商";
    if (!row || !Array.isArray(list) || !list.length || !list.every(t => typeof t === "string" && /^[A-Z0-9.-]{1,16}$/.test(t))) {
      alerts.push(`${broker} 授权已停用，已跳过该账户，请在 SnapTrade 重新连接。`);
      continue;
    }
    for (const ticker of list) temporary.add(ticker);
    const expires = new Date(row.observed_at + 24 * HOUR + 8 * HOUR).toISOString().slice(5, 16).replace("T", " ");
    notes.push(`${broker} 授权已停用，临时跟踪已核对的 ${list.length} 个标的至北京时间 ${expires}。请在 SnapTrade 重新连接以跟随调仓。`);
  }
  if (payload.accounts.some(a => !excluded.has(a.accountId) && a.isStale)) alerts.push("券商报告的账户数据可能滞后。");
  const positions = payload.snapshot!.positions.filter(p => !excluded.has(p.accountId));
  if (disabled.length && positions.some(p => !payload.accounts.some(a => a.accountId === p.accountId))) {
    throw new Error("Unknown brokerage account");
  }
  const tickers = [...new Set([...symbols(positions), ...temporary])].sort();
  return { tickers, alerts, notes };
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
        cache.payload.partialFailures.some(f => ["accounts", "positions", "connections"].includes(f.scope))) {
      return finish("error", "持仓未同步、同步不完整或已过期。请刷新持仓，稍后会自动重试。");
    }
    const { tickers, alerts: warnings, notes } = await newsCoverage(env.DB, owner, cache.payload, now);
    totalCount = tickers.length;
    if (!tickers.length) return warnings.length ? finish("error", warnings.join("") + "暂时无法确认是否空仓。")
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
      } catch (error) {
        reviewFailed = true;
        console.warn(JSON.stringify({ event: "portfolio-news-batch-failed", runId: run.runId, offset, reason: error instanceof Error ? error.name : "unknown" }));
        warnings.push("一批新闻未能完成筛选，已保留供下次重试。");
        continue;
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
    const state = !checkedCount || (reviewFailed && !added && !quiet) ? "error" : warnings.length ? "partial" : "ok";
    const summary = (added ? `核实 ${added} 条重要变化。` : state === "ok" ? "本次未核实到新的重要变化。" : "")
      + (quiet ? `${quiet} 条线索证据不足或没有实质变化，仅保留核查记录。` : "");
    return finish(state, summary + warnings.join("") + notes.join(""));
  } catch {
    return finish("error", failure);
  }
}
