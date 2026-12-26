import assert from "node:assert/strict";
import test from "node:test";
import type { SnapTradePersonalSdk } from "../../../foundation/brokerage/index.ts";
import {
  computePortfolioDashboardEtag,
  PORTFOLIO_CACHE_FRESH_TTL_MS,
  readPortfolioDashboard,
  refreshPortfolioCacheIfDue,
} from "./service.ts";
import { OWNER_PORTFOLIO_KEY, savePortfolioDiagnosis } from "./store.ts";

type CacheRow = {
  portfolio_key: string;
  schema_version: string;
  payload_json: string;
  payload_hash: string;
  retrieved_at: string;
  synced_at: string;
  expires_at: string;
  accounts_count: number;
  positions_count: number;
  partial_failures_count: number;
  sync_in_progress_until: string | null;
  last_sync_attempt_at: string | null;
  last_sync_error: string | null;
  updated_at: string;
};

type DiagnosisRow = {
  diagnosis_id: string;
  portfolio_key: string;
  as_of: string;
  model: string;
  provider: string;
  risk_rating: "low" | "moderate" | "elevated" | "high";
  headline: string;
  payload_json: string;
  created_at: string;
};

function createMockPortfolioDb(): {
  db: D1Database;
  cacheRows: Map<string, CacheRow>;
  diagnosisRows: DiagnosisRow[];
} {
  const cacheRows = new Map<string, CacheRow>();
  const diagnosisRows: DiagnosisRow[] = [];

  const executeStatement = async (sql: string, params: unknown[]) => {
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (normalized.startsWith("SELECT") && normalized.includes("FROM portfolio_cache")) {
      const key = String(params[0] ?? "");
      const row = cacheRows.get(key);
      return { results: row ? [row] : [], meta: { changes: 0 } };
    }

    if (normalized.startsWith("INSERT INTO portfolio_cache")) {
      const [
        portfolioKey,
        schemaVersion,
        payloadJson,
        payloadHash,
        retrievedAt,
        syncedAt,
        expiresAt,
        accountsCount,
        positionsCount,
        partialFailuresCount,
        lastSyncAttemptAt,
        updatedAt,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        number,
        number,
        number,
        string,
        string,
      ];
      cacheRows.set(portfolioKey, {
        portfolio_key: portfolioKey,
        schema_version: schemaVersion,
        payload_json: payloadJson,
        payload_hash: payloadHash,
        retrieved_at: retrievedAt,
        synced_at: syncedAt,
        expires_at: expiresAt,
        accounts_count: accountsCount,
        positions_count: positionsCount,
        partial_failures_count: partialFailuresCount,
        sync_in_progress_until: null,
        last_sync_attempt_at: lastSyncAttemptAt,
        last_sync_error: null,
        updated_at: updatedAt,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (normalized.startsWith("UPDATE portfolio_cache SET sync_in_progress_until = NULL")) {
      const [attemptAt, syncError, updatedAt, key] = params as [string, string, string, string];
      const existing = cacheRows.get(key);
      if (!existing) return { results: [], meta: { changes: 0 } };
      existing.sync_in_progress_until = null;
      existing.last_sync_attempt_at = attemptAt;
      existing.last_sync_error = syncError;
      existing.updated_at = updatedAt;
      return { results: [], meta: { changes: 1 } };
    }

    if (normalized.startsWith("UPDATE portfolio_cache SET sync_in_progress_until = ?")) {
      const [leaseUntil, attemptAt, updatedAt, key, nowIso] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      const existing = cacheRows.get(key);
      if (!existing) return { results: [], meta: { changes: 0 } };
      if (existing.sync_in_progress_until && existing.sync_in_progress_until > nowIso) {
        return { results: [], meta: { changes: 0 } };
      }
      existing.sync_in_progress_until = leaseUntil;
      existing.last_sync_attempt_at = attemptAt;
      existing.updated_at = updatedAt;
      return { results: [], meta: { changes: 1 } };
    }

    if (normalized.startsWith("INSERT INTO portfolio_diagnoses")) {
      const [
        diagnosisId,
        portfolioKey,
        asOf,
        model,
        provider,
        riskRating,
        headline,
        payloadJson,
        createdAt,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        DiagnosisRow["risk_rating"],
        string,
        string,
        string,
      ];
      diagnosisRows.push({
        diagnosis_id: diagnosisId,
        portfolio_key: portfolioKey,
        as_of: asOf,
        model,
        provider,
        risk_rating: riskRating,
        headline,
        payload_json: payloadJson,
        created_at: createdAt,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (normalized.includes("FROM portfolio_diagnoses") && normalized.includes("diagnosis_id = ?")) {
      const [key, diagId] = params as [string, string];
      const match = diagnosisRows.find((r) => r.portfolio_key === key && r.diagnosis_id === diagId);
      return { results: match ? [{ payload_json: match.payload_json }] : [], meta: { changes: 0 } };
    }

    if (normalized.includes("FROM portfolio_diagnoses") && normalized.includes("LIMIT 1")) {
      const key = String(params[0] ?? "");
      const sorted = diagnosisRows
        .filter((r) => r.portfolio_key === key)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { results: sorted[0] ? [{ payload_json: sorted[0].payload_json }] : [], meta: { changes: 0 } };
    }

    if (normalized.includes("FROM portfolio_diagnoses") && normalized.includes("LIMIT ?")) {
      const [key, limit] = params as [string, number];
      const sorted = diagnosisRows
        .filter((r) => r.portfolio_key === key)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
      return { results: sorted, meta: { changes: 0 } };
    }

    return { results: [], meta: { changes: 0 } };
  };

  type Prepared = {
    __sql: string;
    __params: unknown[];
    bind: (...args: unknown[]) => Prepared;
    first: <T = unknown>() => Promise<T | null>;
    all: <T = unknown>() => Promise<{ results: T[] }>;
    run: () => Promise<{ meta: { changes: number } }>;
  };

  const makeStmt = (sql: string, params: unknown[] = []): Prepared => ({
    __sql: sql,
    __params: params,
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T = unknown>() => {
      const res = await executeStatement(sql, params);
      return (res.results[0] ?? null) as T | null;
    },
    all: async <T = unknown>() => {
      const res = await executeStatement(sql, params);
      return { results: res.results as T[] };
    },
    run: async () => {
      const res = await executeStatement(sql, params);
      return { meta: res.meta };
    },
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Prepared[]) => {
      const out = [];
      for (const s of stmts) {
        const res = await executeStatement(s.__sql, s.__params);
        out.push({ results: res.results, success: true, meta: res.meta });
      }
      return out;
    },
    exec: async () => ({ count: 0, duration: 0 }),
    dump: async () => new ArrayBuffer(0),
    withSession: () => db,
  } as unknown as D1Database;

  return { db, cacheRows, diagnosisRows };
}

function createFakeSdk(options: {
  priceProvider?: () => string;
  positionCurrency?: string;
  failAccounts?: boolean;
  emptyAccounts?: boolean;
  onCall?: () => void;
} = {}): SnapTradePersonalSdk {
  const priceProvider = options.priceProvider ?? (() => "150");
  return {
    connections: {
      async listBrokerageAuthorizations() {
        options.onCall?.();
        return {
          data: [
            {
              id: "conn-1",
              brokerage: { slug: "IBKR", name: "Interactive Brokers", display_name: "IBKR" },
              type: "read",
              disabled: false,
            },
          ],
        };
      },
    },
    accountInformation: {
      async listAllUserAccounts() {
        if (options.failAccounts) {
          throw new Error("Upstream brokerage timeout");
        }
        if (options.emptyAccounts) {
          return { data: { results: [] } };
        }
        return {
          data: {
            results: [
              {
                kind: "investment",
                id: "acct-1",
                connection_id: "conn-1",
                display_name: "IBKR Main",
                masked_account_number: "****8888",
                is_paper: false,
                sync_status: {
                  transactions: { initial_sync_completed: true },
                  holdings: { initial_sync_completed: true },
                },
              } as never,
            ],
          },
        };
      },
      async getAccountBalancesV2({ accountId }) {
        return {
          data: {
            account_id: accountId,
            cash_or_margin: "margin",
            net_value: { amount: "25000.00", currency: "USD" },
            cash: [{ currency: "USD", amount: "10000.00" }],
            buying_power: null,
            margin: null,
            data_freshness: { as_of: "2026-12-10T08:00:00Z" },
          },
        };
      },
      async getAllAccountPositions() {
        return {
          data: {
            results: [
              {
                instrument: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
                units: "100",
                price: priceProvider(),
                cost_basis: "100",
                currency: options.positionCurrency ?? "USD",
              },
            ],
            data_freshness: { as_of: "2026-12-10T08:00:00Z" },
          },
        };
      },
      async getAllAccountRecentOrders() {
        return { data: { results: [], data_freshness: { as_of: "2026-12-10T08:00:00Z" } } };
      },
      async getAccountTransactions() {
        return { data: { data: [], pagination: { offset: 0, limit: 50, total: 0 } } };
      },
    },
  };
}

const fakeFetcher: typeof fetch = async () =>
  new Response(JSON.stringify({ chart: { result: [] } }), { status: 200 });

test("portfolio FX provenance survives cache reads and clears on valid quotes even at parity", async () => {
  const { db, cacheRows } = createMockPortfolioDb();
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };
  const now = new Date("2026-12-10T10:00:00Z");
  const sdk = createFakeSdk({ positionCurrency: "cad" });
  const balances = sdk.accountInformation.getAccountBalancesV2;
  sdk.accountInformation.getAccountBalancesV2 = async (params) => {
    const result = await balances(params);
    result.data.cash = [
      { currency: "USD", amount: "10000" },
      { currency: "CAD", amount: "100" },
      { currency: "KRW", amount: "500" },
      { currency: "EUR", amount: "200" },
    ];
    return result;
  };
  let recovered = false;
  const fetcher: typeof fetch = async (url) => {
    const pair = decodeURIComponent(String(url));
    if (!recovered && pair.includes("CADUSD=X")) throw new Error("FX timeout");
    if (!recovered && pair.includes("KRWUSD=X")) return new Response(null, { status: 503 });
    const rate = pair.includes("CADUSD=X") ? 0.72 : 1;
    return Response.json({ chart: { result: [{ timestamp: [1700000000], indicators: { quote: [{ close: [rate] }] } }] } });
  };
  const first = await readPortfolioDashboard(env, { sdk, fetcher, now });
  assert.deepEqual(first.dashboard.snapshot?.fxFallbackCurrencies, ["CAD", "KRW"]);
  assert.equal(first.dashboard.snapshot?.positions[0]?.fxRateToBase, 0.72);
  assert.equal(first.dashboard.snapshot?.exposure.cashTotal, 10772);
  recovered = true;
  const cached = await readPortfolioDashboard(env, { sdk, fetcher, now });
  assert.equal(cached.dashboard.cache?.source, "cache");
  assert.deepEqual(cached.dashboard.snapshot?.fxFallbackCurrencies, ["CAD", "KRW"]);
  const row = cacheRows.get(OWNER_PORTFOLIO_KEY)!;
  const legacy = JSON.parse(row.payload_json);
  delete legacy.snapshot.fxFallbackCurrencies;
  row.payload_json = JSON.stringify(legacy);
  const old = await readPortfolioDashboard(env, { sdk, fetcher, now });
  assert.equal(old.dashboard.cache?.source, "cache");
  assert.equal(old.dashboard.snapshot?.fxFallbackCurrencies, undefined);

  const fresh = await readPortfolioDashboard(env, { sdk, fetcher, now, forceRefresh: true });
  assert.deepEqual(fresh.dashboard.snapshot?.fxFallbackCurrencies, []);
  assert.equal(fresh.dashboard.snapshot?.positions[0]?.fxRateToBase, 0.72);
  assert.equal(fresh.dashboard.snapshot?.exposure.cashTotal, 10772);
  assert.notEqual(fresh.etag, first.etag);
});

test("FX provenance includes unrequested account net value and margin currencies", async () => {
  const env = { SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };
  const sdk = createFakeSdk();
  const accounts = sdk.accountInformation.listAllUserAccounts;
  sdk.accountInformation.listAllUserAccounts = async () => {
    const result = await accounts();
    Object.assign(result.data.results[0]!, { net_value: { amount: "32000", currency: "JPY" } });
    return result;
  };
  const balances = sdk.accountInformation.getAccountBalancesV2;
  sdk.accountInformation.getAccountBalancesV2 = async (params) => {
    const result = await balances(params);
    result.data.net_value = null as never;
    result.data.margin = { loan_balances: [{ currency: "CHF", amount: "2000" }] };
    return result;
  };
  const { dashboard } = await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher });
  assert.deepEqual(dashboard.snapshot?.fxFallbackCurrencies, ["CHF", "JPY"]);
  assert.equal(dashboard.snapshot?.exposure.netEquity, 32000);
  assert.equal(dashboard.snapshot?.margin?.marginDebt, 2000);
});

test("cold miss populates D1 cache and subsequent reads within TTL hit cache with dynamic diagnosis merge", async () => {
  const { db } = createMockPortfolioDb();
  let sdkCalls = 0;
  const sdk = createFakeSdk({ onCall: () => { sdkCalls += 1; } });
  const env = {
    DB: db,
    SNAPTRADE_CLIENT_ID: "cid",
    SNAPTRADE_CONSUMER_KEY: "ckey",
  };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  const first = await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });
  assert.equal(sdkCalls, 1);
  assert.equal(first.dashboard.cache?.source, "live");
  assert.equal(first.dashboard.cache?.stale, false);
  assert.equal(first.dashboard.snapshot?.positions[0]?.price, 150);
  assert.deepEqual(first.dashboard.snapshot?.fxFallbackCurrencies, []);

  await savePortfolioDiagnosis(
    db,
    {
      diagnosisId: "diag-1",
      asOf: t0.toISOString(),
      createdAt: "2026-12-10T10:00:30.000Z",
      model: "deepseek-flash",
      provider: "deepseek",
      riskRating: "moderate",
      headline: "Dynamic Diagnosis Headline",
      summary: "Summary",
      topRisks: [],
      concentrationFindings: [],
      optionAndMarginReview: "",
      valuationAlignmentNotes: "",
      suggestedActions: [],
    },
    OWNER_PORTFOLIO_KEY,
  );

  const t1 = new Date("2026-12-10T10:02:00.000Z");
  const second = await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t1 });
  assert.equal(sdkCalls, 1, "cache hit must not call SnapTrade");
  assert.equal(second.dashboard.cache?.source, "cache");
  assert.equal(second.dashboard.cache?.stale, false);
  assert.equal(second.dashboard.cache?.ageSeconds, 120);
  assert.equal(second.dashboard.diagnosis?.diagnosisId, "diag-1");
  assert.equal(second.dashboard.diagnosisHistory.length, 1);
  assert.notEqual(second.etag, first.etag, "ETag must reflect newly added diagnosis");
});

