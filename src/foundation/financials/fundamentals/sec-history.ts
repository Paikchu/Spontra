import { parseJson } from "../../storage/d1-support.ts";
import { hashString, type HistoricalObservation, type SecCanonicalSeriesId, type SecHistorySnapshot } from "./sec-history-types.ts";

const COMPANY_FACTS_REGISTRY_VERSION = "sec-canonical-series.v7";

type RegistryEntry = {
  seriesId: SecCanonicalSeriesId;
  concepts: string[];
};

const SEC_CANONICAL_SERIES_REGISTRY: RegistryEntry[] = [
  { seriesId: "revenue", concepts: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"] },
  { seriesId: "gross_profit", concepts: ["GrossProfit"] },
  { seriesId: "operating_income", concepts: ["OperatingIncomeLoss"] },
  { seriesId: "net_income", concepts: ["NetIncomeLoss", "ProfitLoss"] },
  { seriesId: "diluted_eps", concepts: ["EarningsPerShareDiluted"] },
  { seriesId: "operating_cash_flow", concepts: ["NetCashProvidedByUsedInOperatingActivities"] },
  { seriesId: "capex", concepts: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsForAdditionsToPropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"] },
  { seriesId: "cash", concepts: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"] },
  { seriesId: "debt", concepts: ["LongTermDebtAndFinanceLeaseObligations", "LongTermDebt", "DebtAndFinanceLeaseObligations"] },
  { seriesId: "shares", concepts: ["CommonStockSharesOutstanding", "WeightedAverageNumberOfDilutedSharesOutstanding"] },
  { seriesId: "rpo", concepts: ["RevenueRemainingPerformanceObligation"] },
  { seriesId: "depreciation", concepts: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "Depreciation"] },
  { seriesId: "stock_compensation", concepts: ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"] },
  { seriesId: "buybacks", concepts: ["PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"] },
  { seriesId: "dividends", concepts: ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock", "PaymentsOfOrdinaryDividends"] },
  { seriesId: "equity_securities_gains", concepts: ["EquitySecuritiesFvNiGainLoss", "MarketableSecuritiesGainLoss", "EquitySecuritiesFvNiUnrealizedGainLoss"] },
  { seriesId: "interest_income", concepts: ["InvestmentIncomeInterest", "InterestIncomeOther", "InvestmentIncomeInterestAndDividend"] },
  { seriesId: "interest_expense", concepts: ["InterestExpenseNonoperating", "InterestExpense"] },
  { seriesId: "fx_gains", concepts: ["ForeignCurrencyTransactionGainLossBeforeTax"] },
  { seriesId: "total_assets", concepts: ["Assets"] },
  { seriesId: "total_liabilities", concepts: ["Liabilities"] },
  { seriesId: "equity", concepts: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] },
  { seriesId: "receivables", concepts: ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent"] },
  { seriesId: "inventory", concepts: ["InventoryNet"] },
  { seriesId: "long_term_debt", concepts: ["LongTermDebtNoncurrent", "LongTermDebt"] },
];

type CumulativeObservation = HistoricalObservation & { cumulativeDays?: number; conceptPriority?: number };

type RawObservation = {
  start?: unknown;
  end?: unknown;
  val?: unknown;
  accn?: unknown;
  filed?: unknown;
  form?: unknown;
  frame?: unknown;
  fy?: unknown;
  fp?: unknown;
};

export function normalizeCompanyFacts(ticker: string, payload: unknown): SecHistorySnapshot {
  const root = record(payload);
  const taxonomies = record(root?.facts);
  const observations: CumulativeObservation[] = [];
  for (const registry of SEC_CANONICAL_SERIES_REGISTRY) {
    for (const [priority, concept] of registry.concepts.entries()) {
      for (const [taxonomy, taxonomyValue] of Object.entries(taxonomies ?? {})) {
        const conceptRoot = record(record(taxonomyValue)?.[concept]);
        const units = record(conceptRoot?.units);
        for (const [unit, rawUnits] of Object.entries(units ?? {})) {
          if (!Array.isArray(rawUnits)) continue;
          for (const { raw, annualInstant } of latestRevisions(rawUnits, concept, unit)) {
            const normalized = normalizeObservation(ticker, registry.seriesId, taxonomy, concept, unit, raw, priority, annualInstant);
            if (normalized) observations.push(normalized);
          }
        }
      }
    }
  }
  const deduped = inReportingCurrency(chooseCanonicalConcept(observations));
  const reported = deduped.filter((item) => item.cumulativeDays === undefined).map(withoutCumulativeMarker);
  reported.push(...reported.filter((item) => item.periodScope === "annual" && !item.startDate)
    .map((item) => ({ ...item, periodScope: "quarter" as const, observationId: `${item.observationId}:quarter` })));
  const fromCumulative = deriveQuartersFromCumulative(ticker, deduped);
  const base = [...reported, ...fromCumulative];
  const derived = deriveObservations(ticker, base);
  const all = [...base, ...derived];
  return {
    registryVersion: COMPANY_FACTS_REGISTRY_VERSION,
    series: [...new Set(all.map((item) => item.seriesId))].sort().map((seriesId) => ({
      seriesId,
      quarters: all.filter((item) => item.seriesId === seriesId && item.periodScope === "quarter").sort(newestFirst).slice(0, 8),
      annual: all.filter((item) => item.seriesId === seriesId && item.periodScope === "annual").sort(newestFirst).slice(0, 5),
    })),
  };
}

function latestRevisions(values: unknown[], concept: string, unit: string): Array<{ raw: RawObservation; annualInstant: boolean }> {
  const revisions = new Map<string, { raw: RawObservation; annualInstant: boolean }>();
  for (const value of values) {
    const raw = record(value) as RawObservation | null;
    if (!raw || !/^(10-Q|10-K|20-F)(\/A)?$/.test(String(raw.form ?? ""))) continue;
    const key = `${concept}:${unit}:${String(raw.start ?? "instant")}:${String(raw.end ?? "")}`;
    const previous = revisions.get(key);
    const annualInstant = previous?.annualInstant === true || (raw.start === undefined && /^(10-K|20-F)(\/A)?$/.test(String(raw.form ?? "")));
    revisions.set(key, { raw: !previous || revisionKey(raw) > revisionKey(previous.raw) ? raw : previous.raw, annualInstant });
  }
  return [...revisions.values()];
}

function normalizeObservation(
  ticker: string,
  seriesId: SecCanonicalSeriesId,
  taxonomy: string,
  concept: string,
  unit: string,
  raw: RawObservation,
  conceptPriority: number,
  annualInstant: boolean,
): CumulativeObservation | null {
  const endDate = isoDate(raw.end);
  const startDate = isoDate(raw.start);
  const value = numericText(raw.val);
  const sourceAccession = String(raw.accn ?? "").trim();
  const sourceFiledAt = isoDate(raw.filed);
  if (!endDate || (raw.start !== undefined && !startDate) || value === null || !sourceAccession || !sourceFiledAt) return null;
  const durationDays = startDate ? daysBetween(startDate, endDate) : null;
  if (durationDays !== null && (durationDays < 60 || durationDays > 380)) return null;
  const annual = durationDays !== null ? durationDays >= 330 : annualInstant;
  const cumulativeDays = durationDays !== null && durationDays > 130 && !annual ? durationDays : undefined;
  const periodScope = annual ? "annual" : "quarter";
  const currency = /^(USD|EUR|GBP|JPY|CNY|CAD|AUD)(?:\/shares)?$/i.exec(unit)?.[1]?.toUpperCase();
  const observationKey = `${ticker}:${seriesId}:${unit}:${startDate ?? "instant"}:${endDate}:${sourceAccession}`;
  return {
    observationId: `xbrl:${hashString(observationKey)}${annual && !startDate ? ":annual" : ""}`,
    seriesId,
    metricKey: seriesId,
    value,
    unit,
    currency,
    basis: "gaap",
    periodScope,
    startDate: startDate ?? undefined,
    endDate,
    sourceAccession,
    sourceFiledAt,
    sourceVersion: COMPANY_FACTS_REGISTRY_VERSION,
    qualityStatus: "validated_xbrl",
    xbrlConcept: `${taxonomy}:${concept}`,
    conceptPriority,
    ...(cumulativeDays === undefined ? {} : { cumulativeDays }),
  };
}

function chooseCanonicalConcept(observations: CumulativeObservation[]): CumulativeObservation[] {
  const selected = new Map<string, CumulativeObservation>();
  for (const observation of observations) {
    const key = `${observation.seriesId}:${observation.periodScope}:${observation.startDate ?? "instant"}:${observation.endDate}:${observation.unit}`;
    const previous = selected.get(key);
    const priority = observation.conceptPriority ?? 99;
    const previousPriority = previous?.conceptPriority ?? 99;
    if (!previous || priority < previousPriority || (priority === previousPriority && observation.sourceFiledAt > previous.sourceFiledAt)) selected.set(key, observation);
  }
  return [...selected.values()].map((observation) => {
    const { conceptPriority, ...withoutPriority } = observation;
    void conceptPriority;
    return withoutPriority;
  });
}

/**
 * One currency per series: the one its newest filing reports in.
 */
export function inReportingCurrency<T extends { seriesId: string; unit: string; sourceFiledAt: string }>(observations: T[]): T[] {
  const money = (observation: T) => /^([A-Z]{3})(?:\/shares)?$/.exec(observation.unit)?.[1];
  const current = new Map<string, { currency: string; filedAt: string }>();
  for (const observation of observations) {
    const currency = money(observation);
    if (!currency) continue;
    const seen = current.get(observation.seriesId);
    if (!seen || observation.sourceFiledAt > seen.filedAt) current.set(observation.seriesId, { currency, filedAt: observation.sourceFiledAt });
  }
  return observations.filter((observation) => { const currency = money(observation); return !currency || currency === current.get(observation.seriesId)?.currency; });
}

function withoutCumulativeMarker(observation: CumulativeObservation): HistoricalObservation {
  const { cumulativeDays, ...rest } = observation;
  void cumulativeDays;
  return rest;
}

function deriveQuartersFromCumulative(ticker: string, observations: CumulativeObservation[]): HistoricalObservation[] {
  const reportedQuarters = new Set(observations
    .filter((item) => item.cumulativeDays === undefined && item.periodScope === "quarter")
    .map((item) => `${item.seriesId}:${item.endDate}:${item.unit}`));
  const groups = new Map<string, CumulativeObservation[]>();
  for (const observation of observations) {
    if (!observation.startDate || observation.seriesId === "diluted_eps" || observation.seriesId === "shares") continue;
    const key = `${observation.seriesId}:${observation.unit}:${observation.currency ?? ""}:${observation.xbrlConcept}:${observation.startDate}`;
    groups.set(key, [...(groups.get(key) ?? []), observation]);
  }
  const derived: HistoricalObservation[] = [];
  for (const group of groups.values()) {
    const ordered = [...group].sort((left, right) => left.endDate.localeCompare(right.endDate));
    for (const [index, current] of ordered.entries()) {
      const previous = ordered[index - 1];
      if ((current.cumulativeDays === undefined && current.periodScope !== "annual") || !previous) continue;
      if (reportedQuarters.has(`${current.seriesId}:${current.endDate}:${current.unit}`)) continue;
      const gap = daysBetween(previous.endDate, current.endDate);
      if (gap < 60 || gap > 130) continue;
      const value = numericDifference(current.value, previous.value);
      if (value === null) continue;
      const formula = `${current.seriesId}[${current.startDate}..${current.endDate}] - ${current.seriesId}[${previous.startDate}..${previous.endDate}]`;
      derived.push({
        ...derivedObservation(ticker, current.seriesId, "quarter", current.endDate, current, value, current.unit, formula),
        startDate: dayAfter(previous.endDate),
      });
    }
  }
  return derived;
}

function numericDifference(current: string, previous: string): string | null {
  const left = Number(current);
  const right = Number(previous);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  return String(left - right);
}

function dayAfter(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function deriveObservations(ticker: string, observations: HistoricalObservation[]): HistoricalObservation[] {
  const derived: HistoricalObservation[] = [];
  for (const scope of ["quarter", "annual"] as const) {
    const dates = [...new Set(observations.filter((item) => item.periodScope === scope).map((item) => item.endDate))];
    for (const endDate of dates) {
      deriveRatio(ticker, observations, derived, scope, endDate, "gross_margin", "gross_profit", "revenue");
      deriveRatio(ticker, observations, derived, scope, endDate, "operating_margin", "operating_income", "revenue");
      deriveDifference(ticker, observations, derived, scope, endDate, "free_cash_flow", "operating_cash_flow", "capex");
    }
  }
  return derived;
}

function deriveRatio(
  ticker: string,
  observations: HistoricalObservation[],
  output: HistoricalObservation[],
  scope: "quarter" | "annual",
  endDate: string,
  seriesId: "gross_margin" | "operating_margin",
  numeratorId: SecCanonicalSeriesId,
  denominatorId: SecCanonicalSeriesId,
) {
  const [numerator, denominator] = compatiblePair(observations, scope, endDate, numeratorId, denominatorId);
  const numeratorValue = numerator ? Number(numerator.value) : NaN;
  const denominatorValue = denominator ? Number(denominator.value) : NaN;
  if (!numerator || !denominator || !Number.isFinite(numeratorValue) || !Number.isFinite(denominatorValue) || denominatorValue === 0) return;
  output.push(derivedObservation(ticker, seriesId, scope, endDate, numerator, String(numeratorValue / denominatorValue), "ratio", `${numeratorId}/${denominatorId}`));
}

function deriveDifference(
  ticker: string,
  observations: HistoricalObservation[],
  output: HistoricalObservation[],
  scope: "quarter" | "annual",
  endDate: string,
  seriesId: "free_cash_flow",
  minuendId: SecCanonicalSeriesId,
  subtrahendId: SecCanonicalSeriesId,
) {
  const [minuend, subtrahend] = compatiblePair(observations, scope, endDate, minuendId, subtrahendId);
  const left = minuend ? Number(minuend.value) : NaN;
  const right = subtrahend ? Number(subtrahend.value) : NaN;
  if (!minuend || !subtrahend || !Number.isFinite(left) || !Number.isFinite(right)) return;
  output.push(derivedObservation(ticker, seriesId, scope, endDate, minuend, String(left - right), minuend.unit, `${minuendId}-${subtrahendId}`));
}

function compatiblePair(
  observations: HistoricalObservation[],
  scope: "quarter" | "annual",
  endDate: string,
  leftId: SecCanonicalSeriesId,
  rightId: SecCanonicalSeriesId,
): [HistoricalObservation | undefined, HistoricalObservation | undefined] {
  const left = observations.find((item) => item.seriesId === leftId && item.periodScope === scope && item.endDate === endDate);
  const right = observations.find((item) => item.seriesId === rightId && item.periodScope === scope && item.endDate === endDate && item.startDate === left?.startDate);
  if (!left || !right || left.unit !== right.unit || (left.currency ?? "") !== (right.currency ?? "")) return [undefined, undefined];
  return [left, right];
}

function derivedObservation(
  ticker: string,
  seriesId: SecCanonicalSeriesId,
  periodScope: "quarter" | "annual",
  endDate: string,
  source: HistoricalObservation,
  value: string,
  unit: string,
  formula: string,
): HistoricalObservation {
  return {
    observationId: `derived:${hashString(`${ticker}:${seriesId}:${periodScope}:${endDate}:${unit}:${formula}`)}`,
    seriesId,
    metricKey: seriesId,
    value,
    unit,
    currency: unit === "ratio" ? undefined : source.currency,
    basis: "derived",
    periodScope,
    startDate: source.startDate,
    endDate,
    sourceAccession: source.sourceAccession,
    sourceFiledAt: source.sourceFiledAt,
    sourceVersion: COMPANY_FACTS_REGISTRY_VERSION,
    qualityStatus: "validated_xbrl",
    derivationFormula: formula,
  };
}

function revisionKey(raw: RawObservation): string {
  return `${String(raw.filed ?? "")}:${String(raw.accn ?? "")}`;
}

function numericText(value: unknown): string | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? String(value) : null;
}

function isoDate(value: unknown): string | null {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const timestamp = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === text ? text : null;
}

function daysBetween(start: string, end: string): number {
  return Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86_400_000) + 1;
}

function newestFirst(left: HistoricalObservation, right: HistoricalObservation): number {
  return right.endDate.localeCompare(left.endDate) || right.sourceFiledAt.localeCompare(left.sourceFiledAt);
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

export function historyFromRows(rows: Array<{
  observationId: string; seriesId: HistoricalObservation["seriesId"]; metricKey: string; value: string; unit: string; currency: string;
  basis: "gaap" | "derived"; startDate: string | null; endDate: string; sourceAccession: string; sourceFiledAt: string; sourceVersion: string;
  xbrlConcept: string; derivationFormula: string; dimensions: string;
}>): SecHistorySnapshot {
  const observations: HistoricalObservation[] = inReportingCurrency(rows).flatMap((row) => {
    const dimensions = parseJson<{ periodScope?: "quarter" | "annual" }>(row.dimensions);
    const periodScope = dimensions?.periodScope;
    if (periodScope !== "quarter" && periodScope !== "annual") return [];
    return [{
      observationId: row.observationId,
      seriesId: row.seriesId,
      metricKey: row.metricKey,
      value: row.value,
      unit: row.unit,
      currency: row.currency || undefined,
      basis: row.basis,
      periodScope,
      startDate: row.startDate ?? undefined,
      endDate: row.endDate,
      sourceAccession: row.sourceAccession,
      sourceFiledAt: row.sourceFiledAt,
      sourceVersion: row.sourceVersion,
      qualityStatus: "validated_xbrl",
      xbrlConcept: row.xbrlConcept || undefined,
      derivationFormula: row.derivationFormula || undefined,
    }];
  });
  return {
    registryVersion: observations[0]?.sourceVersion ?? "sec-canonical-series.v1",
    series: [...new Set(observations.map((item) => item.seriesId))].map((seriesId) => ({
      seriesId,
      quarters: observations.filter((item) => item.seriesId === seriesId && item.periodScope === "quarter").slice(0, 8),
      annual: observations.filter((item) => item.seriesId === seriesId && item.periodScope === "annual").slice(0, 5),
    })),
  };
}
