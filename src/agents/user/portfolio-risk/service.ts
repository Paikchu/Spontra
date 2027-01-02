import {
  fetchPersonalPortfolio,
  resolveSnapTradePersonalConfig,
  type SnapTradePersonalSdk,
} from "../../../foundation/brokerage/index.ts";
import { securities } from "../../../lib/catalog/issuer-directory.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  PORTFOLIO_CACHE_SCHEMA_VERSION,
  type PortfolioAiDiagnosis,
  type PortfolioCachedPayload,
  type PortfolioCacheMetadata,
  type PortfolioDashboardResponse,
  type PortfolioDiagnosisSummary,
  type PortfolioMarketContext,
  type PortfolioPartialFailure,
} from "./contract.ts";
import { computePortfolioMacroStressTests, isEtfDescription, normalizePersonalPortfolio, normalizeSymbolTicker } from "./engine.ts";
import {
  loadPortfolioTickerEnrichments,
  readPortfolioMarketContext,
  resolveFxRatesToBase,
  resolvePortfolioDailyQuotes,
} from "./enrichment.ts";
import {
  listPortfolioDiagnosisHistory,
  OWNER_PORTFOLIO_KEY,
  readPortfolioCache,
  readPortfolioReadBundle,
  recordPortfolioSyncError,
  savePortfolioCache,
  savePortfolioDiagnosis,
  tryClaimPortfolioSyncLease,
  type PortfolioCacheRecord,
} from "./store.ts";

export type PortfolioRuntimeEnv = {
  DB?: D1Database;
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  AI_TOOL_SETTINGS?: string;
  AI_PROVIDERS?: string;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
};

export type ReadPortfolioDashboardOptions = {
  diagnosisId?: string;
  forceRefresh?: boolean;
  refreshIfStale?: boolean;
  waitUntil?: (promise: Promise<unknown>) => void;
  sdk?: SnapTradePersonalSdk;
  fetcher?: typeof fetch;
  now?: Date;
};

export type PortfolioCronRefreshResult = {
  status: "skipped" | "refreshed" | "preserved" | "error";
  reason?: string;
  ageSeconds?: number;
  accountsCount?: number;
  positionsCount?: number;
  partialFailuresCount?: number;
  payloadHash?: string;
  syncedAt?: string;
  error?: string;
};

export const PORTFOLIO_CACHE_FRESH_TTL_MS = 5 * 60_000;
export const PORTFOLIO_CACHE_EMPTY_TTL_MS = 60_000;
export const PORTFOLIO_CACHE_PARTIAL_FAILURE_TTL_MS = 60_000;
export const PORTFOLIO_SYNC_LEASE_MS = 45_000;
export const PORTFOLIO_CRON_MIN_INTERVAL_MS = 15 * 60_000;

const BASE_CURRENCY = "USD";
const UNCONFIGURED_FX_NOTE = "总览敞口与风控按参考汇率折算为 USD，账户与持仓保留券商原币种。";
const LIVE_FX_NOTE = "跨币种组合汇总按 Yahoo 参考汇率折算为 USD 估算值；单账户余额与持仓保持券商原币种。";

function extractSymbolsAndCurrencies(
  fetched: Awaited<ReturnType<typeof fetchPersonalPortfolio>>,
  baseCurrency: string,
): { currencies: string[]; tickers: string[] } {
  const currencies = new Set<string>([baseCurrency]);
  const tickers = new Set<string>();
  for (const bundle of fetched.accounts) {
    if (bundle.balances?.net_value?.currency) currencies.add(bundle.balances.net_value.currency);
    for (const c of bundle.balances?.cash ?? []) {
      if (c.currency) currencies.add(c.currency);
    }
    for (const bp of bundle.balances?.buying_power ?? []) {
      if (bp.currency) currencies.add(bp.currency);
    }
    for (const pos of bundle.positions) {
      if (pos.currency) currencies.add(pos.currency);
      const inst = pos.instrument as unknown as Record<string, unknown>;
      if (typeof inst.currency === "string" && inst.currency) {
        currencies.add(inst.currency);
      }
      const underlying = inst.underlying && typeof inst.underlying === "object"
        ? (inst.underlying as Record<string, unknown>)
        : null;
      if (underlying) {
        const sym = typeof underlying.raw_symbol === "string"
          ? underlying.raw_symbol
          : typeof underlying.symbol === "string"
            ? underlying.symbol
            : null;
        if (sym) tickers.add(sym);
      } else if (typeof inst.raw_symbol === "string" && inst.raw_symbol) {
        tickers.add(inst.raw_symbol);
      } else if (typeof inst.symbol === "string" && inst.symbol) {
        tickers.add(inst.symbol);
      }
    }
  }
  return { currencies: [...currencies], tickers: [...tickers] };
}