test("switching diagnosisId reads from D1 cache without calling SnapTrade", async () => {
  const { db } = createMockPortfolioDb();
  let sdkCalls = 0;
  const sdk = createFakeSdk({ onCall: () => { sdkCalls += 1; } });
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  await savePortfolioDiagnosis(
    db,
    {
      diagnosisId: "diag-old",
      asOf: "2026-12-09T10:00:00.000Z",
      createdAt: "2026-12-09T10:00:00.000Z",
      model: "deepseek-flash",
      provider: "deepseek",
      riskRating: "low",
      headline: "Older Diagnosis",
      summary: "Old summary",
      topRisks: [],
      concentrationFindings: [],
      optionAndMarginReview: "",
      valuationAlignmentNotes: "",
      suggestedActions: [],
    },
    OWNER_PORTFOLIO_KEY,
  );
  await savePortfolioDiagnosis(
    db,
    {
      diagnosisId: "diag-new",
      asOf: "2026-12-10T10:00:00.000Z",
      createdAt: "2026-12-10T10:00:00.000Z",
      model: "deepseek-flash",
      provider: "deepseek",
      riskRating: "high",
      headline: "Newer Diagnosis",
      summary: "New summary",
      topRisks: [],
      concentrationFindings: [],
      optionAndMarginReview: "",
      valuationAlignmentNotes: "",
      suggestedActions: [],
    },
    OWNER_PORTFOLIO_KEY,
  );

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });
  assert.equal(sdkCalls, 1);

  const switched = await readPortfolioDashboard(env, {
    diagnosisId: "diag-old",
    sdk,
    fetcher: fakeFetcher,
    now: new Date("2026-12-10T10:01:00.000Z"),
  });
  assert.equal(sdkCalls, 1);
  assert.equal(switched.dashboard.diagnosis?.diagnosisId, "diag-old");
  assert.equal(switched.dashboard.diagnosisHistory.length, 2);
});

