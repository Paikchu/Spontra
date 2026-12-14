import { D1SecRepository, getPublicFilingPage } from "../../company/earnings/index.ts";
import { readValuationResponse } from "../../company/valuation/reader.ts";
import type { MacroSignal, MacroValuationPack, MacroYieldCurveAnalysis } from "../../market/macro/index.ts";
import { listPublicResearch } from "../../market/shared/index.ts";
import { assertPortfolioOwnerAccess, readPortfolioDashboard } from "../portfolio-risk/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { getUserAgentStub, type UserAgentNamespace, type UserAgentRpcStub } from "./binding.ts";
import type { UserProactiveEventInput } from "./contract.ts";
import type { UserAgentCallerContext } from "./durable-agent.ts";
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

/** Records an authenticated user as an active `UserAgent` subscriber for event-driven briefings. */
export async function registerUserAgentSubscriber(
  db: D1Database | undefined,
  caller: UserAgentCallerContext,
  nowIso = new Date().toISOString(),
): Promise<void> {
  if (!db || !caller.userId) return;
  await db
    .prepare(
      `INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_sub) DO UPDATE SET
         email = excluded.email,
         display_name = excluded.display_name,
         has_portfolio_access = excluded.has_portfolio_access,
         last_seen_at = excluded.last_seen_at`,
    )
    .bind(caller.userId, caller.email, caller.displayName, caller.hasPortfolioAccess ? 1 : 0, nowIso)
    .run()
    .catch(() => undefined);
}

async function loadWatchlistsByUser(db: D1Database, userSubs: readonly string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!userSubs.length) return map;
  const rows = await db
    .prepare("SELECT profile_id, ticker FROM app_profile_watchlist ORDER BY added_at DESC, ticker")
    .all<{ profile_id: string; ticker: string }>()
    .catch(() => ({ results: [] as Array<{ profile_id: string; ticker: string }> }));
  const allowed = new Set(userSubs);
  for (const row of rows.results) {
    if (!allowed.has(row.profile_id)) continue;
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

/**
 * Fans out a fresh portfolio cache sync to portfolio-enabled subscribers so each `UserAgent`
 * runs zero-LLM guardrail evaluation and emits proactive alerts only on real breaches or broker issues.
 */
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

/**
 * Fans out macro telemetry updates & high-priority macro risk signals (e.g., US Treasury yield curve
 * inversion, credit stress, Sahm Rule inflection, liquidity drain) to active `UserAgent` subscribers
 * in bounded concurrent batches. When notable signals exist, each user receives personalized portfolio
 * & valuation impact analysis plus macro guardrail checks; when no global alert fired, a lightweight
 * `macro_sync` event still evaluates each user's custom macro guardrails (zero LLM cost).
 */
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
  const topSignals = input.signals.slice(0, 2);
  if (!topSignals.length && !input.valuationPack) return { dispatched: 0, triggered: 0 };

  const subscribers = await listSubscribers(env.DB, { limit: 50 });
  if (!subscribers.length) return { dispatched: 0, triggered: 0 };
  const watchlists = await loadWatchlistsByUser(
    env.DB,
    subscribers.map((s) => s.user_sub),
  );

  const events: UserProactiveEventInput[] = topSignals.length
    ? topSignals.map((signal) => {
        const dedup = buildMacroSignalDedupKeys(signal, input.asOf);
        return {
          kind: "macro_signal",
          eventKey: dedup.eventKey,
          snapshotId: input.snapshotId,
          asOf: input.asOf,
          signal,
          yieldCurveAnalysis: input.yieldCurveAnalysis ?? null,
          valuationPack: input.valuationPack ?? null,
        };
      })
    : [
        {
          kind: "macro_sync",
          eventKey: `macro-sync:${input.snapshotId}`,
          snapshotId: input.snapshotId,
          asOf: input.asOf,
          valuationPack: input.valuationPack!,
        },
      ];

  let dispatched = 0;
  let triggered = 0;

  const lookupStub = input.resolveStub ?? ((userSub: string) => getUserAgentStub(env, userSub));
  for (const event of events) {
    await runInBatches(subscribers, FANOUT_CONCURRENCY, async (sub) => {
      const stub = await lookupStub(sub.user_sub);
      if (!stub) return;
      dispatched++;
      const hasPortfolio = Boolean(sub.has_portfolio_access) && assertPortfolioOwnerAccess(env, sub.email).allowed;
      const caller: UserAgentCallerContext = {
        userId: sub.user_sub,
        email: sub.email,
        displayName: sub.display_name,
        watchlist: watchlists.get(sub.user_sub) ?? [],
        hasPortfolioAccess: hasPortfolio,
      };
      const res = await stub.ingestProactiveEvent(caller, event).catch(() => ({ accepted: false }));
      if (res.accepted) triggered++;
    });
  }

  return { dispatched, triggered };
}

/**
 * Fans out newly published filing, valuation, or macro/market reports to active `UserAgent` subscribers
 * who watch or hold the affected ticker (or all active subscribers for market-wide reports).
 */