export function assertPortfolioOwnerAccess(
  env: PortfolioRuntimeEnv,
  callerEmail: string,
): { allowed: true } | { allowed: false; reason: string } {
  const normalizedCaller = callerEmail.trim().toLowerCase();
  if (!normalizedCaller) {
    return { allowed: false, reason: "Missing email identity" };
  }
  const configuredOwner = (env.PORTFOLIO_OWNER_EMAIL || "").trim().toLowerCase();
  if (!configuredOwner) {
    return { allowed: false, reason: "Portfolio owner is not configured" };
  }
  if (configuredOwner !== normalizedCaller) {
    return { allowed: false, reason: "Portfolio is restricted to the configured owner account" };
  }
  return { allowed: true };
}

export function portfolioOwnerKey(env: PortfolioRuntimeEnv) {
  const owner = env.PORTFOLIO_OWNER_EMAIL?.trim().toLowerCase();
  if (!owner) throw new Error("请先配置持仓所有者邮箱。");
  return sha256(JSON.stringify([owner, env.SNAPTRADE_CLIENT_ID?.trim()]));
}

function computeCacheTtlMs(payload: PortfolioCachedPayload): number {
  if (payload.partialFailures.length > 0) return PORTFOLIO_CACHE_PARTIAL_FAILURE_TTL_MS;
  if (payload.accounts.length === 0) return PORTFOLIO_CACHE_EMPTY_TTL_MS;
  return PORTFOLIO_CACHE_FRESH_TTL_MS;
}

function isCatastrophicFetchFailure(payload: PortfolioCachedPayload): boolean {
  return payload.accounts.length === 0
    && payload.partialFailures.some((f) => f.scope === "accounts" || f.scope === "connections");
}

function formatFailuresSummary(failures: PortfolioPartialFailure[]): string {
  return failures
    .map((f) => `[${f.scope}] ${f.message}`)
    .join("; ")
    .slice(0, 240);
}

async function fetchAndBuildCachedPayload(
  env: PortfolioRuntimeEnv,
  config: NonNullable<ReturnType<typeof resolveSnapTradePersonalConfig>>,
  options: { sdk?: SnapTradePersonalSdk; fetcher?: typeof fetch; now?: Date },
): Promise<{ payload: PortfolioCachedPayload; payloadHash: string }> {
  const fetched = await fetchPersonalPortfolio(config, { sdk: options.sdk, now: options.now });
  const { currencies, tickers } = extractSymbolsAndCurrencies(fetched, BASE_CURRENCY);
  const [fx, enrichments, dailyQuotes] = await Promise.all([
    resolveFxRatesToBase(currencies, BASE_CURRENCY, options.fetcher),
    loadPortfolioTickerEnrichments(env.DB, tickers),
    resolvePortfolioDailyQuotes(tickers, options.fetcher, options.now),
  ]);

  const normalized = normalizePersonalPortfolio({
    fetched,
    baseCurrency: BASE_CURRENCY,
    ...fx,
    enrichments,
    dailyQuotes,
  });

  const payload: PortfolioCachedPayload = {
    schemaVersion: PORTFOLIO_CACHE_SCHEMA_VERSION,
    ...(env.PORTFOLIO_OWNER_EMAIL?.trim() ? { ownerKey: await portfolioOwnerKey(env) } : {}),
    retrievedAt: fetched.retrievedAt,
    baseCurrency: BASE_CURRENCY,
    fxNote: LIVE_FX_NOTE,
    partialFailures: fetched.partialFailures,
    connections: normalized.connections,
    accounts: normalized.accounts,
    snapshot: normalized.snapshot,
    recentOrders: normalized.recentOrders,
    transactions: normalized.transactions,
    transactionsTotalCount: normalized.transactionsTotalCount,
  };
  const payloadHash = await sha256(JSON.stringify(payload));
  return { payload, payloadHash };
}