test("stale cache triggers SWR background refresh once with single-flight lease and updates cache", async () => {
  const { db } = createMockPortfolioDb();
  let sdkCalls = 0;
  let currentPrice = "150";
  const sdk = createFakeSdk({
    priceProvider: () => currentPrice,
    onCall: () => { sdkCalls += 1; },
  });
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });
  assert.equal(sdkCalls, 1);

  currentPrice = "165";
  const backgroundTasks: Promise<unknown>[] = [];
  const tStale = new Date(t0.getTime() + PORTFOLIO_CACHE_FRESH_TTL_MS + 10_000);

  const staleRead1 = await readPortfolioDashboard(env, {
    sdk,
    fetcher: fakeFetcher,
    now: tStale,
    waitUntil: (p) => { backgroundTasks.push(p); },
  });
  assert.equal(staleRead1.dashboard.cache?.source, "stale-cache");
  assert.equal(staleRead1.dashboard.cache?.stale, true);
  assert.equal(staleRead1.dashboard.cache?.refreshing, true);
  assert.equal(staleRead1.dashboard.snapshot?.positions[0]?.price, 150);
  assert.equal(backgroundTasks.length, 1);

  const staleRead2 = await readPortfolioDashboard(env, {
    sdk,
    fetcher: fakeFetcher,
    now: new Date(tStale.getTime() + 1_000),
    waitUntil: (p) => { backgroundTasks.push(p); },
  });
  assert.equal(staleRead2.dashboard.cache?.refreshing, true);
  assert.equal(backgroundTasks.length, 1, "single-flight lease prevents duplicate background sync");

  await Promise.all(backgroundTasks);
  assert.equal(sdkCalls, 2);

  const afterSwr = await readPortfolioDashboard(env, {
    sdk,
    fetcher: fakeFetcher,
    now: new Date(),
  });
  assert.equal(sdkCalls, 2);
  assert.equal(afterSwr.dashboard.cache?.source, "cache");
  assert.equal(afterSwr.dashboard.cache?.refreshing, false);
  assert.equal(afterSwr.dashboard.snapshot?.positions[0]?.price, 165);
});

