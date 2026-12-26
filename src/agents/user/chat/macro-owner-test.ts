import { z } from "zod";
import type { AnalysisEnv } from "../../../operations.ts";
import type { MacroSignalCategory } from "../../../foundation/macro/index.ts";
import {
  computeExposureBreakdown, readPortfolioDashboard, type PortfolioDashboardResponse, type PortfolioPosition,
} from "../portfolio-risk/index.ts";
import { getUserAgentStub } from "./binding.ts";
import { loadPersonalizedMacroContext } from "./guardrails.ts";
import { companyPositions } from "./macro-company.ts";
import { buildPersonalizedMacroSignalDelivery } from "./macro-impact.ts";
import { sendMacroPush } from "./macro-push.ts";
import { enqueueReview, type MacroDraft, type ReviewCursor } from "./macro-review.ts";

export const OWNER_TEST_EVENT = "macro-owner-test:v1";
export type OwnerTestAction = "start" | "push" | "status" | { verifyOpenOnBuild: string };
type CheckStatus = { phase: string; reviewed?: number; pushState?: string; recovery?: boolean };

export async function saveOwnerCheck(env: AnalysisEnv, status: CheckStatus, action: "start" | "push" = "start") {
  const next = status.pushState === "sending" ? action : ["reviewing", "stalled"].includes(status.phase) ? "start" : "done";
  await env.DB!.prepare(`UPDATE macro_owner_check SET action=?, input_json=NULL, status_json=?, updated_at=?
    WHERE id=1 AND action=? AND (COALESCE(json_extract(status_json, '$.reviewed'), 0) <= ?
      OR (? = 1 AND json_extract(status_json, '$.pushState') = 'review_failed'))`)
    .bind(next, JSON.stringify(status), new Date().toISOString(), action, status.reviewed ?? Number.MAX_SAFE_INTEGER,
      status.recovery ? 1 : 0).run();
}

// The command is intentionally unavailable through both public and admin HTTP routes.
export async function runScheduledOwnerCheck(env: AnalysisEnv) {
  if (!env.DB || !env.USER_AGENTS) return;
  const request = await env.DB.prepare("SELECT action FROM macro_owner_check WHERE id=1 AND action IN ('start','push')")
    .first<{ action: "start" | "push" }>();
  if (!request) return;
  const userId = await resolveMacroOwner(env);
  const agent = userId && await getUserAgentStub(env, userId);
  const status = agent ? await agent.macroOwnerTest(request.action) : { phase: "owner_unavailable" };
  await saveOwnerCheck(env, status, request.action);
}

export async function resolveMacroOwner(env: AnalysisEnv): Promise<string | null> {
  const email = env.PORTFOLIO_OWNER_EMAIL?.trim().toLowerCase();
  if (!env.DB || !email) return null;
  const { results } = await env.DB.prepare(
    "SELECT user_sub, has_portfolio_access FROM user_agent_subscribers WHERE lower(trim(email)) = ? LIMIT 2",
  ).bind(email).all<{ user_sub: string; has_portfolio_access: number }>();
  return results.length === 1 && results[0]!.has_portfolio_access === 1 ? results[0]!.user_sub || null : null;
}

const usd = z.number().finite();
const trialInput = z.strictObject({
  asOf: z.iso.datetime({ offset: true }),
  netEquity: usd.positive(),
  cash: usd,
  positions: z.array(z.strictObject({
    ticker: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
    assetType: z.enum(["equity", "etf", "option"]),
    quantity: usd.refine((n) => n !== 0),
    price: usd.nonnegative(),
    value: usd,
    optionType: z.enum(["call", "put"]).optional(),
    strike: usd.positive().optional(),
    expiration: z.iso.date().optional(),
    multiplier: usd.positive().optional(),
  }).refine((p) => p.quantity * p.value >= 0 && (p.assetType === "option"
    ? Boolean(p.optionType && p.strike)
    : !(p.optionType || p.strike || p.expiration || p.multiplier)))).min(1).max(100),
});