type SyncCacheOutcome = {
  preservedExisting: boolean;
  payload: PortfolioCachedPayload;
  payloadHash: string;
  syncedAt: string;
  expiresAt: string;
  lastSyncError: string | null;
};

async function syncPortfolioCache(
  env: PortfolioRuntimeEnv,
  config: NonNullable<ReturnType<typeof resolveSnapTradePersonalConfig>>,
  options: {
    existing: PortfolioCacheRecord | null;
    now?: Date;
    sdk?: SnapTradePersonalSdk;
    fetcher?: typeof fetch;
  },
): Promise<SyncCacheOutcome> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  try {
    const { payload, payloadHash } = await fetchAndBuildCachedPayload(env, config, {
      sdk: options.sdk,
      fetcher: options.fetcher,
      now,
    });

    if (isCatastrophicFetchFailure(payload)) {
      const errorMsg = formatFailuresSummary(payload.partialFailures) || "SnapTrade sync failed";
      if (options.existing) {
        if (env.DB) {
          await recordPortfolioSyncError(env.DB, errorMsg, nowIso, OWNER_PORTFOLIO_KEY);
        }
        return {
          preservedExisting: true,
          payload: options.existing.payload,
          payloadHash: options.existing.payloadHash,
          syncedAt: options.existing.syncedAt,
          expiresAt: options.existing.expiresAt,
          lastSyncError: errorMsg,
        };
      }
      return {
        preservedExisting: false,
        payload,
        payloadHash,
        syncedAt: nowIso,
        expiresAt: new Date(now.getTime() + PORTFOLIO_CACHE_PARTIAL_FAILURE_TTL_MS).toISOString(),
        lastSyncError: errorMsg,
      };
    }

    const expiresAt = new Date(now.getTime() + computeCacheTtlMs(payload)).toISOString();
    if (env.DB) {
      await savePortfolioCache(env.DB, {
        payload,
        payloadHash,
        syncedAt: nowIso,
        expiresAt,
        portfolioKey: OWNER_PORTFOLIO_KEY,
      });
    }
    return {
      preservedExisting: false,
      payload,
      payloadHash,
      syncedAt: nowIso,
      expiresAt,
      lastSyncError: null,
    };
  } catch (error) {
    const msg = (error instanceof Error ? error.message : String(error)).slice(0, 240) || "SnapTrade sync failed";
    if (options.existing) {
      if (env.DB) {
        await recordPortfolioSyncError(env.DB, msg, nowIso, OWNER_PORTFOLIO_KEY);
      }
      return {
        preservedExisting: true,
        payload: options.existing.payload,
        payloadHash: options.existing.payloadHash,
        syncedAt: options.existing.syncedAt,
        expiresAt: options.existing.expiresAt,
        lastSyncError: msg,
      };
    }
    throw error;
  }
}