test("stale-if-error preserves non-empty cached positions when forceRefresh fails catastrophically", async () => {
  const { db } = createMockPortfolioDb();
  let failAccounts = false;
  const sdk = createFakeSdk({ failAccounts: false });
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });

  failAccounts = true;
  const failingSdk = createFakeSdk({ failAccounts });
  const forced = await readPortfolioDashboard(env, {
    forceRefresh: true,
    sdk: failingSdk,
    fetcher: fakeFetcher,
    now: new Date("2026-12-10T10:03:00.000Z"),
  });

  assert.equal(forced.dashboard.cache?.source, "stale-cache");
  assert.equal(forced.dashboard.cache?.stale, true);
  assert.equal(forced.dashboard.accounts.length, 1);
  assert.equal(forced.dashboard.snapshot?.positions.length, 1);
  assert.ok(forced.dashboard.cache?.lastSyncError?.includes("Upstream brokerage timeout"));
});

test("forceRefresh bypasses fresh D1 cache and updates stored data", async () => {
  const { db } = createMockPortfolioDb();
  let price = "150";
  let sdkCalls = 0;
  const sdk = createFakeSdk({
    priceProvider: () => price,
    onCall: () => { sdkCalls += 1; },
  });
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });
  assert.equal(sdkCalls, 1);

  price = "172";
  const forced = await readPortfolioDashboard(env, {
    forceRefresh: true,
    sdk,
    fetcher: fakeFetcher,
    now: new Date("2026-12-10T10:01:00.000Z"),
  });
  assert.equal(sdkCalls, 2);
  assert.equal(forced.dashboard.cache?.source, "live");
  assert.equal(forced.dashboard.snapshot?.positions[0]?.price, 172);
});