// Never mutate the SnapTrade cache. Construct a new snapshot solely for the owner's test draft.
function independentPortfolio(dashboard: PortfolioDashboardResponse, raw: string):
  { phase: string } | { dashboard: PortfolioDashboardResponse; note: string } {
  const parsed = trialInput.safeParse(JSON.parse(raw));
  if (!parsed.success) return { phase: "invalid_input" } as const;
  const input = parsed.data;
  const snap = dashboard.snapshot;
  const connection = (id: string) => dashboard.connections.find((c) => c.connectionId === id);
  const broker = (id: string, name: string) => (name + " " + (connection(id)?.brokerageSlug ?? "")).toLowerCase().replace(/[^a-z]/g, "");
  const old = dashboard.accounts.find((a) => /interactivebrokers|ibkr/.test(broker(a.connectionId, a.brokerageName)));
  const schwab = dashboard.accounts.find((a) => broker(a.connectionId, a.brokerageName).includes("schwab"));
  if (!dashboard.configured || !snap || snap.status !== "ready" || snap.baseCurrency !== "USD"
    || dashboard.accounts.length !== 2 || !old || !schwab || old.accountId === schwab.accountId || old.isPaper
    || !(old.isStale || connection(old.connectionId)?.disabled)) return { phase: "account_mismatch" } as const;
  if (Date.parse(input.asOf) > Date.now() || (old.positionsAsOf && Date.parse(input.asOf) <= Date.parse(old.positionsAsOf))) {
    return { phase: "invalid_input_time" } as const;
  }
  const retained = snap.positions.filter((p) => p.accountId === schwab.accountId);
  if (schwab.isStale || schwab.isPaper || connection(schwab.connectionId)?.disabled
    || schwab.primaryCurrency !== "USD" || schwab.estimatedBaseNetValue == null || !Number.isFinite(schwab.estimatedBaseNetValue)
    || !retained.length || retained.some((p) => p.currency !== "USD") || schwab.cashBalances.some((c) => c.currency !== "USD")) {
    return { phase: "schwab_unavailable" } as const;
  }
  const netEquity = input.netEquity + schwab.estimatedBaseNetValue;
  const cashTotal = input.cash + schwab.cashBalances.reduce((sum, c) => sum + c.amount, 0);
  if (!(netEquity > 0) || !Number.isFinite(netEquity) || !Number.isFinite(cashTotal)) return { phase: "invalid_input" } as const;
  const prices = new Map(input.positions.filter((p) => p.assetType !== "option" && p.price > 0).map((p) => [p.ticker, p.price]));
  let strikeProxy = false;
  const replacement: PortfolioPosition[] = input.positions.map((p, i) => {
    const multiplier = p.multiplier ?? 100;
    if (p.optionType && !prices.has(p.ticker)) strikeProxy = true;
    const optionDetails = p.optionType ? {
      underlyingTicker: p.ticker, optionType: p.optionType, strikePrice: p.strike!, multiplier,
      expirationDate: p.expiration ?? "",
      notionalValue: p.quantity * multiplier * (prices.get(p.ticker) ?? p.strike!) * (p.optionType === "put" ? -1 : 1),
    } : null;
    return {
      positionId: "trial-" + i, accountId: old.accountId, accountName: "IBKR", brokerageName: "Interactive Brokers",
      ticker: p.ticker, displaySymbol: p.ticker, description: null, assetType: p.assetType, quantity: p.quantity,
      price: p.price, costBasis: null, marketValue: p.value, estimatedBaseMarketValue: p.value,
      unrealizedPnl: null, unrealizedPnlPct: null, weightPct: 100 * p.value / netEquity,
      currency: "USD", fxRateToBase: 1, sector: null, beta: null, cashEquivalent: false, optionDetails, researchLink: null,
    };
  });
  const positions = [...replacement, ...retained.map((p) => ({ ...p, weightPct: 100 * p.estimatedBaseMarketValue / netEquity }))];
  const exposure = computeExposureBreakdown({ positions, netEquity, cashTotal, baseCurrency: "USD" });
  const fresh = {
    ...old, isStale: false, positionsAsOf: input.asOf, balancesAsOf: input.asOf, primaryCurrency: "USD",
    positionsCount: replacement.length, estimatedBaseNetValue: input.netEquity, partialErrors: [],
    cashBalances: [{ currency: "USD", amount: input.cash }], marginLoans: null, buyingPower: null,
    allocationPct: null, reportedNetValue: { currency: "USD", amount: input.netEquity },
  };
  const merged: PortfolioDashboardResponse = {
    ...dashboard, accounts: [fresh, schwab],
    partialFailures: dashboard.partialFailures.filter((failure) => failure.accountId !== old.accountId),
    snapshot: { ...snap, positions, exposure, margin: null, stressTests: [], fxFallbackCurrencies: [] },
  };
  const stamp = (s: string) => new Date(s).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const schwabStamp = schwab.positionsAsOf ? "截至 " + stamp(schwab.positionsAsOf) : "拉取于 " + stamp(snap.asOf);
  const note = `本次测试单独采用 IBKR 只读数据（截至 ${stamp(input.asOf)}）和 Schwab 持仓（${schwabStamp}）。不估算跨账户保证金占用。`
    + (strikeProxy ? "缺少标的股价的期权，按行权价近似估计名义敞口。" : "");
  return { dashboard: merged, note };
}