function assembleDashboard(input: {
  configured: boolean;
  payload?: PortfolioCachedPayload;
  retrievedAt: string;
  diagnosis: PortfolioAiDiagnosis | null;
  diagnosisHistory: PortfolioDiagnosisSummary[];
  marketContext: PortfolioMarketContext;
  cache: PortfolioCacheMetadata;
}): PortfolioDashboardResponse {
  if (!input.configured || !input.payload) {
    return {
      schemaVersion: "user-portfolio-dashboard.v1",
      configured: input.configured,
      retrievedAt: input.retrievedAt,
      baseCurrency: BASE_CURRENCY,
      fxNote: UNCONFIGURED_FX_NOTE,
      partialFailures: [],
      connections: [],
      accounts: [],
      snapshot: null,
      recentOrders: [],
      transactions: [],
      transactionsTotalCount: null,
      diagnosis: input.diagnosis,
      diagnosisHistory: input.diagnosisHistory,
      marketContext: input.marketContext,
      cache: input.cache,
    };
  }

  const enrichedMarketContext: PortfolioMarketContext = input.payload.snapshot
    ? {
      ...input.marketContext,
      macroStressTests: computePortfolioMacroStressTests({
        positions: input.payload.snapshot.positions,
        exposure: input.payload.snapshot.exposure,
        margin: input.payload.snapshot.margin,
        marketContext: input.marketContext,
      }),
    }
    : input.marketContext;

  return {
    schemaVersion: "user-portfolio-dashboard.v1",
    configured: true,
    retrievedAt: input.payload.retrievedAt,
    baseCurrency: input.payload.baseCurrency,
    fxNote: input.payload.fxNote,
    partialFailures: input.payload.partialFailures,
    connections: input.payload.connections,
    accounts: input.payload.accounts,
    snapshot: input.payload.snapshot,
    recentOrders: input.payload.recentOrders,
    transactions: input.payload.transactions,
    transactionsTotalCount: input.payload.transactionsTotalCount,
    diagnosis: input.diagnosis,
    diagnosisHistory: input.diagnosisHistory,
    marketContext: enrichedMarketContext,
    cache: input.cache,
  };
}

export async function computePortfolioDashboardEtag(
  dashboard: PortfolioDashboardResponse,
  payloadHash?: string,
): Promise<string> {
  const validator = {
    schemaVersion: dashboard.schemaVersion,
    configured: dashboard.configured,
    payloadHash: payloadHash ?? null,
    retrievedAt: dashboard.configured ? dashboard.retrievedAt : null,
    syncedAt: dashboard.cache?.syncedAt ?? null,
    lastSyncError: dashboard.cache?.lastSyncError ?? null,
    diagnosisId: dashboard.diagnosis?.diagnosisId ?? null,
    diagnosisCreatedAt: dashboard.diagnosis?.createdAt ?? null,
    diagnosisHistoryIds: dashboard.diagnosisHistory.map((d) => d.diagnosisId),
    marketContext: dashboard.marketContext,
  };
  const digest = await sha256(JSON.stringify(validator));
  return `W/"${digest.slice(0, 32)}"`;
}

function computeAgeSeconds(syncedAt: string, nowMs: number, fallback: number | null): number | null {
  const syncedAtMs = Date.parse(syncedAt);
  return Number.isFinite(syncedAtMs) ? Math.max(0, Math.floor((nowMs - syncedAtMs) / 1000)) : fallback;
}

async function reconcileCachedPortfolioEtfs(
  db: D1Database | undefined,
  payload: PortfolioCachedPayload | undefined,
): Promise<PortfolioCachedPayload | undefined> {
  if (!db || !payload?.snapshot?.positions?.length) return payload;
  const lookup = await securities(db).catch(() => () => null);
  const etfTickers = new Set<string>();
  for (const pos of payload.snapshot.positions) {
    const symbol = normalizeSymbolTicker(pos.optionDetails?.underlyingTicker || pos.ticker);
    if (!symbol) continue;
    if (pos.assetType === "etf" || lookup(symbol)?.etf || isEtfDescription(pos.description)) {
      etfTickers.add(symbol);
    }
  }
  if (!etfTickers.size) return payload;

  let changed = false;
  const positions = payload.snapshot.positions.map((pos) => {
    const symbol = normalizeSymbolTicker(pos.optionDetails?.underlyingTicker || pos.ticker);
    if (!symbol || !etfTickers.has(symbol)) return pos;
    if (pos.assetType === "option") {
      if (pos.sector === "指数与 ETF") return pos;
      changed = true;
      return { ...pos, sector: "指数与 ETF" };
    }
    if (pos.assetType === "equity" || pos.assetType === "other") {
      changed = true;
      return { ...pos, assetType: "etf" as const, sector: "指数与 ETF" };
    }
    return pos;
  });
  if (!changed) return payload;
  return {
    ...payload,
    snapshot: {
      ...payload.snapshot,
      positions,
    },
  };
}

