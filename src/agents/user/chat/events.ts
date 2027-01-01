import { readActivity } from "../../../foundation/sec-filings/sec-events/activity.ts";
import {
  readUpcomingEarnings,
  refreshWatchedMarketSignals,
  syncEarningsCalendarIfDue,
} from "../../../foundation/market-signals/index.ts";
import type { MacroSignal, MacroValuationPack, MacroYieldCurveAnalysis } from "../../../foundation/macro/index.ts";
import { getResearchPublication } from "../../../interface/services/research.ts";
import { securities } from "../../../lib/catalog/issuer-directory.ts";
import { assertPortfolioOwnerAccess, readPortfolioDashboard } from "../portfolio-risk/service.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { getUserAgentStub, type UserAgentNamespace, type UserAgentRpcStub } from "./binding.ts";
import type { ResearchSkillId } from "../../research/contract.ts";
import { isProactiveResearchSkill, type NewsBatch, type UserProactiveEventInput } from "./contract.ts";
import type { UserAgentCallerContext } from "./durable-agent.ts";
import type { PortfolioNewsItem } from "../portfolio-risk/contract.ts";
import { newsSubscriber } from "../portfolio-risk/news-personalization.ts";
import { buildMacroSignalDedupKeys } from "./macro-impact.ts";

type SubscriberRow = {
  user_sub: string;
  email: string;
  display_name: string;
  has_portfolio_access: number;
};

export type UserAgentEventEnv = {
  DB?: D1Database;
  USER_AGENTS?: UserAgentNamespace;
  PORTFOLIO_OWNER_EMAIL?: string;
  SEC_FILINGS?: AnalysisEnv["SEC_FILINGS"];
};

export async function registerUserAgentSubscriber(
  db: D1Database | undefined,
  caller: UserAgentCallerContext,
  nowIso = new Date().toISOString(),
  incremental = false,
): Promise<void> {
  if (!db || !caller.userId) return;
  // Coalesce polling heartbeats; profile or access changes still apply immediately.
  const staleBefore = incremental ? new Date(Date.parse(nowIso) - 60_000).toISOString() : nowIso;
  await db
    .prepare(
      `INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_sub) DO UPDATE SET
         email = excluded.email,
         display_name = excluded.display_name,
         has_portfolio_access = excluded.has_portfolio_access,
         last_seen_at = excluded.last_seen_at
       WHERE user_agent_subscribers.last_seen_at <= excluded.last_seen_at AND (
         user_agent_subscribers.last_seen_at <= ?
         OR user_agent_subscribers.email <> excluded.email
         OR user_agent_subscribers.display_name <> excluded.display_name
         OR user_agent_subscribers.has_portfolio_access <> excluded.has_portfolio_access
       )`,
    )
    .bind(caller.userId, caller.email, caller.displayName, caller.hasPortfolioAccess ? 1 : 0, nowIso, staleBefore)
    .run()
    .catch(() => undefined);
}

async function loadWatchlistsByUser(db: D1Database, userSubs: readonly string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!userSubs.length) return map;
  const [rows, lookup] = await Promise.all([
    db
      .prepare(
        `SELECT profile_id, ticker FROM app_profile_watchlist
         WHERE profile_id IN (SELECT value FROM json_each(?))
         ORDER BY added_at DESC, ticker`,
      )
      .bind(JSON.stringify([...new Set(userSubs)]))
      .all<{ profile_id: string; ticker: string }>()
      .catch(() => ({ results: [] as Array<{ profile_id: string; ticker: string }> })),
    securities(db).catch(() => () => null),
  ]);
  for (const row of rows.results) {
    if (lookup(row.ticker)?.etf) continue;
    const list = map.get(row.profile_id) ?? [];
    list.push(row.ticker);
    map.set(row.profile_id, list);
  }
  return map;
}

async function listSubscribers(
  db: D1Database,
  options: { portfolioOnly?: boolean; limit?: number } = {},
): Promise<SubscriberRow[]> {
  const limit = options.limit ?? 50;
  const sql = options.portfolioOnly
    ? "SELECT user_sub, email, display_name, has_portfolio_access FROM user_agent_subscribers WHERE has_portfolio_access = 1 ORDER BY last_seen_at DESC LIMIT ?"
    : "SELECT user_sub, email, display_name, has_portfolio_access FROM user_agent_subscribers ORDER BY last_seen_at DESC LIMIT ?";
  const res = await db
    .prepare(sql)
    .bind(limit)
    .all<SubscriberRow>()
    .catch(() => ({ results: [] as SubscriberRow[] }));
  return res.results;
}