export async function dispatchPipelineEventsToUserAgents(
  env: AnalysisEnv,
  events: ReadonlyArray<{
    type: string;
    ticker: string;
    detail?: { form?: string; accession?: string } | null;
  }>,
): Promise<{ dispatched: number; triggered: number }> {
  if (!env.DB || !env.USER_AGENTS || !events.length) return { dispatched: 0, triggered: 0 };

  const relevant = events.filter(
    (e) => e.type === "report.published" || e.type === "valuation.published" || e.type === "macro.published",
  );
  if (!relevant.length) return { dispatched: 0, triggered: 0 };

  const subscribers = await listSubscribers(env.DB, { limit: 50 });
  if (!subscribers.length) return { dispatched: 0, triggered: 0 };

  const watchlists = await loadWatchlistsByUser(
    env.DB,
    subscribers.map((s) => s.user_sub),
  );

  // Load owner's held tickers once so portfolio holdings also receive filing/valuation briefings even if not starred.
  let ownerHeldTickers = new Set<string>();
  const portfolioDash = await readPortfolioDashboard(env)
    .then((r) => r.dashboard)
    .catch(() => null);
  if (portfolioDash?.snapshot) {
    ownerHeldTickers = new Set(
      portfolioDash.snapshot.exposure.underlyingExposures.map((u) => u.ticker.toUpperCase()),
    );
  }

  let dispatched = 0;
  let triggered = 0;
  let macroPublishedHandled = false;
  const repo = new D1SecRepository(env.DB);
  const nowIso = new Date().toISOString();

  for (const ev of relevant) {
    const ticker = ev.ticker?.trim().toUpperCase() || "";
    let proactive: UserProactiveEventInput | null = null;

    if (ev.type === "report.published" && ticker) {
      const page = await getPublicFilingPage(repo, ticker, null, "3", {
        showReports: true,
        includeReportBody: false,
      }).catch(() => null);
      const matched =
        (ev.detail?.accession
          ? page?.filings.find((f) => f.accessionNumber === ev.detail?.accession)
          : undefined) ?? page?.filings.find((f) => f.analysisStatus === "complete" || Boolean(f.summary));
      if (matched) {
        const headline =
          (matched.analysis as { headline?: string } | null)?.headline ||
          (matched.summary as { headline?: string } | null)?.headline ||
          `${matched.form} 深度分析已发布`;
        const summaryText =
          (matched.analysis as { summary?: string; verdict?: string } | null)?.summary ||
          (matched.summary as { summary?: string; overview?: string } | null)?.summary ||
          (matched.summary as { overview?: string } | null)?.overview ||
          `${ticker} 最新 ${matched.form}（报告期 ${matched.reportDate || matched.filingDate}）已完成机构级财报拆解。`;
        proactive = {
          kind: "filing_published",
          eventKey: `filing:${ticker}:${matched.accessionNumber}`,
          ticker,
          filingKey: matched.accessionNumber,
          accessionNumber: matched.accessionNumber,
          form: matched.form,
          title: headline,
          summary: summaryText,
          publishedAt: matched.filingDate || nowIso,
        };
      }
    } else if (ev.type === "valuation.published" && ticker) {
      const val = await readValuationResponse(env.DB, ticker).catch(() => null);
      const report = val?.report ?? null;
      const legacy = report as (Record<string, unknown> | null);
      if (report) {
        const asOf = String(report.researchAsOf ?? report.generatedAt ?? legacy?.asOf ?? nowIso);
        const headline = String(legacy?.headline ?? (report.verdict ? `${ticker} 估值结论：${report.verdict}` : "合理估值模型已更新"));
        const summary = String(report.sections?.summary ?? legacy?.summary ?? `${ticker} 站内合理估值区间与情景分析已更新。`);
        proactive = {
          kind: "valuation_published",
          eventKey: `valuation:${ticker}:${asOf.slice(0, 16)}`,
          ticker,
          title: headline.slice(0, 100),
          summary: summary.slice(0, 260),
          verdict: typeof report.verdict === "string" ? report.verdict : null,
          publishedAt: asOf,
        };
      }
    } else if (ev.type === "macro.published") {
      if (macroPublishedHandled) continue;
      macroPublishedHandled = true;
      const list = await listPublicResearch(
        { DB: env.DB, SEC_FILINGS: env.SEC_FILINGS },
        { type: "macro" },
      ).catch(() => null);
      const latest = list?.reports?.[0];
      if (latest) {
        proactive = {
          kind: "market_report_published",
          eventKey: `market:macro:${latest.reportId}:${latest.publishedAt ?? nowIso.slice(0, 10)}`,
          researchKind: "macro",
          reportId: latest.reportId,
          title: latest.title || "最新宏观研报已发布",
          summary: latest.summary || "站内宏观周期与估值锚定研报已更新。",
          publishedAt: latest.publishedAt || nowIso,
        };
      }
    }

    if (!proactive) continue;

    for (const sub of subscribers) {
      const watchlist = watchlists.get(sub.user_sub) ?? [];
      const hasPortfolio = Boolean(sub.has_portfolio_access) && assertPortfolioOwnerAccess(env, sub.email).allowed;
      const relevantToUser =
        proactive.kind === "market_report_published" ||
        watchlist.includes(ticker) ||
        (hasPortfolio && ownerHeldTickers.has(ticker));
      if (!relevantToUser) continue;

      const stub = await getUserAgentStub(env, sub.user_sub);
      if (!stub) continue;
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
    }
  }

  return { dispatched, triggered };
}
