import {
  fetchPersonalPortfolio,
  resolveSnapTradePersonalConfig,
  type SnapTradePersonalSdk,
} from "../../../foundation/brokerage/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type {
  PortfolioAiDiagnosis,
  PortfolioDashboardResponse,
  PortfolioDiagnosisSummary,
  PortfolioPartialFailure,
} from "./contract.ts";
import { generatePortfolioAiDiagnosis } from "./diagnose.ts";
import { normalizePersonalPortfolio } from "./engine.ts";
import { loadPortfolioTickerEnrichments, readPortfolioMarketContext, resolveFxRatesToBase } from "./enrichment.ts";
import {
  listPortfolioDiagnosisHistory,
  OWNER_PORTFOLIO_KEY,
  readLatestPortfolioDiagnosis,
  readPortfolioDiagnosisById,
  savePortfolioDiagnosis,
} from "./store.ts";

export type PortfolioRuntimeEnv = {
  DB?: D1Database;
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  AI_TOOL_SETTINGS?: string;
  AI_ENDPOINTS?: string;
  AI_PROVIDERS?: string;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
};

const BASE_CURRENCY = "USD";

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
    return { allowed: true };
  }
  if (configuredOwner !== normalizedCaller) {
    return { allowed: false, reason: "Portfolio is restricted to the configured owner account" };
  }
  return { allowed: true };
}

export async function readLivePortfolioDashboard(
  env: PortfolioRuntimeEnv,
  options: { diagnosisId?: string; sdk?: SnapTradePersonalSdk; fetcher?: typeof fetch } = {},
): Promise<PortfolioDashboardResponse> {
  const config = resolveSnapTradePersonalConfig(env);
  const retrievedAt = new Date().toISOString();

  const [marketContext, latestDiag, selectedDiag, diagnosisHistory] = await Promise.all([
    readPortfolioMarketContext(env.DB),
    env.DB ? readLatestPortfolioDiagnosis(env.DB, OWNER_PORTFOLIO_KEY) : Promise.resolve(null),
    env.DB && options.diagnosisId
      ? readPortfolioDiagnosisById(env.DB, options.diagnosisId, OWNER_PORTFOLIO_KEY)
      : Promise.resolve(null),
    env.DB ? listPortfolioDiagnosisHistory(env.DB, 10, OWNER_PORTFOLIO_KEY) : Promise.resolve([]),
  ]);

  const diagnosis = selectedDiag ?? latestDiag;

  if (!config) {
    return {
      schemaVersion: "user-portfolio-dashboard.v1",
      configured: false,
      retrievedAt,
      baseCurrency: BASE_CURRENCY,
      fxNote: "总览敞口与风控按参考汇率折算为 USD，账户与持仓保留券商原币种。",
      partialFailures: [],
      connections: [],
      accounts: [],
      snapshot: null,
      recentOrders: [],
      transactions: [],
      transactionsTotalCount: null,
      diagnosis,
      diagnosisHistory,
      marketContext,
    };
  }

  const fetched = await fetchPersonalPortfolio(config, { sdk: options.sdk });
  const { currencies, tickers } = extractSymbolsAndCurrencies(fetched, BASE_CURRENCY);
  const [fxRatesToBase, enrichments] = await Promise.all([
    resolveFxRatesToBase(currencies, BASE_CURRENCY, options.fetcher),
    loadPortfolioTickerEnrichments(env.DB, tickers),
  ]);

  const normalized = normalizePersonalPortfolio({
    fetched,
    baseCurrency: BASE_CURRENCY,
    fxRatesToBase,
    enrichments,
  });

  return {
    schemaVersion: "user-portfolio-dashboard.v1",
    configured: true,
    retrievedAt: fetched.retrievedAt,
    baseCurrency: BASE_CURRENCY,
    fxNote: "跨币种组合汇总按 Yahoo 参考汇率折算为 USD 估算值；单账户余额与持仓保持券商原币种。",
    partialFailures: fetched.partialFailures,
    connections: normalized.connections,
    accounts: normalized.accounts,
    snapshot: normalized.snapshot,
    recentOrders: normalized.recentOrders,
    transactions: normalized.transactions,
    transactionsTotalCount: normalized.transactionsTotalCount,
    diagnosis,
    diagnosisHistory,
    marketContext,
  };
}

export async function diagnoseLivePortfolio(
  env: PortfolioRuntimeEnv,
  options: { sdk?: SnapTradePersonalSdk; fetcher?: typeof fetch } = {},
): Promise<{
  diagnosis: PortfolioAiDiagnosis;
  diagnosisHistory: PortfolioDiagnosisSummary[];
  retrievedAt: string;
  partialFailures: PortfolioPartialFailure[];
}> {
  if (!env.DB) {
    throw new Error("数据库不可用，无法保存 AI 诊断结果。");
  }
  const dashboard = await readLivePortfolioDashboard(env, { sdk: options.sdk, fetcher: options.fetcher });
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