type NewsReceipt = {
  status: "delivered" | "skipped" | "failed";
  item?: PortfolioNewsItem;
};

export async function portfolioNewsRecipient(
  env: UserAgentEventEnv,
  resolve = getUserAgentStub,
): Promise<((item: PortfolioNewsItem, batch?: NewsBatch) => Promise<NewsReceipt>) | null> {
  const owner = env.PORTFOLIO_OWNER_EMAIL?.trim().toLowerCase();
  if (!env.DB || !owner) return null;
  const sub = await newsSubscriber(env.DB, owner);
  if (!sub || !assertPortfolioOwnerAccess(env, sub.email).allowed) return null;
  const stub = await resolve(env, sub.user_sub);
  if (!stub) return null;
  const watchlists = await loadWatchlistsByUser(env.DB, [sub.user_sub]);
  const caller = {
    userId: sub.user_sub, email: sub.email, displayName: sub.display_name,
    watchlist: watchlists.get(sub.user_sub) ?? [], hasPortfolioAccess: true,
  };
  return async (item, newsBatch) => {
    const result = await stub.ingestProactiveEvent(caller, { ...item, kind: "portfolio_news", newsBatch }).catch(() => null);
    if (!result || result.retryable) return { status: "failed" };
    return { status: result.accepted || result.briefingId ? "delivered" : "skipped", item: result.newsItem };
  };
}

export async function dispatchPortfolioSyncEvent(
  env: UserAgentEventEnv,
  input: { payloadHash: string; syncedAt: string },
): Promise<{ dispatched: number; triggered: number }> {
  if (!env.DB || !env.USER_AGENTS) return { dispatched: 0, triggered: 0 };
  const subscribers = await listSubscribers(env.DB, { portfolioOnly: true, limit: 20 });
  if (!subscribers.length) return { dispatched: 0, triggered: 0 };
  const watchlists = await loadWatchlistsByUser(
    env.DB,
    subscribers.map((s) => s.user_sub),
  );

  let dispatched = 0;
  let triggered = 0;
  for (const sub of subscribers) {
    const access = assertPortfolioOwnerAccess(env, sub.email);
    if (!access.allowed) continue;
    const stub = await getUserAgentStub(env, sub.user_sub);
    if (!stub) continue;
    dispatched++;
    const caller: UserAgentCallerContext = {
      userId: sub.user_sub,
      email: sub.email,
      displayName: sub.display_name,
      watchlist: watchlists.get(sub.user_sub) ?? [],
      hasPortfolioAccess: true,
    };
    const event: UserProactiveEventInput = {
      kind: "portfolio_sync",
      eventKey: `portfolio-sync:${input.payloadHash.slice(0, 16)}`,
      payloadHash: input.payloadHash,
      syncedAt: input.syncedAt,
    };
    const res = await stub.ingestProactiveEvent(caller, event).catch(() => ({ accepted: false }));
    if (res.accepted) triggered++;
  }
  return { dispatched, triggered };
}

const FANOUT_CONCURRENCY = 8;

async function runInBatches<T>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.allSettled(batch.map((item) => worker(item)));
  }
}

