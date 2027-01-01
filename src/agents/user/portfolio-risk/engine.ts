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
  isEtf?: boolean;
};

export type NormalizePersonalPortfolioInput = {
  fetched: SnapTradeFetchedPortfolio;
  baseCurrency: string;
  fxRatesToBase: Record<string, number>;
  fxFallbackCurrencies?: ReadonlySet<string>;
  enrichments?: Record<string, TickerEnrichment>;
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

const EQUITY_LIKE_KINDS = new Set(["stock", "preferred_stock", "adr"]);
const ETF_DESCRIPTION_PATTERN =
  /(^|[\s(/\-,])(etf|etp|etn|exchange[\s-]+traded[\s-]+(?:fund|product|note)|index[\s-]+fund|mutual[\s-]+fund|closed[\s-]+end[\s-]+fund|ucits|ishares|spdr|proshares|direxion|roundhill|vaneck|wisdomtree|krane\s*shares|yieldmax)($|[\s)/\-,])|\b(?:invesco|vanguard|schwab|fidelity|first\s+trust|global\s+x)\b.*\b(?:trust|fund|shares|etf)\b|\b(?:silver|gold|bitcoin|ether|ethereum|treasury\s+bond)\s+trust\b/i;

export function isEtfDescription(description: string | null | undefined): boolean {
  return Boolean(description && ETF_DESCRIPTION_PATTERN.test(description));
}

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

function mapAssetType(instrument: Instrument, isKnownEtf = false): PortfolioAssetType {
  const kind = instrument.kind.toLowerCase();
  if (kind === "option" || kind === "future_option") return "option";
  if (kind === "etf" || kind === "cef") return "etf";
  if (kind === "crypto") return "crypto";
  if (kind === "cash") return "cash";
  if (kind === "bond") return "bond";
  if (kind === "tokenized_asset") {
    const underlyingKind = strProp(asRecord(asRecord(instrument)?.underlying_instrument), "kind")?.toLowerCase();
    if (underlyingKind === "etf" || isKnownEtf) return "etf";
    if (underlyingKind === "stock") {
      const description = strProp(instrument, "description");
      return description && ETF_DESCRIPTION_PATTERN.test(description) ? "etf" : "equity";
    }
    return "other";
  }
  if (isKnownEtf) return "etf";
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

function extractSymbolFromInstrument(instrument: Instrument | null | undefined): string {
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
  const usedFallbacks = new Set<string>();
  function fxRate(currency: string): number {
    const code = (currency || baseCurrency).trim().toUpperCase();
    if (!code || code === baseCurrency) return 1;
    const rate = input.fxRatesToBase[code];
    const valid = Number.isFinite(rate) && rate > 0;
    // Account-level values and margin loans may use a currency missing from the requested pairs.
    if (!valid || input.fxFallbackCurrencies?.has(code)) usedFallbacks.add(code);
    return valid ? rate : 1;
  }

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

  const underlyingPriceBaseMap = new Map<string, number>();
  const etfTickersInPortfolio = new Set<string>();
  for (const [ticker, enrichment] of Object.entries(enrichments)) {
    if (enrichment?.isEtf) etfTickersInPortfolio.add(normalizeSymbolTicker(ticker));
  }
  for (const bundle of input.fetched.accounts) {
    for (const pos of bundle.positions) {
      const ticker = extractSymbolFromInstrument(pos.instrument);
      const assetType = mapAssetType(pos.instrument, Boolean(ticker && enrichments[ticker]?.isEtf));
      if (assetType === "etf" && ticker) {
        etfTickersInPortfolio.add(ticker);
      }
      if (assetType === "equity" || assetType === "etf") {
        const price = parseDecimal(pos.price);
        if (ticker && price !== null && price > 0) {
          const cur = pos.currency ?? extractCurrencyFromInstrument(pos.instrument) ?? baseCurrency;
          underlyingPriceBaseMap.set(ticker, price * fxRate(cur));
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
    const reportedNetValue: PortfolioCurrencyAmount | null =
      reportedNetAmount !== null ? { currency: primaryCurrency, amount: roundMoney(reportedNetAmount) } : null;

    const cashBalances: PortfolioCurrencyAmount[] = [];
    let accountCashBase = 0;
    for (const entry of balances?.cash ?? []) {
      const amt = parseDecimal(entry.amount);
      if (amt === null) continue;
      const cur = (entry.currency || primaryCurrency).toUpperCase();
      cashBalances.push({ currency: cur, amount: roundMoney(amt) });
      accountCashBase += amt * fxRate(cur);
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
        totalBuyingPowerBase += amt * fxRate(cur);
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
        accountMarginDebtBase += positiveAmt * fxRate(cur);
      }
    }

    let positionsMarketValueBaseSum = 0;
    let nonCashPositionsCount = 0;

    for (let idx = 0; idx < bundle.positions.length; idx++) {
      const raw = bundle.positions[idx]!;
      const units = parseDecimal(raw.units) ?? 0;
      if (units === 0) continue;

      const rawSymbolTicker = extractSymbolFromInstrument(raw.instrument);
      const assetType = mapAssetType(raw.instrument, Boolean(rawSymbolTicker && enrichments[rawSymbolTicker]?.isEtf));
      const posCurrency = (
        raw.currency ??
        extractCurrencyFromInstrument(raw.instrument) ??
        primaryCurrency
      ).toUpperCase();
      const rate = fxRate(posCurrency);

      if (assetType === "cash") {
        const unitPrice = parseDecimal(raw.price) ?? 1;
        const alreadyReported = cashBalances.some((b) => b.currency === posCurrency);
        if (!alreadyReported) {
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
      const optionUnderlying = isOption ? asRecord(asRecord(raw.instrument)?.underlying) : null;
      const optionUnderlyingKind = strProp(optionUnderlying, "kind")?.toLowerCase();
      const optionUnderlyingDesc = strProp(optionUnderlying, "description");
      const optionUnderlyingIsEtf = isOption && (
        optionUnderlyingKind === "etf"
        || etfTickersInPortfolio.has(ticker)
        || Boolean(enrichment?.isEtf)
        || (optionUnderlyingDesc ? ETF_DESCRIPTION_PATTERN.test(optionUnderlyingDesc) : false)
      );
      const sector = assetType === "etf" || optionUnderlyingIsEtf
        ? "指数与 ETF"
        : (enrichment?.sector ?? (assetType === "crypto" ? "数字资产" : null));
      const beta = enrichment?.beta ?? defaultBetaForAsset(assetType, sector);

      let posDayPnl: number | null = null;
      let posDayChangePct: number | null = null;
      if (!raw.cash_equivalent && (assetType === "equity" || assetType === "etf" || assetType === "crypto")) {
        const quote = input.dailyQuotes?.[ticker];
        if (quote && quote.previousClose > 0 && (!quote.currency || quote.currency.toUpperCase() === posCurrency)) {
          const r = quote.changePct / 100;
          if (1 + r > 0.01) {
            posDayPnl = roundMoney(marketValueNative * (r / (1 + r)));
            posDayChangePct = roundPct(quote.changePct);
          }
        }
      }

      positionsMarketValueBaseSum += estimatedBaseMarketValue;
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
        fxRateUnavailable: usedFallbacks.has(posCurrency),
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
        ? roundMoney(reportedNetValue.amount * fxRate(primaryCurrency))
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
      baseCash: cashBalances.length && cashBalances.length >= (balances?.cash?.length ?? 0)
        && cashBalances.every(b => !usedFallbacks.has(b.currency)) ? roundMoney(accountCashBase) : null,
      baseMarginDebt: marginLoans && marginLoans.length === balances?.margin?.loan_balances?.length
        && marginLoans.every(b => !usedFallbacks.has(b.currency)) ? roundMoney(accountMarginDebtBase) : null,
      baseNetValueUnavailable: reportedNetValue ? usedFallbacks.has(primaryCurrency) : usedFallbacks.size > 0,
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
      fxFallbackCurrencies: [...usedFallbacks].sort(),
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
  let hasDayPnl = false;

  const sectorTotals: Record<string, number> = {};
  const assetTotals: Record<string, number> = {};
  const currencyTotals: Record<string, number> = {};
  const underlyingMap = new Map<string, UnderlyingExposure>();

  for (const pos of input.positions) {
    if (pos.cashEquivalent) {
      assetTotals.cash_equivalent = (assetTotals.cash_equivalent ?? 0) + Math.abs(pos.estimatedBaseMarketValue);
      continue;
    }

    if (typeof pos.dayPnl === "number" && Number.isFinite(pos.dayPnl)) {
      dayPnlBaseSum += pos.dayPnl * pos.fxRateToBase;
      hasDayPnl = true;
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

  const dayPnl = hasDayPnl ? roundMoney(dayPnlBaseSum) : null;
  const priorCloseEquity = input.netEquity - dayPnlBaseSum;
  const dayChangePct = hasDayPnl && priorCloseEquity > 0.01
    ? roundPct((dayPnlBaseSum / priorCloseEquity) * 100)
    : null;

  return {
    netEquity: roundMoney(input.netEquity),
    grossExposure,
    netExposure,
    longExposure: roundMoney(longExposure),
    shortExposure: roundMoney(shortExposure),
    cashTotal: roundMoney(input.cashTotal),
    cashWeightPct:
      input.netEquity > 0
        ? roundPct((input.cashTotal / input.netEquity) * 100)
        : input.cashTotal <= 0
          ? 0
          : roundPct((input.cashTotal / Math.max(1, grossExposure + Math.max(0, input.cashTotal))) * 100),
    dayPnl,
    dayChangePct,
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
    const grossCashOnly = input.positions
      .filter((p) => !p.cashEquivalent)
      .reduce((s, p) => s + Math.abs(p.estimatedBaseMarketValue), 0);
    return {
      equity,
      marginDebt: 0,
      buyingPower: input.buyingPower,
      maintenanceRequirement: 0,
      excessLiquidity: equity,
      leverageRatio: equity > 0 ? roundMoney(grossCashOnly / equity) : 0,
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

const CYCLICAL_SECTOR_PATTERN = /financial|industrial|consumer cyclical|consumer discretionary|energy|materials|real estate|bank|semiconductor/i;
const DEFENSIVE_SECTOR_PATTERN = /utilities|healthcare|health care|consumer defensive|consumer staples|staples/i;

function directionalShockPnl(pos: PortfolioPosition, shockPct: number, deltaCall: number, deltaPut: number): number {
  if (pos.assetType !== "option" || !pos.optionDetails) return pos.estimatedBaseMarketValue * shockPct;
  const details = pos.optionDetails;
  const deltaMagnitude = details.optionType === "call" ? deltaCall : deltaPut;
  // Notional already encodes both option type and side. The shocked premium cannot fall below zero.
  const rawPnl = details.notionalValue * deltaMagnitude * shockPct;
  const premium = Math.abs(pos.estimatedBaseMarketValue);
  return pos.quantity < 0 ? Math.min(premium, rawPnl) : Math.max(-premium, rawPnl);
}

type StressScenario = {
  label: string | ((context?: PortfolioMarketContext | null) => string);
  pnl: (position: PortfolioPosition) => number;
};

const ATTRIBUTED_SCENARIOS = {
  market_pullback_15: {
    label: "大盘 −15%",
    pnl: (pos) => directionalShockPnl(pos, -0.15 * (pos.beta ?? 1), 0.55, 0.45),
  },
  rates_up_vol_spike: {
    label: "利率 +100bp / 波动率上升",
    pnl(pos) {
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * -0.06;
      if (pos.assetType === "option") {
        // Apply the same premium shock to both sides of a contract.
        return pos.estimatedBaseMarketValue * 0.12;
      }
      return pos.estimatedBaseMarketValue * -0.08 * (pos.beta ?? 1);
    },
  },
  yield_curve_inversion_recession: {
    label: (context) => context?.yieldCurveInverted
      ? "权益 −20% / 债券 +6%（美债曲线当前倒挂）"
      : context?.yieldCurveStatus === "bull_steepening_uninvert"
        ? "权益 −20% / 债券 +6%（美债曲线解除倒挂）"
        : "权益 −20% / 债券 +6%",
    pnl(pos) {
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * 0.06;
      const beta = Math.max(0.75, pos.beta ?? 1);
      const sector = pos.sector ?? "";
      const sectorMult = CYCLICAL_SECTOR_PATTERN.test(sector)
        ? 1.15
        : DEFENSIVE_SECTOR_PATTERN.test(sector)
          ? 0.72
          : 1.0;
      const baseShock = pos.assetType === "crypto" ? -0.32 : -0.2 * beta * sectorMult;
      return directionalShockPnl(pos, baseShock, 0.6, 0.5);
    },
  },
  credit_spread_widening_repricing: {
    label: "高收益债利差 +220bp",
    pnl(pos) {
      if (pos.assetType === "bond") return pos.estimatedBaseMarketValue * -0.025;
      const beta = Math.max(0.8, pos.beta ?? 1);
      const baseShock = pos.assetType === "crypto" ? -0.24 : -0.14 * beta;
      return directionalShockPnl(pos, baseShock, 0.55, 0.45);
    },
  },
} satisfies Record<string, StressScenario>;

export type AttributedStressScenarioId = keyof typeof ATTRIBUTED_SCENARIOS;

const STRESS_SCENARIOS = {
  ...ATTRIBUTED_SCENARIOS,
  growth_tech_25: {
    label: "高弹性成长回撤 −25%",
    pnl(pos) {
      const growthTilt = (pos.beta ?? 1) >= 1.15 ? 1.2 : 0.75;
      return directionalShockPnl(pos, -0.25 * growthTilt, 0.6, 0.45);
    },
  },
  systemic_crash_30: {
    label: "系统性流动性冲击 −30%",
    pnl(pos) {
      const beta = Math.max(0.8, pos.beta ?? 1);
      return directionalShockPnl(pos, -0.3 * beta, 0.65, 0.55);
    },
  },
} satisfies Record<string, StressScenario>;

type StressInput = Pick<PortfolioRiskSnapshot, "positions" | "exposure" | "margin"> & {
  marketContext?: PortfolioMarketContext | null;
};
type PositionStressPnl = { position: PortfolioPosition; pnl: number };

function simulatePortfolioScenario(
  input: StressInput,
  scenarioId: keyof typeof STRESS_SCENARIOS,
  attribution?: PositionStressPnl[],
): StressTestResult {
  const { positions, margin } = input;
  const equity = margin?.equity ?? input.exposure.netEquity;
  const scenario = STRESS_SCENARIOS[scenarioId];
  const label = typeof scenario.label === "function" ? scenario.label(input.marketContext) : scenario.label;
  if (!Number.isFinite(equity) || equity <= 0 || !positions.length) {
    return { scenarioId, label, estimatedDrawdownPct: 0, estimatedPnl: 0, marginUtilizationAfterShock: null };
  }

  let pnl = 0;
  for (const position of positions) {
    if (position.cashEquivalent || position.assetType === "cash") continue;
    const before = pnl;
    pnl += scenario.pnl(position);
    if (attribution) {
      // Difference adjacent rounded totals so fractional cents reconcile with the portfolio.
      const cents = Math.round(pnl * 100) - Math.round(before * 100);
      attribution.push({ position, pnl: cents / 100 });
    }
  }
  const estimatedPnl = roundMoney(pnl);
  const estimatedDrawdownPct = roundPct((estimatedPnl / equity) * 100);
  const postShockEquity = equity + estimatedPnl;
  const postMaint = Math.max(0, (margin?.maintenanceRequirement ?? 0) + estimatedPnl * 0.25);
  const marginUtilizationAfterShock =
    !margin || margin.basis === "cash_only"
      ? null
      : postShockEquity > 0
        ? roundPct((postMaint / postShockEquity) * 100)
        : 100;
  return { scenarioId, label, estimatedDrawdownPct, estimatedPnl, marginUtilizationAfterShock };
}

export function computePortfolioStressAttribution(
  snapshot: PortfolioRiskSnapshot,
  scenarioId: AttributedStressScenarioId,
): { result: StressTestResult; positions: PositionStressPnl[] } | null {
  if (snapshot.status !== "ready" || !Object.hasOwn(ATTRIBUTED_SCENARIOS, scenarioId)) return null;
  const positions: PositionStressPnl[] = [];
  const result = simulatePortfolioScenario(snapshot, scenarioId, positions);
  if (!positions.length || !Number.isFinite(result.estimatedPnl)) return null;
  return { result, positions };
}

export function computeStressTests(input: StressInput): StressTestResult[] {
  return [
    simulatePortfolioScenario(input, "market_pullback_15"),
    simulatePortfolioScenario(input, "growth_tech_25"),
    simulatePortfolioScenario(input, "systemic_crash_30"),
    simulatePortfolioScenario(input, "rates_up_vol_spike"),
  ];
}

export function computePortfolioMacroStressTests(input: StressInput): StressTestResult[] {
  return [
    simulatePortfolioScenario(input, "yield_curve_inversion_recession"),
    simulatePortfolioScenario(input, "credit_spread_widening_repricing"),
  ];
}
