import { resolveSnapTradePersonalConfig } from "../../../foundation/brokerage/index.ts";
import type { PortfolioPosition } from "./contract.ts";
import { HOUR } from "./news-store.ts";
import { portfolioOwnerKey, type PortfolioRuntimeEnv } from "./service.ts";
import { readPortfolioCache } from "./store.ts";

export function newsSymbol(position: PortfolioPosition): string {
  if (!Number.isFinite(position.quantity) || !position.quantity || !["equity", "etf", "option"].includes(position.assetType)) return "";
  const ticker = (position.optionDetails?.underlyingTicker || position.ticker).trim().toUpperCase();
  return ticker === "UNKNOWN" ? "" : ticker;
}

// Both the collector and the recipient resolve holdings at the time of their own action.
export async function readNewsCoverage(env: PortfolioRuntimeEnv, now = Date.now(), prune = false) {
  const db = env.DB;
  if (!db || !env.PORTFOLIO_OWNER_EMAIL?.trim() || !resolveSnapTradePersonalConfig(env)) return null;
  const owner = await portfolioOwnerKey(env);
  const enabled = await db.prepare("SELECT 1 FROM portfolio_news_watch WHERE owner_key = ? AND enabled = 1")
    .bind(owner).first();
  if (!enabled) return null;
  const cache = await readPortfolioCache(db);
  if (!cache || cache.payload.ownerKey !== owner || cache.lastSyncError ||
      !Number.isFinite(Date.parse(cache.syncedAt)) || now - Date.parse(cache.syncedAt) > HOUR) return null;
  const { accounts, connections, snapshot, partialFailures } = cache.payload;
  if (snapshot?.status !== "ready" || !accounts.length ||
      partialFailures.some(f => ["accounts", "positions", "connections"].includes(f.scope))) return null;

  const alerts: string[] = [];
  const notes: string[] = [];
  const excluded = new Set<string>();
  const temporary = new Set<string>();
  const disabled = connections.filter(c => c.disabled && c.accountsCount > 0);
  if (prune) {
    // Never reuse an old temporary list after a connection recovers or is removed.
    await db.prepare(`DELETE FROM portfolio_news_symbols WHERE owner_key = ?
        AND connection_id NOT IN (SELECT value FROM json_each(?))`)
      .bind(owner, JSON.stringify(disabled.map(c => c.connectionId))).run();
  }
  for (const connection of disabled) {
    const affected = accounts.filter(a => a.connectionId === connection.connectionId);
    if (!connection.connectionId || !affected.length || affected.some(a => !a.accountId)) return null;
    for (const account of affected) excluded.add(account.accountId);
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
    const expires = new Date(row.observed_at + 32 * HOUR).toISOString().slice(5, 16).replace("T", " ");
    notes.push(`${broker} 授权已停用，临时跟踪已核对的 ${list.length} 个标的至北京时间 ${expires}。请在 SnapTrade 重新连接以跟随调仓。`);
  }
  for (const account of accounts) {
    if (!account.isStale || excluded.has(account.accountId)) continue;
    if (account.positionsAsOf && Date.parse(account.positionsAsOf) >= now - 24 * HOUR) {
      notes.push("券商余额数据可能滞后。");
    } else {
      excluded.add(account.accountId);
      alerts.push("已跳过持仓数据过期的账户。");
    }
  }
  if (partialFailures.some(f => f.scope === "balances")) notes.push("部分账户余额暂不可用。");
  if (snapshot.positions.some(p => !accounts.some(a => a.accountId === p.accountId))) return null;
  const positions = snapshot.positions.filter(p => !excluded.has(p.accountId) && newsSymbol(p));
  const tickers = [...new Set([...positions.map(newsSymbol), ...temporary])].sort();
  return { owner, payloadHash: cache.payloadHash, tickers, positions, temporary, alerts, notes };
}