async function finalizeDashboard(
  input: Parameters<typeof assembleDashboard>[0],
  payloadHash?: string,
  db?: D1Database,
): Promise<{ dashboard: PortfolioDashboardResponse; etag: string }> {
  const payload = await reconcileCachedPortfolioEtfs(db, input.payload);
  const dashboard = assembleDashboard({ ...input, payload });
  const effectiveHash = payload === input.payload ? payloadHash : await sha256(JSON.stringify(payload));
  const etag = await computePortfolioDashboardEtag(dashboard, effectiveHash);
  return { dashboard, etag };
}

export async function readPortfolioDashboard(
  env: PortfolioRuntimeEnv,
  options: ReadPortfolioDashboardOptions = {},
): Promise<{ dashboard: PortfolioDashboardResponse; etag: string }> {
  const config = resolveSnapTradePersonalConfig(env);
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const [marketContext, readBundle] = await Promise.all([
    readPortfolioMarketContext(env.DB),
    env.DB
      ? readPortfolioReadBundle(env.DB, {
          portfolioKey: OWNER_PORTFOLIO_KEY,
          diagnosisId: options.diagnosisId,
          historyLimit: 10,
        })
      : Promise.resolve({ cache: null, diagnosis: null, diagnosisHistory: [] as PortfolioDiagnosisSummary[] }),
  ]);

  const { cache: cachedRecord, diagnosis, diagnosisHistory } = readBundle;
  const shared = { diagnosis, diagnosisHistory, marketContext };

  if (!config) {
    return finalizeDashboard({
      configured: false,
      retrievedAt: nowIso,
      ...shared,
      cache: {
        source: "unconfigured",
        syncedAt: null,
        expiresAt: null,
        stale: false,
        refreshing: false,
        ageSeconds: null,
        lastSyncError: null,
      },
    });
  }

  if (!env.DB) {
    const { payload, payloadHash } = await fetchAndBuildCachedPayload(env, config, {
      sdk: options.sdk,
      fetcher: options.fetcher,
      now,
    });
    return finalizeDashboard({
      configured: true,
      payload,
      retrievedAt: payload.retrievedAt,
      ...shared,
      cache: {
        source: "live",
        syncedAt: nowIso,
        expiresAt: null,
        stale: false,
        refreshing: false,
        ageSeconds: 0,
        lastSyncError: null,
      },
    }, payloadHash);
  }

  const cachedExpired = cachedRecord
    ? (!Number.isFinite(Date.parse(cachedRecord.expiresAt)) || nowMs >= Date.parse(cachedRecord.expiresAt))
    : false;
  if (options.forceRefresh || (options.refreshIfStale && cachedExpired)) {
    const syncAlreadyInProgress = Boolean(
      cachedRecord?.syncInProgressUntil && Date.parse(cachedRecord.syncInProgressUntil) > nowMs,
    );
    const claimed = cachedRecord
      ? !syncAlreadyInProgress &&
        (await tryClaimPortfolioSyncLease(
          env.DB,
          nowIso,
          new Date(nowMs + PORTFOLIO_SYNC_LEASE_MS).toISOString(),
          OWNER_PORTFOLIO_KEY,
        ))
      : true;
    if (cachedRecord && !claimed) {
      return finalizeDashboard({
        configured: true,
        payload: cachedRecord.payload,
        retrievedAt: cachedRecord.payload.retrievedAt,
        ...shared,
        cache: {
          source: "stale-cache",
          syncedAt: cachedRecord.syncedAt,
          expiresAt: cachedRecord.expiresAt,
          stale: true,
          refreshing: true,
          ageSeconds: computeAgeSeconds(cachedRecord.syncedAt, nowMs, null),
          lastSyncError: cachedRecord.lastSyncError,
        },
      }, cachedRecord.payloadHash, env.DB);
    }
    const outcome = await syncPortfolioCache(env, config, {
      existing: cachedRecord,
      now,
      sdk: options.sdk,
      fetcher: options.fetcher,
    });
    return finalizeDashboard({
      configured: true,
      payload: outcome.payload,
      retrievedAt: outcome.payload.retrievedAt,
      ...shared,
      cache: {
        source: outcome.preservedExisting ? "stale-cache" : "live",
        syncedAt: outcome.syncedAt,
        expiresAt: outcome.expiresAt,
        stale: outcome.preservedExisting,
        refreshing: false,
        ageSeconds: computeAgeSeconds(outcome.syncedAt, nowMs, 0),
        lastSyncError: outcome.lastSyncError,
      },
    }, outcome.payloadHash, env.DB);
  }

  if (cachedRecord) {
    const expiresAtMs = Date.parse(cachedRecord.expiresAt);
    const ageSeconds = computeAgeSeconds(cachedRecord.syncedAt, nowMs, null);
    const isStale = !Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs;
    const syncAlreadyInProgress = Boolean(
      cachedRecord.syncInProgressUntil && Date.parse(cachedRecord.syncInProgressUntil) > nowMs,
    );

    if (!isStale) {
      return finalizeDashboard({
        configured: true,
        payload: cachedRecord.payload,
        retrievedAt: cachedRecord.payload.retrievedAt,
        ...shared,
        cache: {
          source: "cache",
          syncedAt: cachedRecord.syncedAt,
          expiresAt: cachedRecord.expiresAt,
          stale: false,
          refreshing: syncAlreadyInProgress,
          ageSeconds,
          lastSyncError: cachedRecord.lastSyncError,
        },
      }, cachedRecord.payloadHash, env.DB);
    }

    let refreshing = syncAlreadyInProgress;
    if (!syncAlreadyInProgress && options.waitUntil && !options.diagnosisId) {
      const leaseUntilIso = new Date(nowMs + PORTFOLIO_SYNC_LEASE_MS).toISOString();
      const claimed = await tryClaimPortfolioSyncLease(env.DB, nowIso, leaseUntilIso, OWNER_PORTFOLIO_KEY);
      refreshing = true;
      if (claimed) {
        options.waitUntil(
          syncPortfolioCache(env, config, {
            existing: cachedRecord,
            sdk: options.sdk,
            fetcher: options.fetcher,
          }).catch((err) => {
            console.error(
              JSON.stringify({
                event: "portfolio-cache-swr-error",
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }),
        );
      }
    }

    return finalizeDashboard({
      configured: true,
      payload: cachedRecord.payload,
      retrievedAt: cachedRecord.payload.retrievedAt,
      ...shared,
      cache: {
        source: "stale-cache",
        syncedAt: cachedRecord.syncedAt,
        expiresAt: cachedRecord.expiresAt,
        stale: true,
        refreshing,
        ageSeconds,
        lastSyncError: cachedRecord.lastSyncError,
      },
    }, cachedRecord.payloadHash, env.DB);
  }

  const outcome = await syncPortfolioCache(env, config, {
    existing: null,
    now,
    sdk: options.sdk,
    fetcher: options.fetcher,
  });
  return finalizeDashboard({
    configured: true,
    payload: outcome.payload,
    retrievedAt: outcome.payload.retrievedAt,
    ...shared,
    cache: {
      source: "live",
      syncedAt: outcome.syncedAt,
      expiresAt: outcome.expiresAt,
      stale: false,
      refreshing: false,
      ageSeconds: 0,
      lastSyncError: outcome.lastSyncError,
    },
  }, outcome.payloadHash);
}

export async function diagnoseLivePortfolio(
  env: PortfolioRuntimeEnv,
  options: { forceRefresh?: boolean; userId?: string; sdk?: SnapTradePersonalSdk; fetcher?: typeof fetch } = {},
): Promise<{
  diagnosis: PortfolioAiDiagnosis;
  diagnosisHistory: PortfolioDiagnosisSummary[];
  retrievedAt: string;
  partialFailures: PortfolioPartialFailure[];
}> {
  if (!env.DB) {
    throw new Error("数据库不可用，无法保存 AI 诊断结果。");
  }
  const { AiConsentRequiredError, generatePortfolioAiDiagnosis } = await import("./diagnose.ts");
  if (options.userId !== undefined) {
    const { hasActiveAiConsent } = await import("../../../foundation/user-profile/index.ts");
    if (!(await hasActiveAiConsent(env.DB, options.userId))) {
      throw new AiConsentRequiredError();
    }
  }
  const { dashboard } = await readPortfolioDashboard(env, {
    forceRefresh: options.forceRefresh,
    refreshIfStale: true,
    sdk: options.sdk,
    fetcher: options.fetcher,
  });
  if (!dashboard.configured) {
    throw new Error("请先配置 SNAPTRADE_CLIENT_ID 与 SNAPTRADE_CONSUMER_KEY。");
  }
  if (!dashboard.snapshot || dashboard.snapshot.positions.length === 0) {
    throw new Error("当前没有可供 AI 诊断的持仓头寸。");
  }

  const diagnosis = await generatePortfolioAiDiagnosis({
    env: env as unknown as AnalysisEnv,
    snapshot: dashboard.snapshot,
    marketContext: dashboard.marketContext,
    userId: options.userId,
    fetcher: options.fetcher,
  });

  await savePortfolioDiagnosis(env.DB, diagnosis, OWNER_PORTFOLIO_KEY);
  const diagnosisHistory = await listPortfolioDiagnosisHistory(env.DB, 10, OWNER_PORTFOLIO_KEY);

  return {
    diagnosis,
    diagnosisHistory,
    retrievedAt: dashboard.retrievedAt,
    partialFailures: dashboard.partialFailures,
  };
}

export async function refreshPortfolioCacheIfDue(
  env: PortfolioRuntimeEnv,
  options: {
    now?: Date;
    minIntervalMs?: number;
    sdk?: SnapTradePersonalSdk;
    fetcher?: typeof fetch;
  } = {},
): Promise<PortfolioCronRefreshResult> {
  if (!env.DB) return { status: "skipped", reason: "no_db" };
  const config = resolveSnapTradePersonalConfig(env);
  if (!config) return { status: "skipped", reason: "unconfigured" };

  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const minIntervalMs = options.minIntervalMs ?? PORTFOLIO_CRON_MIN_INTERVAL_MS;

  const existing = await readPortfolioCache(env.DB, OWNER_PORTFOLIO_KEY);
  if (existing) {
    const syncedAtMs = Date.parse(existing.syncedAt);
    const ageSeconds = Number.isFinite(syncedAtMs) ? Math.max(0, Math.floor((nowMs - syncedAtMs) / 1000)) : undefined;
    const ownerMatches = !env.PORTFOLIO_OWNER_EMAIL?.trim() || existing.payload.ownerKey === await portfolioOwnerKey(env);
    if (ownerMatches && Number.isFinite(syncedAtMs) && nowMs - syncedAtMs < minIntervalMs) {
      return { status: "skipped", reason: "fresh", ageSeconds };
    }
    const leaseUntilIso = new Date(nowMs + PORTFOLIO_SYNC_LEASE_MS).toISOString();
    const claimed = await tryClaimPortfolioSyncLease(env.DB, nowIso, leaseUntilIso, OWNER_PORTFOLIO_KEY);
    if (!claimed) {
      return { status: "skipped", reason: "in_progress", ageSeconds };
    }
  }

  try {
    const outcome = await syncPortfolioCache(env, config, {
      existing,
      now,
      sdk: options.sdk,
      fetcher: options.fetcher,
    });
    return {
      status: outcome.preservedExisting ? "preserved" : "refreshed",
      accountsCount: outcome.payload.accounts.length,
      positionsCount: outcome.payload.snapshot?.positions.length ?? 0,
      partialFailuresCount: outcome.payload.partialFailures.length,
      payloadHash: outcome.payloadHash,
      syncedAt: outcome.syncedAt,
      ...(outcome.lastSyncError ? { error: outcome.lastSyncError } : {}),
    };
  } catch (error) {
    return {
      status: "error",
      error: (error instanceof Error ? error.message : String(error)).slice(0, 240),
    };
  }
}