test("refreshPortfolioCacheIfDue skips when unconfigured or fresh, and refreshes when due", async () => {
  const { db } = createMockPortfolioDb();
  assert.deepEqual(await refreshPortfolioCacheIfDue({ DB: db }), { status: "skipped", reason: "unconfigured" });

  let sdkCalls = 0;
  const sdk = createFakeSdk({ onCall: () => { sdkCalls += 1; } });
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  const cold = await refreshPortfolioCacheIfDue(env, { now: t0, sdk, fetcher: fakeFetcher });
  assert.equal(cold.status, "refreshed");
  assert.equal(cold.accountsCount, 1);
  assert.equal(cold.positionsCount, 1);
  assert.equal(sdkCalls, 1);

  const tooSoon = await refreshPortfolioCacheIfDue(env, {
    now: new Date("2026-12-10T10:05:00.000Z"),
    sdk,
    fetcher: fakeFetcher,
  });
  assert.equal(tooSoon.status, "skipped");
  assert.equal(tooSoon.reason, "fresh");
  assert.equal(sdkCalls, 1);

  const dueAgain = await refreshPortfolioCacheIfDue(env, {
    now: new Date("2026-12-10T10:16:00.000Z"),
    sdk,
    fetcher: fakeFetcher,
  });
  assert.equal(dueAgain.status, "refreshed");
  assert.equal(sdkCalls, 2);
});