export async function dispatchMacroSignalEvents(
  env: UserAgentEventEnv,
  input: {
    snapshotId: string;
    asOf: string;
    signals: readonly MacroSignal[];
    yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
    valuationPack?: MacroValuationPack | null;
    resolveStub?: (userSub: string) => Promise<UserAgentRpcStub | null>;
  },
): Promise<{ dispatched: number; triggered: number }> {
  if (!env.DB || (!env.USER_AGENTS && !input.resolveStub)) return { dispatched: 0, triggered: 0 };
  const [signal, ...relatedSignals] = input.signals;
  if (!signal && !input.valuationPack) return { dispatched: 0, triggered: 0 };
  const event: UserProactiveEventInput = signal ? {
    kind: "macro_signal",
    eventKey: buildMacroSignalDedupKeys(signal, input.asOf).eventKey,
    snapshotId: input.snapshotId,
    asOf: input.asOf,
    signal,
    relatedSignals,
    yieldCurveAnalysis: input.yieldCurveAnalysis ?? null,
    valuationPack: input.valuationPack ?? null,
  } : {
    kind: "macro_sync",
    eventKey: `macro-sync:${input.snapshotId}`,
    snapshotId: input.snapshotId,
    asOf: input.asOf,
    valuationPack: input.valuationPack!,
  };

  let dispatched = 0;
  let triggered = 0;
  let cursor = "";
  const lookupStub = input.resolveStub ?? ((userSub: string) => getUserAgentStub(env, userSub));
  // Deliver one complete snapshot per account. The same holdings and filing
  // evidence can then be used across simultaneous macro changes.
  for (;;) {
    const subscribers = (await env.DB.prepare(
      "SELECT user_sub, email, display_name, has_portfolio_access FROM user_agent_subscribers WHERE user_sub > ? ORDER BY user_sub LIMIT 50",
    ).bind(cursor).all<SubscriberRow>()).results;
    if (!subscribers.length) break;
    const watchlists = await loadWatchlistsByUser(env.DB, subscribers.map((s) => s.user_sub));
    await runInBatches(subscribers, FANOUT_CONCURRENCY, async (sub) => {
      const stub = await lookupStub(sub.user_sub);
      if (!stub) return;
      dispatched++;
      const caller: UserAgentCallerContext = {
        userId: sub.user_sub,
        email: sub.email,
        displayName: sub.display_name,
        watchlist: watchlists.get(sub.user_sub) ?? [],
        hasPortfolioAccess: Boolean(sub.has_portfolio_access) && assertPortfolioOwnerAccess(env, sub.email).allowed,
      };
      const res = await stub.ingestProactiveEvent(caller, event).catch(() => ({ accepted: false }));
      if (res.accepted) triggered++;
    });
    if (subscribers.length < 50) break;
    cursor = subscribers.at(-1)!.user_sub;
  }

  return { dispatched, triggered };
}

export async function dispatchPipelineEventsToUserAgents(
  env: AnalysisEnv,
  events: ReadonlyArray<{
    type: string;
    ticker: string;
    detail?: {
      publicationId?: string;
      skillId?: ResearchSkillId;
      accession?: string;
      versionNumber?: number;
    } | null;
  }>,
  resolve = getUserAgentStub,
): Promise<{ dispatched: number; triggered: number }> {
  if (!env.DB || !env.USER_AGENTS || !events.length) return { dispatched: 0, triggered: 0 };

  const relevant = events.filter((e) => (e.type === "activity.published" && e.detail?.accession) || e.type === "research.published" && e.detail?.publicationId
    && (e.detail.skillId == null || isProactiveResearchSkill(e.detail.skillId)));
  if (!relevant.length) return { dispatched: 0, triggered: 0 };

  const subscribers = (await env.DB.prepare(`SELECT user_sub,email,display_name,has_portfolio_access
    FROM user_agent_subscribers WHERE has_portfolio_access=1 OR user_sub IN (
      SELECT profile_id FROM app_profile_watchlist WHERE ticker IN (SELECT value FROM json_each(?))
    )`).bind(JSON.stringify([...new Set(relevant.map(e=>e.ticker))])).all<SubscriberRow>()).results;
  if (!subscribers.length) return { dispatched: 0, triggered: 0 };

  const watchlists = await loadWatchlistsByUser(
    env.DB,
    subscribers.map((s) => s.user_sub),
  );

  const needsPortfolioTickers = subscribers.some((s) => Boolean(s.has_portfolio_access));
  let ownerHeldTickers = new Set<string>();
  if (needsPortfolioTickers) {
    const portfolioDash = await readPortfolioDashboard(env)
      .then((r) => r.dashboard)
      .catch(() => null);
    if (portfolioDash?.snapshot) {
      ownerHeldTickers = new Set(
        portfolioDash.snapshot.exposure.underlyingExposures.map((u) => u.ticker.toUpperCase()),
      );
    }
  }

  let dispatched = 0;
  let triggered = 0;

  for (const ev of relevant) {
    const ticker = ev.ticker?.trim().toUpperCase() || "";
    let proactive: UserProactiveEventInput;
    if (ev.type === "activity.published" && ev.detail?.accession) {
      const [row] = await readActivity(env.DB, ticker, [ev.detail.accession]);
      if (!row?.notify || !row.summary) continue;
      const { filing, summary } = row;
      proactive = {
        kind: "filing_published", eventKey: `sec:${ticker}:${filing.accession}`,
        ticker, filingKey: filing.accession, accessionNumber: filing.accession, form: filing.form,
        title: summary.headline, summary: summary.analystView, publishedAt: summary.generatedAt,
      };
    } else {
      const publicationId = ev.detail?.publicationId;
      if (!ticker || !publicationId) continue;
      const pub = await getResearchPublication({ DB: env.DB, SEC_FILINGS: env.SEC_FILINGS }, publicationId).catch(() => null);
      // Older events can omit skillId. Authorize the actual publication before fan-out.
      if (!pub || !isProactiveResearchSkill(pub.skillId) || pub.ticker !== ticker) continue;

      proactive = {
        kind: "research_published",
        eventKey: `research:${pub.publicationId}`,
        publicationId: pub.publicationId,
        skillId: pub.skillId,
        ticker: pub.ticker,
        accessionNumber: pub.accessionNumber,
        title: pub.title,
        summary: pub.summary,
        versionNumber: pub.versionNumber,
        publishedAt: pub.publishedAt,
      };
    }

    await runInBatches(subscribers, FANOUT_CONCURRENCY, async (sub) => {
      const watchlist = watchlists.get(sub.user_sub) ?? [];
      const hasPortfolio = Boolean(sub.has_portfolio_access) && assertPortfolioOwnerAccess(env, sub.email).allowed;
      const relevantToUser = watchlist.includes(ticker) || (hasPortfolio && ownerHeldTickers.has(ticker));
      if (!relevantToUser) return;

      const stub = await resolve(env, sub.user_sub);
      if (!stub) return;
      dispatched++;
      const caller: UserAgentCallerContext = {
        userId: sub.user_sub,
        email: sub.email,
        displayName: sub.display_name,
        watchlist,
        hasPortfolioAccess: hasPortfolio,
      };
      const res = await stub.ingestProactiveEvent(caller, proactive).catch(() => ({ accepted: false }));
      if (res.accepted) triggered++;
    });
  }

  return { dispatched, triggered };
}

