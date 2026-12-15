import type {
  AccountOrder,
  Activity,
  Instrument,
  OrderTypeConfiguration,
  PricedInInstrumentNullable,
} from "snaptrade-typescript-sdk";
import type { SnapTradeFetchedPortfolio } from "../../../foundation/brokerage/index.ts";
import type {
  ExposureBreakdown,
  MarginBufferStatus,
  PortfolioAccountSummary,
  PortfolioAssetType,
  PortfolioBuyingPowerEntry,
  PortfolioConnectionSummary,
  PortfolioCurrencyAmount,
  PortfolioMarketContext,
  PortfolioOptionDetails,
  PortfolioPosition,
  PortfolioRecentOrder,
  PortfolioResearchLink,
  PortfolioRiskSnapshot,
  PortfolioTransaction,
  StressTestResult,
  UnderlyingExposure,
} from "./contract.ts";
import type { DailyQuoteSnapshot } from "./enrichment.ts";

export type TickerEnrichment = {
  ticker: string;
  sector: string | null;
  beta: number | null;
  researchLink: PortfolioResearchLink | null;
};

export type NormalizePersonalPortfolioInput = {
  fetched: SnapTradeFetchedPortfolio;
  baseCurrency: string;
  fxRatesToBase: Record<string, number>;
  enrichments?: Record<string, TickerEnrichment>;
  fallbackCurrencies?: ReadonlySet<string>;
  dailyQuotes?: Record<string, DailyQuoteSnapshot>;
  staleAfterHours?: number;
};

export type NormalizedPersonalPortfolioResult = {
  connections: PortfolioConnectionSummary[];
  accounts: PortfolioAccountSummary[];
  snapshot: PortfolioRiskSnapshot | null;
  recentOrders: PortfolioRecentOrder[];
  transactions: PortfolioTransaction[];
  transactionsTotalCount: number | null;
};

const EQUITY_LIKE_KINDS = new Set(["stock", "preferred_stock", "adr", "mutualfund", "cef"]);
const ETF_DESCRIPTION_PATTERN = /(^|[\s(/\-,])(etf|etp|etn|exchange[\s-]+traded[\s-]+fund)($|[\s)/\-,])/i;

export function normalizeSymbolTicker(rawSymbol: string | null | undefined): string {
  if (!rawSymbol) return "";
  const cleaned = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9.-]/g, "");
  return cleaned.slice(0, 16);
}

function parseDecimal(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}

function fxRate(currency: string | null | undefined, baseCurrency: string, rates: Record<string, number>): number {
  const code = (currency || baseCurrency).trim().toUpperCase();
  if (code === baseCurrency.toUpperCase()) return 1;
  const candidate = rates[code];
  return typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0 ? candidate : 1;
}

function mapAssetType(instrument: Instrument): PortfolioAssetType {
  const kind = instrument.kind.toLowerCase();
  if (kind === "option" || kind === "future_option") return "option";
  if (kind === "etf") return "etf";
  if (kind === "crypto") return "crypto";
  if (kind === "cash") return "cash";
  if (kind === "bond") return "bond";
  const description = strProp(instrument, "description");
  if (description && ETF_DESCRIPTION_PATTERN.test(description)) {
    return "etf";
  }
  if (EQUITY_LIKE_KINDS.has(kind)) return "equity";
  return "other";
}