test("a fresh pre-upgrade cache is refreshed once to associate it with the configured news owner", async () => {
  const { db } = createMockPortfolioDb();
  const options = { now: new Date("2026-12-10T10:00:00.000Z"), sdk: createFakeSdk(), fetcher: fakeFetcher };
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };
  assert.equal((await refreshPortfolioCacheIfDue(env, options)).status, "refreshed");
  const owner = { ...env, PORTFOLIO_OWNER_EMAIL: "owner@example.org" };
  assert.equal((await refreshPortfolioCacheIfDue(owner, options)).status, "refreshed");
  assert.equal((await refreshPortfolioCacheIfDue(owner, options)).reason, "fresh");
});

test("computePortfolioDashboardEtag ignores volatile cache metadata like ageSeconds, stale, and refreshing", async () => {
  const { db } = createMockPortfolioDb();
  const sdk = createFakeSdk();
  const env = { DB: db, SNAPTRADE_CLIENT_ID: "cid", SNAPTRADE_CONSUMER_KEY: "ckey" };

  const t0 = new Date("2026-12-10T10:00:00.000Z");
  const res1 = await readPortfolioDashboard(env, { sdk, fetcher: fakeFetcher, now: t0 });
  const res2 = await readPortfolioDashboard(env, {
    sdk,
    fetcher: fakeFetcher,
    now: new Date("2026-12-10T10:03:30.000Z"),
  });

  assert.notEqual(res1.dashboard.cache?.ageSeconds, res2.dashboard.cache?.ageSeconds);
  assert.equal(res1.etag, res2.etag);

  const mutated = structuredClone(res2.dashboard);
  mutated.cache!.stale = true;
  mutated.cache!.refreshing = true;
  mutated.cache!.ageSeconds = 999;
  const recomputed = await computePortfolioDashboardEtag(mutated, "other-hash");
  assert.notEqual(recomputed, res2.etag);
});