function daysBetweenIsoDates(todayIso: string, targetIso: string): number | null {
  const a = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${targetIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Deduplicated ticker-level cron sweep:
 * 1) Syncs upcoming earnings via Alpha Vantage EARNINGS_CALENDAR (12h cache, 1 CSV call)
 * 2) Refreshes technical indicators & live prices in `market_signal_cache` for watchlist ∪ held tickers
 * 3) Fans out swing signals, upcoming earnings previews (T-3d/T-1d/T-0d), and option expiries (DTE <= 14/7/3d)
 */
export async function dispatchMarketAndCalendarEvents(
  env: AnalysisEnv,
  now = new Date(),
): Promise<{
  tickersTracked: number;
  marketSignalsUpdated: number;
  earningsSynced: number;
  dispatched: number;
  triggered: number;
}> {
  if (!env.DB || !env.USER_AGENTS) {
    return { tickersTracked: 0, marketSignalsUpdated: 0, earningsSynced: 0, dispatched: 0, triggered: 0 };
  }
  const db = env.DB;
  const subscribers = await listSubscribers(db, { limit: 50 });
  if (!subscribers.length) {
    return { tickersTracked: 0, marketSignalsUpdated: 0, earningsSynced: 0, dispatched: 0, triggered: 0 };
  }

  const watchlists = await loadWatchlistsByUser(
    db,
    subscribers.map((s) => s.user_sub),
  );
  const allWatchedTickers = new Set<string>();
  for (const list of watchlists.values()) {
    for (const t of list) allWatchedTickers.add(t.toUpperCase());
  }

  const hasPortfolioSub = subscribers.some((s) => Boolean(s.has_portfolio_access));
  const portfolioDash = hasPortfolioSub
    ? await readPortfolioDashboard(env).then((r) => r.dashboard).catch(() => null)
    : null;
  const ownerHeldTickers = new Set<string>();
  if (portfolioDash?.snapshot) {
    for (const u of portfolioDash.snapshot.exposure.underlyingExposures) {
      ownerHeldTickers.add(u.ticker.toUpperCase());
      allWatchedTickers.add(u.ticker.toUpperCase());
    }
  }

  const trackedArray = [...allWatchedTickers];
  if (!trackedArray.length) {
    return { tickersTracked: 0, marketSignalsUpdated: 0, earningsSynced: 0, dispatched: 0, triggered: 0 };
  }

  const [calendarRes, signalRes] = await Promise.all([
    syncEarningsCalendarIfDue(env, trackedArray, fetch, now).catch(() => ({ ok: false, upserted: 0 })),
    refreshWatchedMarketSignals(db, trackedArray, { now }).catch(() => ({
      updated: 0,
      pricesByTicker: {} as Record<string, number>,
      signals: [],
    })),
  ]);

  const upcomingEarnings = await readUpcomingEarnings(db, trackedArray, 4, now).catch(() => []);
  const todayStr = now.toISOString().slice(0, 10);

  let dispatched = 0;
  let triggered = 0;

  await runInBatches(subscribers, FANOUT_CONCURRENCY, async (sub) => {
    const watchlist = watchlists.get(sub.user_sub) ?? [];
    const hasPortfolio = Boolean(sub.has_portfolio_access) && assertPortfolioOwnerAccess(env, sub.email).allowed;
    const userTickerSet = new Set(watchlist.map((t) => t.toUpperCase()));
    if (hasPortfolio) {
      for (const t of ownerHeldTickers) userTickerSet.add(t);
    }
    if (!userTickerSet.size) return;

    const stub = await getUserAgentStub(env, sub.user_sub);
    if (!stub) return;
    const caller: UserAgentCallerContext = {
      userId: sub.user_sub,
      email: sub.email,
      displayName: sub.display_name,
      watchlist,
      hasPortfolioAccess: hasPortfolio,
    };

    const relevantPrices: Record<string, number> = {};
    for (const t of userTickerSet) {
      const p = signalRes.pricesByTicker[t];
      if (typeof p === "number" && p > 0) relevantPrices[t] = p;
    }
    const relevantSignals = signalRes.signals.filter((sig) => userTickerSet.has(sig.ticker));

    if (Object.keys(relevantPrices).length > 0 || relevantSignals.length > 0) {
      dispatched += 1;
      const ev: UserProactiveEventInput = {
        kind: "market_signals_batch",
        eventKey: `mkt-batch:${todayStr}:${relevantSignals.map((s) => s.signalKey).join("|")}`,
        asOfDate: todayStr,
        pricesByTicker: relevantPrices,
        signals: relevantSignals,
      };
      const res = await stub.ingestProactiveEvent(caller, ev).catch(() => ({ accepted: false }));
      if (res.accepted) triggered += 1;
    }

    for (const earning of upcomingEarnings) {
      if (!userTickerSet.has(earning.ticker)) continue;
      const daysUntil = daysBetweenIsoDates(todayStr, earning.reportDate);
      if (daysUntil === null || (daysUntil !== 3 && daysUntil !== 1 && daysUntil !== 0)) continue;
      dispatched += 1;
      const ev: UserProactiveEventInput = {
        kind: "earnings_preview",
        eventKey: `earnings:${earning.ticker}:${earning.reportDate}:d${daysUntil}`,
        ticker: earning.ticker,
        reportDate: earning.reportDate,
        daysUntil,
        estimateEps: earning.estimateEps,
        currency: earning.currency,
      };
      const res = await stub.ingestProactiveEvent(caller, ev).catch(() => ({ accepted: false }));
      if (res.accepted) triggered += 1;
    }

    if (hasPortfolio && portfolioDash?.snapshot) {
      for (const pos of portfolioDash.snapshot.positions) {
        if (pos.assetType !== "option" || !pos.optionDetails?.expirationDate) continue;
        const daysToExpiry = daysBetweenIsoDates(todayStr, pos.optionDetails.expirationDate);
        if (daysToExpiry === null || (daysToExpiry !== 14 && daysToExpiry !== 7 && daysToExpiry !== 3)) continue;
        const underlying = (pos.optionDetails.underlyingTicker || pos.ticker).toUpperCase();
        const label = `${underlying} ${pos.optionDetails.expirationDate} ${pos.optionDetails.optionType ?? ""} ${pos.optionDetails.strikePrice ?? ""}`.trim();
        dispatched += 1;
        const ev: UserProactiveEventInput = {
          kind: "option_expiry",
          eventKey: `opt-exp:${pos.positionId}:${pos.optionDetails.expirationDate}:d${daysToExpiry}`,
          ticker: underlying,
          contractLabel: label,
          expirationDate: pos.optionDetails.expirationDate,
          daysToExpiry,
          notionalValue: pos.optionDetails.notionalValue,
          strikePrice: pos.optionDetails.strikePrice,
          optionType: pos.optionDetails.optionType,
        };
        const res = await stub.ingestProactiveEvent(caller, ev).catch(() => ({ accepted: false }));
        if (res.accepted) triggered += 1;
      }
    }
  });

  return {
    tickersTracked: trackedArray.length,
    marketSignalsUpdated: signalRes.updated,
    earningsSynced: calendarRes.upserted,
    dispatched,
    triggered,
  };
}