function defaultBetaForAsset(assetType: PortfolioAssetType, sector: string | null): number | null {
  if (assetType === "cash" || assetType === "bond") return 0.05;
  if (assetType === "crypto") return 1.8;
  if (assetType === "etf") return 1.0;
  if (assetType === "option") return 1.25;
  if (sector && /utilit|consumer staples|health/i.test(sector)) return 0.75;
  if (sector && /semiconductor|software|internet|ai|tech/i.test(sector)) return 1.25;
  return 1.05;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function strProp(obj: unknown, key: string): string | null {
  const rec = asRecord(obj);
  const val = rec?.[key];
  return typeof val === "string" && val.trim() ? val : null;
}

function extractOptionUnderlyingTicker(instrument: Instrument | null | undefined): string {
  if (!instrument) return "";
  const underlying = asRecord(asRecord(instrument)?.underlying);
  const fromUnderlying = normalizeSymbolTicker(strProp(underlying, "raw_symbol") ?? strProp(underlying, "symbol"));
  if (fromUnderlying) return fromUnderlying;

  const rawInstSymbol = (strProp(instrument, "raw_symbol") ?? strProp(instrument, "symbol") ?? "").trim().toUpperCase();
  if (!rawInstSymbol) return "";

  const occMatch = rawInstSymbol.match(/^([A-Z][A-Z0-9.-]{0,5}?)(?:\s+|\d{6}[CP]\d{8})/);
  if (occMatch?.[1]) {
    return normalizeSymbolTicker(occMatch[1]);
  }
  return normalizeSymbolTicker(rawInstSymbol.split(/\s+/)[0]);
}

export function extractSymbolFromInstrument(instrument: Instrument | null | undefined): string {
  if (!instrument) return "";
  if (instrument.kind === "cash") return strProp(instrument, "code") ?? "";
  if (instrument.kind === "option" || instrument.kind === "future_option") {
    return extractOptionUnderlyingTicker(instrument);
  }
  const underlying = asRecord(asRecord(instrument)?.underlying);
  if (underlying) {
    return normalizeSymbolTicker(strProp(underlying, "raw_symbol") ?? strProp(underlying, "symbol"));
  }
  return normalizeSymbolTicker(strProp(instrument, "raw_symbol") ?? strProp(instrument, "symbol"));
}

export const OCC_QUOTE_PATTERN = /^[A-Z][A-Z0-9]{0,5}\d{6}[CP]\d{8}$/;

// Keep the full OCC key separate from the normalized underlying and from risk proxies.
export function optionQuoteKey(instrument: Instrument): string | null {
  if (instrument.kind !== "option") return null;
  for (const field of ["raw_symbol", "symbol"]) {
    const symbol = strProp(instrument, field)?.trim().toUpperCase().replace(/\s+/g, "");
    if (symbol && OCC_QUOTE_PATTERN.test(symbol)) return symbol;
  }
  return null;
}

function extractCurrencyFromInstrument(instrument: Instrument | PricedInInstrumentNullable | null | undefined): string | null {
  if (!instrument) return null;
  if (instrument.kind === "cash") return strProp(instrument, "code");
  const cur = strProp(instrument, "currency");
  return cur ? cur.trim().toUpperCase() : null;
}

function buildOptionDetails(
  instrument: Extract<Instrument, { kind: "option" | "future_option" }>,
  units: number,
  underlyingPriceBase: number | null,
  rateToBase: number,
): PortfolioOptionDetails {
  const underlyingTicker = extractOptionUnderlyingTicker(instrument);
  const parsedMultiplier = parseDecimal(instrument.multiplier);
  const multiplier = parsedMultiplier !== null && parsedMultiplier > 0 ? parsedMultiplier : 100;
  const strike = parseDecimal(instrument.strike_price);
  const strikeBase = strike !== null ? strike * rateToBase : null;
  const refPriceBase = underlyingPriceBase ?? strikeBase ?? 0;
  const optionType = String(instrument.option_type ?? "").toLowerCase().includes("put") ? "put" : "call";
  const sign = optionType === "put" ? -1 : 1;
  const notionalValue = roundMoney(units * multiplier * refPriceBase * sign);
  return {
    underlyingTicker: underlyingTicker || "UNKNOWN",
    optionType,
    strikePrice: strike,
    expirationDate: instrument.expiration_date || "",
    multiplier,
    notionalValue,
  };
}

function isTimestampStale(asOf: string | null, retrievedAtMs: number, staleAfterHours: number): boolean {
  if (!asOf) return false;
  const parsed = Date.parse(asOf);
  if (!Number.isFinite(parsed)) return false;
  return retrievedAtMs - parsed > staleAfterHours * 3_600_000;
}

function formatOrderType(orderType: OrderTypeConfiguration | undefined): {
  label: string;
  limitPrice: number | null;
  stopPrice: number | null;
} {
  if (!orderType) return { label: "unknown", limitPrice: null, stopPrice: null };
  const limitPrice = "limit_price" in orderType ? parseDecimal(orderType.limit_price) : null;
  const stopPrice = "stop_price" in orderType ? parseDecimal(orderType.stop_price) : null;
  const rawType = "raw_type" in orderType && typeof orderType.raw_type === "string" ? orderType.raw_type : orderType.kind;
  return {
    label: String(rawType).toLowerCase(),
    limitPrice,
    stopPrice,
  };
}

function normalizeRecentOrder(
  order: AccountOrder,
  idx: number,
  accountId: string,
  accountName: string,
  brokerageName: string,
): PortfolioRecentOrder {
  const firstLeg = order.legs?.[0];
  const legInstrument = firstLeg?.instrument;
  const symbol =
    strProp(legInstrument, "symbol") ??
    (extractSymbolFromInstrument(legInstrument) || "UNKNOWN");
  const orderTypeInfo = formatOrderType(order.order_type);
  return {
    orderId: order.brokerage_order_id || `${accountId}:order:${idx}`,
    accountId,
    accountName,
    brokerageName,
    status: String(order.status ?? "unknown").toLowerCase(),
    action: String(firstLeg?.action ?? "unknown").toLowerCase(),
    symbol,
    orderType: orderTypeInfo.label,
    timeInForce: String(order.time_in_force ?? "other").toLowerCase(),
    totalQuantity: parseDecimal(order.total_quantity ?? firstLeg?.total_quantity),
    filledQuantity: parseDecimal(order.filled_quantity ?? firstLeg?.filled_quantity),
    openQuantity: parseDecimal(order.open_quantity),
    canceledQuantity: parseDecimal(order.canceled_quantity),
    executionPrice: parseDecimal(order.execution_price),
    limitPrice: orderTypeInfo.limitPrice,
    stopPrice: orderTypeInfo.stopPrice,
    currency: extractCurrencyFromInstrument(order.priced_in),
    timePlaced: order.time_placed ?? null,
    timeExecuted: order.time_executed ?? null,
    legsCount: order.legs?.length ?? 0,
  };
}

function normalizeTransaction(
  tx: Activity,
  idx: number,
  accountId: string,
  accountName: string,
  brokerageName: string,
): PortfolioTransaction {
  const symbol = extractSymbolFromInstrument(tx.instrument) || null;
  const currency = extractCurrencyFromInstrument(tx.priced_in) ?? extractCurrencyFromInstrument(tx.instrument);
  const date = typeof tx.date === "string" ? tx.date : "";
  const description = typeof tx.description === "string" ? tx.description : "";
  return {
    transactionId: tx.transaction_id || `${accountId}:${date}:${idx}`,
    accountId,
    accountName,
    brokerageName,
    type: String(tx.type ?? "other").toLowerCase(),
    date,
    description,
    symbol,
    units: parseDecimal(tx.units),
    price: parseDecimal(tx.price),
    amount: parseDecimal(tx.amount),
    fee: parseDecimal(tx.fee),
    currency,
    fxRate: parseDecimal(tx.fx_rate),
  };
}

export function normalizePersonalPortfolio(input: NormalizePersonalPortfolioInput): NormalizedPersonalPortfolioResult {
  const baseCurrency = input.baseCurrency.trim().toUpperCase() || "USD";
  const enrichments = input.enrichments ?? {};
  const staleAfterHours = input.staleAfterHours ?? 24;
  const retrievedAtMs = Date.parse(input.fetched.retrievedAt);
  const connectionById = new Map(input.fetched.connections.map((c) => [c.id ?? "", c]));

  const accountErrorsMap = new Map<string, string[]>();
  for (const failure of input.fetched.partialFailures) {
    if (failure.accountId) {
      const list = accountErrorsMap.get(failure.accountId) ?? [];
      list.push(`${failure.scope}: ${failure.message}`);
      accountErrorsMap.set(failure.accountId, list);
    }
  }

  // First pass: collect underlying spot prices in base currency for option notional calculations
  const underlyingPriceBaseMap = new Map<string, number>();
  for (const bundle of input.fetched.accounts) {
    for (const pos of bundle.positions) {
      const assetType = mapAssetType(pos.instrument);
      if (assetType === "equity" || assetType === "etf") {
        const ticker = extractSymbolFromInstrument(pos.instrument);
        const price = parseDecimal(pos.price);
        if (ticker && price !== null && price > 0) {
          const cur = pos.currency ?? extractCurrencyFromInstrument(pos.instrument) ?? baseCurrency;
          underlyingPriceBaseMap.set(ticker, price * fxRate(cur, baseCurrency, input.fxRatesToBase));
        }
      }
    }
  }

  const accounts: PortfolioAccountSummary[] = [];
  const positions: PortfolioPosition[] = [];
  const recentOrders: PortfolioRecentOrder[] = [];
  const transactions: PortfolioTransaction[] = [];
  let transactionsTotalCount = 0;
  let hasPaginationTotal = false;

  const accountCountByConnection = new Map<string, number>();

  let totalEstimatedEquity = 0;
  let totalCashBase = 0;
  let totalMarginDebtBase = 0;
  let totalBuyingPowerBase = 0;
  let hasBuyingPower = false;
  let hasMarginAccount = false;

  for (const bundle of input.fetched.accounts) {
    const { account, balances } = bundle;
    const conn = connectionById.get(account.connection_id);
    const brokerageName = conn?.brokerage?.display_name || conn?.brokerage?.name || conn?.name || "Brokerage";
    const accountName = account.display_name || `${brokerageName} ${account.masked_account_number ?? ""}`.trim();
    accountCountByConnection.set(account.connection_id, (accountCountByConnection.get(account.connection_id) ?? 0) + 1);

    const rawCashOrMargin = balances?.cash_or_margin ?? strProp(account, "cash_or_margin") ?? "unknown";
    const cashOrMargin: "cash" | "margin" | "unknown" =
      rawCashOrMargin === "cash" || rawCashOrMargin === "margin" ? rawCashOrMargin : "unknown";
    if (cashOrMargin === "margin") hasMarginAccount = true;

    const reportedNetRaw = balances?.net_value ?? ("net_value" in account ? account.net_value : null) ?? null;
    const reportedNetAmount = parseDecimal(reportedNetRaw?.amount);
    const primaryCurrency = (reportedNetRaw?.currency ?? baseCurrency).toUpperCase();
    const primaryRate = fxRate(primaryCurrency, baseCurrency, input.fxRatesToBase);
    const reportedNetValue: PortfolioCurrencyAmount | null =
      reportedNetAmount !== null ? { currency: primaryCurrency, amount: roundMoney(reportedNetAmount) } : null;

    const cashBalances: PortfolioCurrencyAmount[] = [];
    let accountCashBase = 0;
    for (const entry of balances?.cash ?? []) {
      const amt = parseDecimal(entry.amount);
      if (amt === null) continue;
      const cur = (entry.currency || primaryCurrency).toUpperCase();
      cashBalances.push({ currency: cur, amount: roundMoney(amt) });
      accountCashBase += amt * fxRate(cur, baseCurrency, input.fxRatesToBase);
    }

    let buyingPower: PortfolioBuyingPowerEntry[] | null = null;
    if (Array.isArray(balances?.buying_power)) {
      buyingPower = [];
      for (const bp of balances.buying_power) {
        const amt = parseDecimal(bp.amount);
        if (amt === null) continue;
        const cur = (bp.currency || primaryCurrency).toUpperCase();
        buyingPower.push({
          currency: cur,
          amount: roundMoney(amt),
          basis: bp.basis ?? null,
        });
        totalBuyingPowerBase += amt * fxRate(cur, baseCurrency, input.fxRatesToBase);
        hasBuyingPower = true;
      }
    }

    let marginLoans: PortfolioCurrencyAmount[] | null = null;
    let accountMarginDebtBase = 0;
    if (balances?.margin?.loan_balances) {
      marginLoans = [];
      for (const loan of balances.margin.loan_balances) {
        const amt = parseDecimal(loan.amount);
        if (amt === null) continue;
        const cur = (loan.currency || primaryCurrency).toUpperCase();
        const positiveAmt = Math.max(0, amt);
        marginLoans.push({ currency: cur, amount: roundMoney(positiveAmt) });
        accountMarginDebtBase += positiveAmt * fxRate(cur, baseCurrency, input.fxRatesToBase);
      }
    }

    let positionsMarketValueBaseSum = 0;
    let nonCashPositionsCount = 0;

    for (let idx = 0; idx < bundle.positions.length; idx++) {
      const raw = bundle.positions[idx]!;
      const units = parseDecimal(raw.units) ?? 0;
      if (units === 0) continue;

      const assetType = mapAssetType(raw.instrument);
      const posCurrency = (
        raw.currency ??
        extractCurrencyFromInstrument(raw.instrument) ??
        primaryCurrency
      ).toUpperCase();
      const rate = fxRate(posCurrency, baseCurrency, input.fxRatesToBase);

      if (assetType === "cash") {
        const unitPrice = parseDecimal(raw.price) ?? 1;
        if (!cashBalances.length) {
          accountCashBase += units * unitPrice * rate;
          cashBalances.push({ currency: posCurrency, amount: roundMoney(units * unitPrice) });
        }
        continue;
      }

      const isOption = assetType === "option" && (raw.instrument.kind === "option" || raw.instrument.kind === "future_option");
      const optionDetails = isOption
        ? buildOptionDetails(
            raw.instrument as Extract<Instrument, { kind: "option" | "future_option" }>,
            units,
            underlyingPriceBaseMap.get(extractSymbolFromInstrument(raw.instrument)) ?? null,
            rate,
          )
        : null;

      const multiplier = optionDetails?.multiplier ?? 1;
      const ticker = isOption
        ? optionDetails!.underlyingTicker
        : extractSymbolFromInstrument(raw.instrument) || "UNKNOWN";
      const displaySymbol = isOption
        ? ((raw.instrument as { symbol?: string }).symbol || `${optionDetails!.underlyingTicker} ${optionDetails!.expirationDate} ${optionDetails!.optionType}`).trim()
        : ticker;

      const priceNative = parseDecimal(raw.price);
      const costBasisNative = parseDecimal(raw.cost_basis);
      const effectivePriceNative = Math.abs(priceNative ?? costBasisNative ?? 0);
      const absCostBasisNative = costBasisNative !== null ? Math.abs(costBasisNative) : null;
      const marketValueNative = roundMoney(units * effectivePriceNative * multiplier);
      const estimatedBaseMarketValue = roundMoney(marketValueNative * rate);

      const totalCostNative = absCostBasisNative !== null ? units * absCostBasisNative * multiplier : null;
      const unrealizedPnl = totalCostNative !== null ? roundMoney(marketValueNative - totalCostNative) : null;
      const unrealizedPnlPct =
        unrealizedPnl !== null && totalCostNative !== null && Math.abs(totalCostNative) > 0.01
          ? roundPct((unrealizedPnl / Math.abs(totalCostNative)) * 100)
          : null;

      const enrichment = enrichments[ticker];
      const optionUnderlyingKind = isOption
        ? strProp(asRecord(asRecord(raw.instrument)?.underlying), "kind")?.toLowerCase()
        : undefined;
      const sector = enrichment?.sector ?? (
        assetType === "etf" || optionUnderlyingKind === "etf"
          ? "指数与 ETF"
          : assetType === "crypto"
            ? "数字资产"
            : null
      );
      const beta = enrichment?.beta ?? defaultBetaForAsset(assetType, sector);

      let posDayPnl: number | null = null;
      let posDayChangePct: number | null = null;
      const key = isOption ? optionQuoteKey(raw.instrument) : ticker;
      const quote = key ? input.dailyQuotes?.[key] : undefined;
      const contractSize = raw.instrument.kind === "option" ? parseDecimal(raw.instrument.multiplier) : 1;
      const supported = isOption || assetType === "equity" || assetType === "etf" || assetType === "crypto";
      const fx = posCurrency === baseCurrency ? 1 : input.fxRatesToBase[posCurrency];
      const knownCurrency = raw.currency || extractCurrencyFromInstrument(raw.instrument);
      const spot = input.dailyQuotes?.[ticker];
      // Thin contracts can skip sessions. Require the same two dates as the underlying.
      const aligned = !isOption || (quote?.date && quote.previousDate &&
        quote.previousDate < quote.date && quote.date === spot?.date && quote.previousDate === spot?.previousDate);
      if (supported && !raw.cash_equivalent && knownCurrency && aligned && !input.fallbackCurrencies?.has(posCurrency) &&
          !isTimestampStale(bundle.positionsAsOf, retrievedAtMs, staleAfterHours) &&
          contractSize && contractSize > 0 && fx && Number.isFinite(fx) && fx > 0 &&
          quote && quote.currency?.toUpperCase() === posCurrency &&
          Number.isFinite(quote.livePrice) && quote.livePrice > 0 &&
          Number.isFinite(quote.previousClose) && quote.previousClose > 0) {
        const move = quote.livePrice - quote.previousClose;
        posDayPnl = roundMoney(units * contractSize * move);
        posDayChangePct = roundPct(100 * move / quote.previousClose);
      }

      if (!raw.cash_equivalent) {
        positionsMarketValueBaseSum += estimatedBaseMarketValue;
      }
      nonCashPositionsCount += 1;

      positions.push({
        positionId: `${account.id}:${idx}:${displaySymbol}`,
        accountId: account.id,
        accountName,
        brokerageName,
        ticker,
        displaySymbol,
        description: strProp(raw.instrument, "description"),
        assetType,
        quantity: units,
        price: priceNative !== null ? roundMoney(priceNative) : null,
        costBasis: costBasisNative !== null ? roundMoney(costBasisNative) : null,
        marketValue: marketValueNative,
        estimatedBaseMarketValue,
        unrealizedPnl,
        unrealizedPnlPct,
        dayPnl: posDayPnl,
        dayChangePct: posDayChangePct,
        weightPct: 0,
        currency: posCurrency,
        fxRateToBase: rate,
        sector,
        beta,
        cashEquivalent: Boolean(raw.cash_equivalent),
        optionDetails,
        researchLink: enrichment?.researchLink ?? null,
      });
    }

    for (let i = 0; i < bundle.recentOrders.length; i++) {
      recentOrders.push(normalizeRecentOrder(bundle.recentOrders[i]!, i, account.id, accountName, brokerageName));
    }

    if (bundle.transactions) {
      const txRows = Array.isArray(bundle.transactions.data) ? bundle.transactions.data : [];
      for (let i = 0; i < txRows.length; i++) {
        transactions.push(normalizeTransaction(txRows[i]!, i, account.id, accountName, brokerageName));
      }
      if (typeof bundle.transactions.pagination?.total === "number") {
        transactionsTotalCount += bundle.transactions.pagination.total;
        hasPaginationTotal = true;
      }
    }

    const estimatedBaseNetValue =
      reportedNetValue !== null
        ? roundMoney(reportedNetValue.amount * primaryRate)
        : balances || bundle.positions.length > 0
          ? roundMoney(positionsMarketValueBaseSum + accountCashBase - accountMarginDebtBase)
          : null;

    if (estimatedBaseNetValue !== null) {
      totalEstimatedEquity += estimatedBaseNetValue;
    }
    totalCashBase += accountCashBase;
    totalMarginDebtBase += accountMarginDebtBase;

    const balancesAsOf = balances?.data_freshness?.as_of ?? null;
    const isStale =
      isTimestampStale(balancesAsOf, retrievedAtMs, staleAfterHours) ||
      isTimestampStale(bundle.positionsAsOf, retrievedAtMs, staleAfterHours);

    accounts.push({
      accountId: account.id || `account:${accounts.length}`,
      connectionId: account.connection_id || "",
      brokerageName,
      kind: account.kind || "unknown",
      displayName: accountName,
      maskedNumber: account.masked_account_number ?? "",
      status: account.status ?? null,
      isPaper: Boolean(account.is_paper),
      cashOrMargin,
      primaryCurrency,
      reportedNetValue,
      cashBalances,
      buyingPower,
      marginLoans,
      estimatedBaseNetValue,
      allocationPct: null,
      positionsCount: nonCashPositionsCount,
      balancesAsOf,
      positionsAsOf: bundle.positionsAsOf,
      recentOrdersAsOf: bundle.recentOrdersAsOf,
      isStale,
      partialErrors: accountErrorsMap.get(account.id) ?? [],
    });
  }

  const netEquity = roundMoney(totalEstimatedEquity);
  const accountDenom = netEquity > 0 ? netEquity : 0;
  for (const acct of accounts) {
    if (accountDenom > 0 && acct.estimatedBaseNetValue !== null) {
      acct.allocationPct = roundPct((acct.estimatedBaseNetValue / accountDenom) * 100);
    }
  }

  const weightDenominator =
    netEquity > 0 ? netEquity : Math.max(1, positions.reduce((s, p) => s + Math.abs(p.estimatedBaseMarketValue), 0));

  for (const pos of positions) {
    pos.weightPct = roundPct((pos.estimatedBaseMarketValue / weightDenominator) * 100);
  }
  positions.sort((a, b) => Math.abs(b.estimatedBaseMarketValue) - Math.abs(a.estimatedBaseMarketValue));

  recentOrders.sort((a, b) => (b.timePlaced ?? "").localeCompare(a.timePlaced ?? ""));
  transactions.sort((a, b) => b.date.localeCompare(a.date));

  const connections: PortfolioConnectionSummary[] = input.fetched.connections.map((c) => ({
    connectionId: c.id ?? "",
    brokerageSlug: c.brokerage?.slug || "unknown",
    brokerageName: c.brokerage?.display_name || c.brokerage?.name || c.name || "Brokerage",
    logoUrl: c.brokerage?.aws_s3_square_logo_url ?? c.brokerage?.aws_s3_logo_url ?? null,
    connectionType: c.type || "read",
    disabled: Boolean(c.disabled),
    disabledDate: c.disabled_date ?? null,
    accountsCount: accountCountByConnection.get(c.id ?? "") ?? 0,
  }));

  if (accounts.length === 0) {
    return {
      connections,
      accounts,
      snapshot: null,
      recentOrders,
      transactions,
      transactionsTotalCount: hasPaginationTotal ? transactionsTotalCount : null,
    };
  }

  const exposure = computeExposureBreakdown({
    positions,
    netEquity,
    cashTotal: roundMoney(totalCashBase),
    baseCurrency,
  });

  const margin = computeMarginBuffer({
    positions,
    netEquity,
    marginDebt: roundMoney(totalMarginDebtBase),
    buyingPower: hasBuyingPower ? roundMoney(totalBuyingPowerBase) : null,
    hasMarginAccount,
  });

  const stressTests = computeStressTests({
    positions,
    exposure,
    margin,
  });

  return {
    connections,
    accounts,
    snapshot: {
      schemaVersion: "user-portfolio-risk.v1",
      snapshotId: `live_${input.fetched.retrievedAt}`,
      userId: "personal",
      baseCurrency,
      asOf: input.fetched.retrievedAt,
      status: "ready",
      positions,
      exposure,
      margin,
      stressTests,
    },
    recentOrders,
    transactions,
    transactionsTotalCount: hasPaginationTotal ? transactionsTotalCount : null,
  };
}

export function computeExposureBreakdown(input: {
  positions: PortfolioPosition[];
  netEquity: number;
  cashTotal: number;
  baseCurrency: string;
}): ExposureBreakdown {
  let longExposure = 0;
  let shortExposure = 0;
  let optionPremiumValue = 0;
  let optionNotional = 0;
  let weightedBetaNumerator = 0;
  let dayPnlBaseSum = 0;
  let totalPositions = 0;
  let coveredPositions = 0;
  let totalOptions = 0;
  let coveredOptions = 0;

  const sectorTotals: Record<string, number> = {};
  const assetTotals: Record<string, number> = {};
  const currencyTotals: Record<string, number> = {};
  const underlyingMap = new Map<string, UnderlyingExposure>();

  for (const pos of input.positions) {
    if (pos.cashEquivalent) {
      assetTotals.cash_equivalent = (assetTotals.cash_equivalent ?? 0) + Math.abs(pos.estimatedBaseMarketValue);
      continue;
    }

    totalPositions++;
    if (pos.assetType === "option") totalOptions++;
    if (typeof pos.dayPnl === "number" && Number.isFinite(pos.dayPnl * pos.fxRateToBase) && pos.fxRateToBase > 0) {
      dayPnlBaseSum += pos.dayPnl * pos.fxRateToBase;
      coveredPositions++;
      if (pos.assetType === "option") coveredOptions++;
    }

    if (pos.estimatedBaseMarketValue >= 0) {
      longExposure += pos.estimatedBaseMarketValue;
    } else {
      shortExposure += Math.abs(pos.estimatedBaseMarketValue);
    }

    if (pos.assetType === "option" && pos.optionDetails) {
      optionPremiumValue += pos.estimatedBaseMarketValue;
      optionNotional += Math.abs(pos.optionDetails.notionalValue);
    }

    if (pos.beta !== null) {
      const betaBase =
        pos.assetType === "option" && pos.optionDetails
          ? pos.optionDetails.notionalValue * 0.5
          : pos.estimatedBaseMarketValue;
      weightedBetaNumerator += betaBase * pos.beta;
    }

    const sectorKey = pos.sector || "未分类";
    sectorTotals[sectorKey] = (sectorTotals[sectorKey] ?? 0) + Math.abs(pos.estimatedBaseMarketValue);
    assetTotals[pos.assetType] = (assetTotals[pos.assetType] ?? 0) + Math.abs(pos.estimatedBaseMarketValue);
    currencyTotals[pos.currency] = (currencyTotals[pos.currency] ?? 0) + Math.abs(pos.estimatedBaseMarketValue);

    const underlyingTicker = pos.optionDetails?.underlyingTicker ?? pos.ticker;
    const existing = underlyingMap.get(underlyingTicker) ?? {
      ticker: underlyingTicker,
      equityValue: 0,
      optionMarketValue: 0,
      optionNotionalExposure: 0,
      combinedValue: 0,
      weightPct: 0,
      covered: Boolean(pos.researchLink?.covered),
    };
    if (pos.assetType === "option" && pos.optionDetails) {
      existing.optionMarketValue += pos.estimatedBaseMarketValue;
      existing.optionNotionalExposure += pos.optionDetails.notionalValue;
    } else {
      existing.equityValue += pos.estimatedBaseMarketValue;
    }
    existing.combinedValue = roundMoney(existing.equityValue + existing.optionMarketValue);
    if (pos.researchLink?.covered) existing.covered = true;
    underlyingMap.set(underlyingTicker, existing);
  }

  if (input.cashTotal > 0) {
    assetTotals.cash = (assetTotals.cash ?? 0) + input.cashTotal;
    currencyTotals[input.baseCurrency] = (currencyTotals[input.baseCurrency] ?? 0) + input.cashTotal;
  }

  const grossExposure = roundMoney(longExposure + shortExposure);
  const netExposure = roundMoney(longExposure - shortExposure);
  const denom = input.netEquity > 0 ? input.netEquity : Math.max(1, grossExposure);

  const underlyingExposures = [...underlyingMap.values()]
    .map((item) => ({
      ...item,
      equityValue: roundMoney(item.equityValue),
      optionMarketValue: roundMoney(item.optionMarketValue),
      optionNotionalExposure: roundMoney(item.optionNotionalExposure),
      weightPct: roundPct((Math.abs(item.combinedValue) / denom) * 100),
    }))
    .sort((a, b) => Math.abs(b.combinedValue) - Math.abs(a.combinedValue));

  const weightsDesc = underlyingExposures.map((u) => Math.max(0, u.weightPct));
  const top1WeightPct = roundPct(weightsDesc[0] ?? 0);
  const top5WeightPct = roundPct(weightsDesc.slice(0, 5).reduce((sum, w) => sum + w, 0));
  const hhi = roundPct(weightsDesc.reduce((sum, w) => sum + (w / 100) * (w / 100), 0) * 10000);

  const toPctRecord = (totals: Record<string, number>, divisor: number): Record<string, number> => {
    const out: Record<string, number> = {};
    const safeDiv = divisor > 0 ? divisor : 1;
    for (const [key, val] of Object.entries(totals).sort((a, b) => b[1] - a[1])) {
      if (val > 0) out[key] = roundPct((val / safeDiv) * 100);
    }
    return out;
  };

  const assetTotalSum = Object.values(assetTotals).reduce((s, v) => s + v, 0);
  const currencyTotalSum = Object.values(currencyTotals).reduce((s, v) => s + v, 0);
  const weightedBeta = input.netEquity > 0 ? roundMoney(weightedBetaNumerator / input.netEquity) : 0;

  // Even complete marks cannot reconstruct opening NAV, closed trades, fees,
  // cash flows or FX translation from a current snapshot and paged activities.
  return {
    netEquity: roundMoney(input.netEquity),
    grossExposure,
    netExposure,
    longExposure: roundMoney(longExposure),
    shortExposure: roundMoney(shortExposure),
    cashTotal: roundMoney(input.cashTotal),
    cashWeightPct: roundPct((input.cashTotal / denom) * 100),
    dayPnl: null,
    dayChangePct: null,
    dayEstimate: {
      basis: "current_positions_constant_fx",
      pnlBase: coveredPositions ? roundMoney(dayPnlBaseSum) : null,
      coveredPositions, totalPositions, coveredOptions, totalOptions,
    },
    optionPremiumValue: roundMoney(optionPremiumValue),
    optionNotional: roundMoney(optionNotional),
    top1WeightPct,
    top5WeightPct,
    hhi,
    sectorWeights: toPctRecord(sectorTotals, grossExposure),
    assetClassWeights: toPctRecord(assetTotals, assetTotalSum),
    currencyWeights: toPctRecord(currencyTotals, currencyTotalSum),
    factorExposures: {
      portfolio_beta: weightedBeta,
      net_leverage_ratio: input.netEquity > 0 ? roundMoney(netExposure / input.netEquity) : 0,
      gross_leverage_ratio: input.netEquity > 0 ? roundMoney(grossExposure / input.netEquity) : 0,
      option_notional_pct: roundPct((optionNotional / denom) * 100),
    },
    underlyingExposures,
  };
}

export function computeMarginBuffer(input: {
  positions: PortfolioPosition[];
  netEquity: number;
  marginDebt: number;
  buyingPower: number | null;
  hasMarginAccount: boolean;
}): MarginBufferStatus {
  const equity = roundMoney(input.netEquity);
  const marginDebt = roundMoney(Math.max(0, input.marginDebt));

  if (!input.hasMarginAccount && marginDebt <= 0) {
    return {
      equity,
      marginDebt: 0,
      buyingPower: input.buyingPower,
      maintenanceRequirement: 0,
      excessLiquidity: equity,
      leverageRatio: 1,
      basis: "cash_only",
      status: "healthy",
    };
  }

  let estimatedMaint = 0;
  for (const pos of input.positions) {
    if (pos.cashEquivalent) continue;
    if (pos.assetType === "option" && pos.optionDetails) {
      if (pos.quantity < 0) {
        estimatedMaint += Math.abs(pos.optionDetails.notionalValue) * 0.2;
      }
      continue;
    }
    if (pos.estimatedBaseMarketValue >= 0) {
      estimatedMaint += pos.estimatedBaseMarketValue * 0.25;
    } else {
      estimatedMaint += Math.abs(pos.estimatedBaseMarketValue) * 0.3;
    }
  }

  const maintenanceRequirement = roundMoney(estimatedMaint);
  const excessLiquidity = roundMoney(equity - maintenanceRequirement);
  const grossPositionValue = input.positions
    .filter((p) => !p.cashEquivalent)
    .reduce((s, p) => s + Math.abs(p.estimatedBaseMarketValue), 0);
  const leverageRatio = equity > 0 ? roundMoney(grossPositionValue / equity) : 0;

  let status: MarginBufferStatus["status"] = "healthy";
  if (excessLiquidity <= 0 || (equity > 0 && maintenanceRequirement / equity >= 0.85)) {
    status = "breach";
  } else if (equity > 0 && (maintenanceRequirement / equity >= 0.6 || leverageRatio >= 1.5)) {
    status = "watch";
  }

  return {
    equity,
    marginDebt,
    buyingPower: input.buyingPower,
    maintenanceRequirement,
    excessLiquidity,
    leverageRatio,
    basis: "estimated_reg_t",
    status,
  };
}

export function computeStressTests(input: {
  positions: PortfolioPosition[];
  exposure: ExposureBreakdown;
  margin: MarginBufferStatus;
}): StressTestResult[] {
  const equity = input.margin.equity;
  if (equity <= 0 || input.positions.length === 0) {
    return [
      { scenarioId: "market_pullback_15", label: "大盘温和回调 −15%", estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
      { scenarioId: "growth_tech_25", label: "高弹性成长回撤 −25%", estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
      { scenarioId: "systemic_crash_30", label: "系统性流动性冲击 −30%", estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
      { scenarioId: "rates_up_vol_spike", label: "利率上行 +100bp 与波动率飙升", estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
    ];
  }

  const simulate = (
    scenarioId: string,
    label: string,
    shockFn: (pos: PortfolioPosition) => number,
  ): StressTestResult => {
    let pnl = 0;
    for (const pos of input.positions) {
      if (pos.cashEquivalent) continue;
      pnl += shockFn(pos);
    }
    const estimatedPnl = roundMoney(pnl);
    const estimatedDrawdownPct = roundPct((estimatedPnl / equity) * 100);
    const postShockEquity = equity + estimatedPnl;
    const postMaint = Math.max(0, input.margin.maintenanceRequirement + estimatedPnl * 0.25);
    const marginUtilizationAfterShock =
      input.margin.basis === "cash_only"
        ? null
        : postShockEquity > 0
          ? roundPct((postMaint / postShockEquity) * 100)
          : 100;
    return {
      scenarioId,
      label,
      estimatedDrawdownPct,
      estimatedPnl,
      marginUtilizationAfterShock,
    };
  };

  const optionShockPnl = (pos: PortfolioPosition, shockPct: number, deltaCall: number, deltaPut: number): number => {
    const details = pos.optionDetails!;
    const deltaMagnitude = details.optionType === "call" ? deltaCall : deltaPut;
    // details.notionalValue already encodes option sign (positive for long call / short put, negative for long put / short call)
    const rawPnl = details.notionalValue * deltaMagnitude * shockPct;
    if (pos.quantity > 0) {
      return Math.max(-Math.abs(pos.estimatedBaseMarketValue), rawPnl);
    }
    return rawPnl;
  };

  return [
    simulate("market_pullback_15", "大盘温和回调 −15%", (pos) => {
      const beta = pos.beta ?? 1;
      if (pos.assetType === "option" && pos.optionDetails) {
        return optionShockPnl(pos, -0.15 * beta, 0.55, 0.45);
      }
      return pos.estimatedBaseMarketValue * -0.15 * beta;
    }),
    simulate("growth_tech_25", "高弹性成长回撤 −25%", (pos) => {
      const beta = pos.beta ?? 1;
      const growthTilt = beta >= 1.15 ? 1.2 : 0.75;
      if (pos.assetType === "option" && pos.optionDetails) {
        return optionShockPnl(pos, -0.25 * growthTilt, 0.6, 0.45);
      }
      return pos.estimatedBaseMarketValue * -0.25 * growthTilt;
    }),
    simulate("systemic_crash_30", "系统性流动性冲击 −30%", (pos) => {
      const beta = Math.max(0.8, pos.beta ?? 1);
      if (pos.assetType === "option" && pos.optionDetails) {
        return optionShockPnl(pos, -0.3 * beta, 0.65, 0.55);
      }
      return pos.estimatedBaseMarketValue * -0.3 * beta;
    }),
    simulate("rates_up_vol_spike", "利率上行 +100bp 与波动率飙升", (pos) => {
      const beta = pos.beta ?? 1;
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * -0.06;
      if (pos.assetType === "option") {
        return pos.estimatedBaseMarketValue * (pos.quantity >= 0 ? 0.12 : -0.35);
      }
      return pos.estimatedBaseMarketValue * -0.08 * beta;
    }),
  ];
}

const CYCLICAL_SECTOR_PATTERN = /financial|industrial|consumer cyclical|consumer discretionary|energy|materials|real estate|bank|semiconductor/i;
const DEFENSIVE_SECTOR_PATTERN = /utilities|healthcare|health care|consumer defensive|consumer staples|staples/i;

export function computePortfolioMacroStressTests(input: {
  positions: PortfolioPosition[];
  exposure: ExposureBreakdown;
  margin: MarginBufferStatus | null;
  marketContext?: PortfolioMarketContext | null;
}): StressTestResult[] {
  const equity = input.margin?.equity ?? input.exposure.netEquity;
  const isInverted = Boolean(input.marketContext?.yieldCurveInverted);
  const isUninverting = input.marketContext?.yieldCurveStatus === "bull_steepening_uninvert";
  const inversionLabel = isInverted
    ? "收益率倒挂衰退传导（当前倒挂 · 权益 −20% / 长债 +6%）"
    : isUninverting
      ? "收益率倒挂衰退传导（当前解倒挂窗口 · 权益 −20% / 长债 +6%）"
      : "收益率倒挂衰退传导情景（权益 −20% / 长债 +6%）";

  if (equity <= 0 || input.positions.length === 0) {
    return [
      { scenarioId: "yield_curve_inversion_recession", label: inversionLabel, estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
      { scenarioId: "credit_spread_widening_repricing", label: "信用利差走阔与风险溢价跳升（HY +220bp）", estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null },
    ];
  }

  const simulateMacro = (
    scenarioId: string,
    label: string,
    shockFn: (pos: PortfolioPosition) => number,
  ): StressTestResult => {
    let pnl = 0;
    for (const pos of input.positions) {
      if (pos.cashEquivalent) continue;
      pnl += shockFn(pos);
    }
    const estimatedPnl = roundMoney(pnl);
    const estimatedDrawdownPct = roundPct((estimatedPnl / equity) * 100);
    const postShockEquity = equity + estimatedPnl;
    const baseMaint = input.margin?.maintenanceRequirement ?? 0;
    const postMaint = Math.max(0, baseMaint + estimatedPnl * 0.25);
    const marginUtilizationAfterShock =
      !input.margin || input.margin.basis === "cash_only"
        ? null
        : postShockEquity > 0
          ? roundPct((postMaint / postShockEquity) * 100)
          : 100;
    return {
      scenarioId,
      label,
      estimatedDrawdownPct,
      estimatedPnl,
      marginUtilizationAfterShock,
    };
  };

  const optionShockPnl = (pos: PortfolioPosition, shockPct: number, deltaCall: number, deltaPut: number): number => {
    const details = pos.optionDetails!;
    const deltaMagnitude = details.optionType === "call" ? deltaCall : deltaPut;
    const rawPnl = details.notionalValue * deltaMagnitude * shockPct;
    if (pos.quantity > 0) {
      return Math.max(-Math.abs(pos.estimatedBaseMarketValue), rawPnl);
    }
    return rawPnl;
  };

  return [
    simulateMacro("yield_curve_inversion_recession", inversionLabel, (pos) => {
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * 0.06;
      const beta = Math.max(0.75, pos.beta ?? 1);
      const sector = pos.sector ?? "";
      const sectorMult = CYCLICAL_SECTOR_PATTERN.test(sector)
        ? 1.15
        : DEFENSIVE_SECTOR_PATTERN.test(sector)
          ? 0.72
          : 1.0;
      const baseShock = pos.assetType === "crypto" ? -0.32 : -0.2 * beta * sectorMult;
      if (pos.assetType === "option" && pos.optionDetails) {
        return optionShockPnl(pos, baseShock, 0.6, 0.5);
      }
      return pos.estimatedBaseMarketValue * baseShock;
    }),
    simulateMacro("credit_spread_widening_repricing", "信用利差走阔与风险溢价跳升（HY +220bp）", (pos) => {
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * -0.025;
      const beta = Math.max(0.8, pos.beta ?? 1);
      const baseShock = pos.assetType === "crypto" ? -0.24 : -0.14 * beta;
      if (pos.assetType === "option" && pos.optionDetails) {
        return optionShockPnl(pos, baseShock, 0.55, 0.45);
      }
      return pos.estimatedBaseMarketValue * baseShock;
    }),
  ];
}