type OwnerTrial = {
  review_id: string;
  started_at: string;
  macro_date: string;
  category: MacroSignalCategory;
  positions: number;
  companies: number;
  claimed: number;
  push_state: "pending" | "sending" | "waiting" | "sent" | "failed";
  result: string | null;
  opened_at: string | null;
};

function trial(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS user_macro_owner_test (
    k INTEGER PRIMARY KEY CHECK (k=1), review_id TEXT NOT NULL, started_at TEXT NOT NULL,
    macro_date TEXT NOT NULL, category TEXT NOT NULL, positions INTEGER NOT NULL, companies INTEGER NOT NULL,
    claimed INTEGER NOT NULL DEFAULT -1, push_state TEXT NOT NULL DEFAULT 'pending', result TEXT, opened_at TEXT
  )`);
  // Separate singleton so an already-deployed trial needs no destructive schema change.
  sql.exec(`CREATE TABLE IF NOT EXISTS user_macro_owner_recovery (
    k INTEGER PRIMARY KEY CHECK (k=1), review_id TEXT NOT NULL,
    briefing_id TEXT NOT NULL, thread_item_id TEXT NOT NULL
  )`);
  return sql.exec<OwnerTrial>("SELECT * FROM user_macro_owner_test WHERE k=1").toArray()[0];
}

// A paid request with an uncertain outcome must not be reissued after an eviction.
export function claimOwnerBatch(sql: SqlStorage, cursor: ReviewCursor) {
  return sql.exec(`UPDATE user_macro_owner_test SET claimed = ?
    WHERE review_id = ? AND claimed < ? RETURNING k`, cursor.offset, cursor.id, cursor.offset).toArray().length === 1;
}

export async function recordOwnerTestOpen(env: AnalysisEnv, sql: SqlStorage, now: string) {
  sql.exec("UPDATE user_macro_owner_test SET opened_at = COALESCE(opened_at, ?) WHERE k = 1", now);
  await env.DB!.prepare(`UPDATE macro_owner_check SET updated_at=?, status_json=json_set(status_json,'$.openedAt',?,'$.readAt',?)
    WHERE id=1 AND json_extract(status_json,'$.openedAt') IS NULL`).bind(now, now, now).run();
}

function publishedTest(sql: SqlStorage) {
  return sql.exec<{ briefing_id: string; thread_item_id: string; companies: string; read_at: string | null }>(`
    SELECT b.briefing_id, b.thread_item_id, b.read_at,
      json_extract(t.cards_json, '$[0].companyAnalysis.companies') AS companies
    FROM user_briefings b JOIN user_thread_items t ON t.item_id=b.thread_item_id
    WHERE b.event_key=? AND b.dismissed_at IS NULL AND t.role='assistant' AND t.origin='proactive_event'`, OWNER_TEST_EVENT).toArray()[0];
}

function recovery(sql: SqlStorage) {
  return sql.exec<{ review_id: string; briefing_id: string; thread_item_id: string }>(
    "SELECT review_id, briefing_id, thread_item_id FROM user_macro_owner_recovery WHERE k=1",
  ).toArray()[0];
}

function coverage(raw: string | null | undefined) {
  const companies = JSON.parse(raw || "[]");
  const failureCounts = { missingReport: 0, validation: 0, model: 0, other: 0 };
  let analyzed = 0;
  let unavailable = 0;
  for (const company of Array.isArray(companies) ? companies : []) {
    if (company?.status === "analyzed") { analyzed++; continue; }
    if (company?.status === "unavailable") unavailable++;
    // Legacy cards stored localized fallback text, not structured failure codes.
    const reason = company?.earnings ?? "";
    if (/^(暂时无法核实|没有与最新申报)/.test(reason)) failureCounts.missingReport++;
    else if (/^分析未通过/.test(reason)) failureCounts.validation++;
    else if (/^模型未能完成/.test(reason)) failureCounts.model++;
    else failureCounts.other++;
  }
  return { analyzed, unavailable, failureCounts, total: Array.isArray(companies) ? companies.length : 0 };
}

function recoverable(sql: SqlStorage, prior: OwnerTrial) {
  if (prior.push_state !== "waiting" || !prior.result || recovery(sql)) return null;
  const receipt = JSON.parse(prior.result);
  if (receipt?.accepted !== 0 || receipt.failed !== 0 || receipt.removed !== 0 || !(receipt.skipped > 0)) return null;
  const saved = publishedTest(sql);
  const counts = coverage(saved?.companies);
  return saved && prior.companies > 0 && counts.total === prior.companies && counts.unavailable === counts.total ? saved : null;
}

// Called inside the same SQL transaction that discards the completed schedule.
export function replaceOwnerTest(sql: SqlStorage, cursor: ReviewCursor, draft: MacroDraft, nextSeq: () => number) {
  const target = recovery(sql);
  const prior = publishedTest(sql);
  if (!target || target.review_id !== cursor.id || !prior || target.briefing_id !== prior.briefing_id
    || target.thread_item_id !== prior.thread_item_id || coverage(prior.companies).analyzed) return { accepted: false };
  // Existing iOS caches page by sequence but merge by item ID.
  sql.exec("UPDATE user_thread_items SET seq=?, bubbles_json=?, cards_json=? WHERE item_id=?",
    nextSeq(), JSON.stringify(draft.bubbles), JSON.stringify(draft.cards), target.thread_item_id);
  sql.exec("UPDATE user_briefings SET title=?, summary=? WHERE briefing_id=? AND event_key=?",
    draft.title.slice(0, 120), draft.summary.slice(0, 320), target.briefing_id, OWNER_TEST_EVENT);
  return { accepted: true, briefingId: target.briefing_id, threadItemId: target.thread_item_id };
}

export async function pushOwnerTest(env: AnalysisEnv, sql: SqlStorage, userId: string) {
  const saved = publishedTest(sql);
  if (!saved || (await resolveMacroOwner(env)) !== userId) return;
  if (sql.exec("SELECT 1 FROM user_macro_reviews WHERE event_key=?", OWNER_TEST_EVENT).toArray().length) return;
  if (!coverage(saved.companies).analyzed) {
    sql.exec("UPDATE user_macro_owner_test SET push_state='waiting', result=? WHERE k=1 AND push_state='pending'",
      JSON.stringify({ accepted: 0, skipped: 1, failed: 0, removed: 0 }));
    return;
  }
  // Consume the one send permission before I/O. Only a confirmed zero-attempt skip
  // (e.g. no token yet) reopens it. A timeout or lost receipt never does.
  const claimed = sql.exec<{ category: MacroSignalCategory }>(`UPDATE user_macro_owner_test SET push_state='sending'
    WHERE k=1 AND push_state IN ('pending','waiting') RETURNING category`).toArray()[0];
  if (!claimed) return;
  const result = await sendMacroPush(env, {
    userId, briefingId: saved.briefing_id, threadItemId: saved.thread_item_id, category: claimed.category, ownerTest: true,
  });
  const state = result.accepted ? "sent" : result.failed || result.removed ? "failed" : "waiting";
  sql.exec("UPDATE user_macro_owner_test SET push_state=?, result=? WHERE k=1", state, JSON.stringify(result));
}

// A separate, operator-armed receipt check for a new TestFlight build. It can
// only reuse a previously delivered analysis and cannot enqueue model work.
async function verifyOwnerOpen(
  env: AnalysisEnv, sql: SqlStorage, userId: string, build: string, authorized: () => boolean,
) {
  const db = env.DB!;
  if (!/^\d{1,10}$/.test(build)) return;
  const record = trial(sql);
  const saved = publishedTest(sql);
  if (!record || record.push_state !== "sent" || !saved || !coverage(saved.companies).analyzed) return;
  const claim = await db.prepare(`UPDATE macro_owner_check SET updated_at=?,
    status_json=json_set(status_json,'$.openCheck.state','sending')
    WHERE id=1 AND action='done' AND input_json IS NULL
      AND json_extract(status_json,'$.apns.accepted')=1
      AND json_extract(status_json,'$.openCheck.state')='armed'
      AND json_extract(status_json,'$.openCheck.build')=?
      AND julianday(json_extract(status_json,'$.startedAt')) >= julianday('now','-24 hours')
      AND (SELECT count(*) FROM macro_push_devices WHERE user_sub=? AND macro_enabled=1)=1
      AND EXISTS (SELECT 1 FROM macro_push_devices WHERE user_sub=? AND macro_enabled=1 AND environment='production')`)
    .bind(new Date().toISOString(), build, userId, userId).run();
  if (!claim.meta.changes || !authorized()) return;
  sql.exec("CREATE TABLE IF NOT EXISTS user_macro_open_check (k INTEGER PRIMARY KEY CHECK (k=1))");
  if (!sql.exec("INSERT OR IGNORE INTO user_macro_open_check VALUES (1) RETURNING k").toArray().length) return;
  const result = await sendMacroPush(env, {
    userId, briefingId: saved.briefing_id, threadItemId: saved.thread_item_id, category: record.category,
    ownerTest: true, verifyOpen: true,
  });
  const state = result.accepted === 1 ? "sent" : "failed";
  await db.prepare(`UPDATE macro_owner_check SET updated_at=?,
    status_json=json_set(status_json,'$.openCheck.state',?,'$.openCheck.apns',json(?))
    WHERE id=1 AND json_extract(status_json,'$.openCheck.state')='sending'`)
    .bind(new Date().toISOString(), state, JSON.stringify(result)).run();
}

export async function runOwnerTest(
  env: AnalysisEnv, storage: DurableObjectStorage, userId: string, action: OwnerTestAction,
  authorized: () => boolean, schedule: (cursor: ReviewCursor) => Promise<void>,
) {
  const sql = storage.sql;
  if (!authorized() || await resolveMacroOwner(env) !== userId || !authorized()) return { phase: "forbidden" };
  if (typeof action === "object") {
    await verifyOwnerOpen(env, sql, userId, action.verifyOpenOnBuild, authorized);
    return { phase: "checked" };
  }
  let record = trial(sql);
  const command = action === "start" && (!record || recoverable(sql, record))
    ? await env.DB!.prepare(`SELECT input_json, json_extract(status_json,'$.pushState') AS prior_state
        FROM macro_owner_check WHERE id=1 AND action='start'`)
      .first<{ input_json: string | null; prior_state: string | null }>()
    : null;
  const retry = command?.prior_state === "review_failed";
  if (command && (retry ? record && command.input_json : !record)) {
    if (!authorized()) return { phase: "forbidden" };
    if (env.SEC_AI_ENABLED === "false") return { phase: "analysis_disabled" };
    const context = await loadPersonalizedMacroContext(env.DB);
    const rank = { critical: 3, alert: 2, watch: 1, normal: 0 };
    const signal = context?.signals.slice().sort((a, b) => rank[b.severity] - rank[a.severity])[0];
    if (!signal) return { phase: "no_signal" };
    const { dashboard: stored } = await readPortfolioDashboard(env, { refreshIfStale: true });
    if (!authorized()) return { phase: "forbidden" };
    const local = command.input_json == null ? null : independentPortfolio(stored, command.input_json);
    if (local && "phase" in local) return { phase: local.phase };
    const dashboard = local?.dashboard ?? stored;
    const holdings = companyPositions(dashboard);
    if (!dashboard.snapshot || !holdings.length) return { phase: "portfolio_unavailable" };
    const positions = dashboard.snapshot.positions.filter((p) => !p.cashEquivalent && p.assetType !== "cash" && p.quantity).length;
    if (await resolveMacroOwner(env) !== userId || !authorized()) return { phase: "forbidden" };
    const delivery = buildPersonalizedMacroSignalDelivery({ signal, portfolioDashboard: dashboard, hasPortfolioAccess: true });
    if (local) {
      delivery.card.portfolioImpact = local.note + "\n" + delivery.card.portfolioImpact;
      delivery.card.suggestedFollowUps = delivery.card.suggestedFollowUps.filter((s) => !s.includes("保证金"));
    }
    const draft: MacroDraft = {
      eventKey: OWNER_TEST_EVENT, category: "macro_signal", severity: "info",
      title: "【测试】" + delivery.briefingTitle, summary: "【测试】" + delivery.briefingSummary,
      bubbles: delivery.bubbles.map((bubble) => ({ ...bubble, text: "【测试】" + bubble.text })),
      cards: [{ ...delivery.card, badge: "【测试】" + delivery.card.badge, title: "【测试】" + delivery.card.title }],
    };
    const asOf = new Date().toISOString();
    const cursor = storage.transactionSync(() => {
      const prior = trial(sql);
      const target = retry && prior ? recoverable(sql, prior) : null;
      if (retry ? !target : prior) return null;
      const next = enqueueReview(sql, { userId, asOf, draft, holdings });
      if (!next) return null;
      if (target) {
        sql.exec("INSERT INTO user_macro_owner_recovery VALUES (1,?,?,?)",
          next.id, target.briefing_id, target.thread_item_id);
        sql.exec(`UPDATE user_macro_owner_test SET review_id=?,started_at=?,macro_date=?,category=?,positions=?,
          companies=?,claimed=-1,push_state='pending',result=NULL WHERE k=1`,
          next.id, asOf, signal.asOf, signal.category, positions, holdings.length);
        return next;
      }
      sql.exec(`INSERT INTO user_macro_owner_test
        (k,review_id,started_at,macro_date,category,positions,companies) VALUES (1,?,?,?,?,?,?)`,
        next.id, asOf, signal.asOf, signal.category, positions, holdings.length);
      return next;
    });
    if (cursor) {
      if (local) await env.DB!.prepare("UPDATE macro_owner_check SET input_json=NULL WHERE id=1").run();
      await schedule(cursor);
    }
  } else if (action === "push" && record) {
    await pushOwnerTest(env, sql, userId);
  }
  const devices = await env.DB!.prepare("SELECT count(*) AS n FROM macro_push_devices WHERE user_sub=? AND macro_enabled=1")
    .bind(userId).first<{ n: number }>();
  record = trial(sql);
  if (!record) return { phase: "not_started", devices: devices?.n ?? 0 };
  const review = sql.exec<{ progress: number; companies: string; updated_at: string }>(`
    SELECT progress, updated_at, json_extract(payload, '$.companies') AS companies
    FROM user_macro_reviews WHERE id=?`, record.review_id).toArray()[0];
  const published = review ? null : publishedTest(sql);
  const stalled = review && Date.now() - Date.parse(review.updated_at) > 3 * 60_000;
  if (action === "start" && stalled) {
    await schedule({ id: record.review_id, offset: review.progress });
  }
  const reviewed = published ? record.companies : review?.progress ?? 0;
  const { analyzed, failureCounts } = coverage(published?.companies ?? review?.companies);
  return {
    phase: published ? "completed" : !review ? "discarded" : stalled ? "stalled" : "reviewing",
    startedAt: record.started_at, macroDate: record.macro_date, category: record.category,
    positions: record.positions, companies: record.companies, reviewed, analyzed, failed: reviewed - analyzed,
    failureCounts, recovery: Boolean(recovery(sql)),
    devices: devices?.n ?? 0, pushState: published && !analyzed ? "review_failed" : record.push_state,
    apns: record.result ? JSON.parse(record.result) as Awaited<ReturnType<typeof sendMacroPush>> : null,
    openedAt: record.opened_at, readAt: published?.read_at ?? null,
  };
}
