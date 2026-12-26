import type { ReleaseMetric, ReleaseSnapshot } from "../foundation/financials/data/release-facts.ts";
import { z } from "zod";
import { type BusinessFlowQuarter, type FlowMetric } from "../foundation/financials/business-flow-contract.ts";
import { FUNDAMENTAL_METRIC_CATALOG, FUNDAMENTAL_METRIC_LABEL_ZH } from "../foundation/financials/fundamental-metric-catalog.ts";
import type { FundamentalMetricKey, FundamentalsUnavailableReason, PublicFundamentalPoint, PublicFundamentalSeries } from "../foundation/financials/fundamentals-contract.ts";
import type { CapitalMetric, DerivedMetric, FindingEvidence, FindingPassage, FindingRef, FindingSpan } from "./findings-contract.ts";
import type { EventsPublication } from "../foundation/sec-filings/sec-events/events-contract.ts";
type PeersPublication = { schemaVersion: string; asOf?: string; companies: Record<string, unknown>; pairs?: unknown[] };
import type { BalanceSheet, CashFlowStatement, PublicCapitalStructure, RpoDisclosure } from "../foundation/financials/capital-structure-contract.ts";
import type { RevenueHistory, RevenueHistoryNode } from "../foundation/financials/revenue-history-contract.ts";
import { DEBT_DUE_12M_REF, scheduleBucketAt, scheduleBucketLabel, scheduleTotalAt } from "../foundation/financials/schedules.ts";
import type { Locale } from "./locale.ts";
import { DAY_MS, nominalFiscalMonth } from "./dates.ts";
import { balanceSheetFinancingFacts, NET_DEBT_LABEL, operatingExpenseNetDebt } from "../foundation/financials/runtime/lease-basis.ts";
import { resolveRpoWindows } from "../foundation/financials/rpo.ts";

export const CAPITAL_METRICS = [
  "operatingCashFlow", "capex", "freeCashFlow", "financing", "debtIssued", "debtRepaid", "equityIssued", "buybacks", "dividends",
  "acquisitions", "investmentsNet", "leasePrincipal", "depreciation", "stockCompensation", "interestPaid", "taxesPaid", "unpaidCapex", "leaseAssetsObtained",
  "totalAssets", "debt", "cash", "equity", "totalLiabilities", "currentAssets", "currentLiabilities", "receivables", "inventory", "productive", "leaseAssets", "intangibles", "investments", "leases", "customerAdvances", "payables", "deferredTax",
  "rpo", "rpoNext12MonthsShare",
] as const satisfies readonly CapitalMetric[];
export const CAPITAL_INSTANTS = ["totalAssets", "debt", "cash", "equity", "totalLiabilities", "currentAssets", "currentLiabilities", "receivables", "inventory", "productive", "leaseAssets", "intangibles", "investments", "leases", "customerAdvances", "payables", "deferredTax", "rpo", "rpoNext12MonthsShare"] as const satisfies readonly CapitalMetric[];
const FUNDAMENTAL_KEYS = Object.keys(FUNDAMENTAL_METRIC_CATALOG) as [FundamentalMetricKey, ...FundamentalMetricKey[]];

const text = (max: number) => z.string().trim().min(1).max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const fundamentalsSchema = z.object({ series: z.array(z.object({
  metricKey: z.enum(FUNDAMENTAL_KEYS), label: text(80), category: z.enum(["income_statement", "cash_flow", "balance_sheet", "per_share", "valuation", "ratio"]),
  unitFamily: z.enum(["currency", "percent", "per_share", "shares", "multiple"]), currency: z.string().max(8), available: z.boolean(),
  points: z.array(z.object({ periodEnd: date, valueDecimal: z.string().max(40).nullable(), sourceAccession: z.string().max(40).optional() })).max(64),
  annual: z.array(z.object({ periodStart: date, periodEnd: date, valueDecimal: z.string().max(40), sourceAccession: z.string().max(40).optional() })).max(8).optional(),
})).max(64) });
const knownSeries = (value: unknown) => {
  const body = value as { series?: unknown } | null;
  return body && Array.isArray(body.series) ? { ...body, series: body.series.filter(s => FUNDAMENTAL_KEYS.includes((s as { metricKey?: FundamentalMetricKey } | null)?.metricKey as FundamentalMetricKey)) } : value;
};

const UNAVAILABLE_REASONS: readonly FundamentalsUnavailableReason[] = ["annual_only", "no_quarterly_values"];

export function readFindingFundamentals(value: unknown, ticker: string): FindingFundamentals | null {
  const body = value as { ticker?: unknown; source?: unknown; status?: unknown; unavailableReason?: unknown } | null;
  if (!body || body.ticker !== ticker || (body.source !== "sec_xbrl" && body.source !== "sec_filings")) return null;
  const unavailable = body.status === "unavailable" && UNAVAILABLE_REASONS.includes(body.unavailableReason as FundamentalsUnavailableReason) ? body.unavailableReason as FundamentalsUnavailableReason : null;
  if (body.status !== "ready" && !unavailable) return null;
  const parsed = fundamentalsSchema.safeParse(knownSeries(value));
  return parsed.success ? { ...parsed.data, ...(unavailable ? { unavailable: { reason: unavailable } } : {}) } : null;
}

export type FindingFundamentalSeries = Pick<PublicFundamentalSeries, "metricKey" | "label" | "category" | "unitFamily" | "currency" | "available" | "annual"> & { points: Array<Pick<PublicFundamentalPoint, "periodEnd" | "valueDecimal" | "sourceAccession">> };
export type FindingFundamentals = { series: FindingFundamentalSeries[];
  unavailable?: { reason: FundamentalsUnavailableReason } };
export type FindingData = {
  quarters: BusinessFlowQuarter[];
  history: RevenueHistory | null;
  capital: PublicCapitalStructure | null;
  fundamentals: FindingFundamentals | null;
  release?: ReleaseSnapshot;
  peers?: PeersPublication | null;
  passages?: FindingPassage[] | null;
  events?: EventsPublication | null;
};

export type ValueUnit = "USD" | "percent" | "per_share" | "shares" | "ratio" | "points";
export type ResolvedValue = {
  value: number;
  unit: ValueUnit;
  currency: string | null;
  periodStart: string | null;
  periodEnd: string;
  span: FindingSpan;
  accessions: string[];
};
export type ResolvedEvidence = {
  evidence: FindingEvidence;
  label: string;
  current: ResolvedValue;
  compare: ResolvedValue | null;
  compareLabel: string | null;
  delta: number | null;
  ratio: number | null;
};

const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 20 * DAY_MS;
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthEnd = (index: number) => new Date(Date.UTC(Math.floor(index / 12), index % 12 + 1, 0)).toISOString().slice(0, 10);
export const shiftPeriod = (periodEnd: string, months: number) => {
  const { year, month } = nominalFiscalMonth(Number(periodEnd.slice(0, 4)), Number(periodEnd.slice(5, 7)), Number(periodEnd.slice(8, 10)));
  return monthEnd(year * 12 + month - 1 + months);
};
const finite = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const sum = (lines: Array<{ value: string | number }>) => lines.reduce((total, line) => total + Number(line.value), 0);

export type Point = { value: number; periodStart: string | null; periodEnd: string; currency: string | null; accessions: string[] };

function overSpan(span: FindingSpan, periodEnd: string, at: (end: string) => Point | null): Point | null {
  if (span === "quarter") return at(periodEnd);
  const points = [0, -3, -6, -9].map(m => at(shiftPeriod(periodEnd, m)));
  if (points.some(p => p == null)) return null;
  const all = points as Point[];
  if (new Set(all.map(p => p.currency)).size > 1) return null;
  return { value: all.reduce((s, p) => s + p.value, 0), periodStart: all[3].periodStart, periodEnd: all[0].periodEnd, currency: all[0].currency, accessions: [...new Set(all.flatMap(p => p.accessions))] };
}

function flowQuarter(data: FindingData, periodEnd: string) {
  return data.quarters.find(q => q.periodType === "3M" && near(q.periodEnd, periodEnd)) ?? null;
}
const flowPoint = (q: BusinessFlowQuarter, value: number): Point => ({ value: value * q.scale, periodStart: q.periodStart, periodEnd: q.periodEnd, currency: q.currency, accessions: q.sources.map(s => s.id) });

const FUNDAMENTAL_OF: Partial<Record<FlowMetric, string>> = { revenue: "total_revenue", gross: "gross_profit", operating: "operating_income", net: "net_income", research: "research_and_development" };
function metricAt(data: FindingData, metric: FlowMetric, periodEnd: string): Point | null {
  const q = flowQuarter(data, periodEnd), v = q ? finite(q.figures[metric]?.value) : null;
  if (q && v != null) return flowPoint(q, v);
  const key = FUNDAMENTAL_OF[metric], series = key ? data.fundamentals?.series.find(s => s.metricKey === key && s.available) : null;
  const p = series?.points.find(p => near(p.periodEnd, periodEnd)), pv = p ? finite(p.valueDecimal) : null;
  if (p && pv != null) return { value: pv, periodStart: null, periodEnd: p.periodEnd, currency: series!.currency, accessions: p.sourceAccession ? [p.sourceAccession] : [] };
  const h = metric === "revenue" ? data.history?.quarters.find(q => near(q.periodEnd, periodEnd)) : null, hv = h ? finite(h.revenue) : null;
  return h && hv != null ? { value: hv * h.scale, periodStart: h.periodStart, periodEnd: h.periodEnd, currency: h.currency, accessions: [h.source.accession] } : null;
}

function findHistoryNode(nodes: RevenueHistoryNode[], id: string): { value: string } | null {
  for (const node of nodes) { if (node.id === id) return node; const child = node.children?.find(c => c.id === id); if (child) return child; }
  return null;
}
function flowNodeValue(q: BusinessFlowQuarter, id: string): number | null {
  for (const s of q.segments) { if (s.id === id) return finite(s.revenue?.value); const c = s.children?.find(c => c.id === id); if (c) return finite(c.revenue.value); }
  for (const b of q.revenueBreakdowns ?? []) { const n = b.nodes.find(n => n.id === id); if (n) return finite(n.revenue?.value); }
  return null;
}
function nodeAt(data: FindingData, id: string, periodEnd: string): Point | null {
  const h = data.history?.quarters.find(q => near(q.periodEnd, periodEnd));
  const node = h ? findHistoryNode(h.segments, id) : null, hv = node ? finite(node.value) : null;
  if (h && hv != null) return { value: hv * h.scale, periodStart: h.periodStart, periodEnd: h.periodEnd, currency: h.currency, accessions: [h.source.accession] };
  const q = flowQuarter(data, periodEnd), v = q ? flowNodeValue(q, id) : null;
  return q && v != null ? flowPoint(q, v) : null;
}

const BALANCE: readonly CapitalMetric[] = CAPITAL_INSTANTS.filter(m => m !== "rpo" && m !== "rpoNext12MonthsShare");
const NON_CASH = { depreciation: /Depreciation|Amortization|Depletion/i, stockCompensation: /ShareBasedCompensation|StockBasedCompensation|ShareBasedPayment/i } as const;

function rpoNextYearShare(rpo: RpoDisclosure): number | null {
  const bucket = resolveRpoWindows(rpo).find(rung => rung.from === 0 && rung.to === 12)?.bucket;
  return bucket?.share != null ? Number(bucket.share) * 100 : null;
}
function cashMetric(c: CashFlowStatement, metric: CapitalMetric): number | null {
  const lines = (section: "investing" | "financing", group: string) => { const l = c[section].lines; return l ? sum(l.filter(line => line.group === group)) : null; };
  const operating = Number(c.operating.total), capex = lines("investing", "capex");
  const nonCash = (pattern: RegExp) => { const l = c.operating.lines; if (!l) return null; const hits = l.filter(line => line.group === "nonCash" && pattern.test(line.concept)); return hits.length ? sum(hits) : null; };
  const supplemental = (group: string) => { const hits = c.supplemental.filter(line => line.group === group); return hits.length ? sum(hits) : null; };
  const outflow = (v: number | null) => v == null ? null : -v;
  switch (metric) {
    case "operatingCashFlow": return operating;
    case "capex": return outflow(capex);
    case "freeCashFlow": return capex == null ? null : operating + capex;
    case "financing": return Number(c.financing.total);
    case "debtIssued": return lines("financing", "debtIssued");
    case "debtRepaid": return outflow(lines("financing", "debtRepaid"));
    case "equityIssued": return lines("financing", "equityIssued");
    case "buybacks": return outflow(lines("financing", "buybacks"));
    case "dividends": return outflow(lines("financing", "dividends"));
    case "acquisitions": return outflow(lines("investing", "acquisitions"));
    case "investmentsNet": return outflow(lines("investing", "investments"));
    case "leasePrincipal": return outflow(lines("financing", "leasePrincipal"));
    case "depreciation": return nonCash(NON_CASH.depreciation);
    case "stockCompensation": return nonCash(NON_CASH.stockCompensation);
    case "interestPaid": return supplemental("interestPaid");
    case "taxesPaid": return supplemental("taxesPaid");
    case "unpaidCapex": return supplemental("unpaidCapex");
    case "leaseAssetsObtained": return supplemental("leaseAssetsObtained");
    default: return null;
  }
}
const ASSET_GROUPS: Partial<Record<CapitalMetric, string>> = { cash: "cash", receivables: "receivables", inventory: "inventory", productive: "productive", leaseAssets: "leaseAssets", intangibles: "intangibles", investments: "investments" };
const LIABILITY_GROUPS: Partial<Record<CapitalMetric, string>> = { debt: "debt", leases: "leases", customerAdvances: "customerAdvances", payables: "payables", deferredTax: "deferredTax" };
function balanceMetric(b: BalanceSheet, metric: CapitalMetric): number | null {
  if (metric === "totalAssets") return Number(b.totals.assets);
  if (metric === "equity") return Number(b.totals.equity);
  if (metric === "totalLiabilities") return Number(b.totals.liabilities);
  if (metric === "currentAssets") return finite(b.totals.currentAssets);
  if (metric === "currentLiabilities") return finite(b.totals.currentLiabilities);
  const asset = ASSET_GROUPS[metric], liability = LIABILITY_GROUPS[metric];
  if (asset) return sum(b.assets.filter(l => l.group === asset));
  if (liability) return sum(b.liabilities.filter(l => l.group === liability));
  return null;
}
const RELEASE_CAPITAL: Partial<Record<CapitalMetric, ReleaseMetric>> = {
  cash: "cash", debt: "debt", investments: "investments", totalAssets: "total_assets", totalLiabilities: "total_liabilities",
  currentAssets: "current_assets", currentLiabilities: "current_liabilities", equity: "equity",
  operatingCashFlow: "operating_cash_flow", capex: "capex", freeCashFlow: "free_cash_flow",
};

function releasePoint(data: FindingData, metric: CapitalMetric, end: string): Point | null {
  const release = data.release, key = RELEASE_CAPITAL[metric];
  if (!release || !key || !near(release.periodEnd, end)) return null;
  const q = flowQuarter(data, end), fact = release.facts[key];
  if (!q || q.periodEnd !== release.periodEnd || q.sources[0]?.id !== release.accession ||
    !fact || fact.periodEnd !== q.periodEnd || fact.currency !== q.currency || fact.unit !== q.currency || !Number.isFinite(fact.value)) return null;
  return { value: fact.value, periodStart: BALANCE.includes(metric) ? null : release.periodStart, periodEnd: q.periodEnd,
    currency: q.currency, accessions: [release.accession, ...(!BALANCE.includes(metric) && fact.derivationFormula ? release.priorAccessions ?? [] : [])] };
}

function supplementalCapital(data: FindingData, metric: CapitalMetric, end: string): Point | null {
  const key = ({
    operatingCashFlow: "operating_cash_flow", capex: "capital_expenditure", freeCashFlow: "free_cash_flow",
    cash: "cash_and_cash_equivalents", totalAssets: "total_assets", totalLiabilities: "total_liabilities", equity: "stockholders_equity",
  } as Partial<Record<CapitalMetric, FundamentalMetricKey>>)[metric];
  const q = flowQuarter(data, end);
  const point = key && fundamentalAt(data, key, end, "quarter")?.point;
  if (point && point.currency && point.accessions.length && (!q || (point.periodEnd === q.periodEnd && point.currency === q.currency))) {
    if (point.accessions[0] !== data.release?.accession) {
      return { ...point, value: metric === "capex" ? Math.abs(point.value) : point.value,
        periodStart: BALANCE.includes(metric) ? null : q?.periodStart ?? null };
    }
  }
  return releasePoint(data, metric, end);
}

function capitalAt(data: FindingData, metric: CapitalMetric, periodEnd: string, span: FindingSpan): Point | null {
  const quarters = data.capital?.quarters ?? [];
  if (metric === "rpo" || metric === "rpoNext12MonthsShare") {
    const rpo = quarters.find(q => near(q.periodEnd, periodEnd))?.rpo;
    if (!rpo) return null;
    const value = metric === "rpo" ? Number(rpo.total) : rpoNextYearShare(rpo);
    return value == null ? null : { value, periodStart: null, periodEnd: rpo.asOf, currency: metric === "rpo" ? rpo.currency : null, accessions: [rpo.source.accession] };
  }
  if (BALANCE.includes(metric)) {
    const b = quarters.find(q => near(q.periodEnd, periodEnd))?.balanceSheet;
    if (!b) return supplementalCapital(data, metric, periodEnd);
    const value = balanceMetric(b, metric);
    return value == null ? null : { value, periodStart: null, periodEnd: b.asOf, currency: b.currency, accessions: [b.source.accession] };
  }
  return cashFlowSpan(data, periodEnd, span, c => cashMetric(c, metric), metric);
}
function cashFlowSpan(data: FindingData, periodEnd: string, span: FindingSpan, pick: (c: CashFlowStatement) => number | null, metric?: CapitalMetric): Point | null {
  const quarters = data.capital?.quarters ?? [];
  const point = (c: CashFlowStatement | null | undefined): Point | null => { const v = c ? pick(c) : null; return c && v != null ? { value: v, periodStart: c.periodStart, periodEnd: c.periodEnd, currency: c.currency, accessions: c.sources.map(s => s.accession) } : null; };
  if (span === "fiscal_year") {
    const ytd = quarters.find(q => near(q.periodEnd, periodEnd))?.yearToDate;
    if (ytd && monthIndex(ytd.periodEnd) - monthIndex(ytd.periodStart) >= 11) return point(ytd);
  }
  return overSpan(span, periodEnd, end => {
    const statement = quarters.find(q => near(q.periodEnd, end))?.cashFlow;
    return point(statement) ?? (metric ? supplementalCapital(data, metric, end) : null);
  });
}
export const operatingGroup = (c: CashFlowStatement, group: "netIncome" | "nonCash" | "workingCapital" | "other") => c.operating.lines ? sum(c.operating.lines.filter(l => l.group === group)) : null;

function interestExpenseAt(data: FindingData, periodEnd: string): Point | null {
  const q = flowQuarter(data, periodEnd);
  const hits = (q?.otherComponents ?? []).filter(c => /\binterest\b/i.test(c.name) && !/\bincome\b/i.test(c.name.replace(/\(expense\)|expense/gi, "")));
  const values = hits.map(c => finite(c.amount.value));
  if (!q || !hits.length || values.some(v => v == null)) return null;
  return flowPoint(q, -values.reduce<number>((t, v) => t + (v ?? 0), 0));
}

function derivedAt(data: FindingData, metric: DerivedMetric, periodEnd: string, span: FindingSpan): ResolvedValue | null {
  const at = (ref: FindingRef, end = periodEnd, s: FindingSpan = span) => resolveRef(data, ref, end, s);
  const yearAgo = shiftPeriod(periodEnd, -12);
  const join = (value: number, unit: ValueUnit, parts: Array<ResolvedValue | null>): ResolvedValue | null => {
    if (parts.some(p => p == null) || !Number.isFinite(value)) return null;
    const all = parts as ResolvedValue[], currencies = new Set(all.map(p => p.currency).filter(Boolean));
    if (currencies.size > 1) return null;
    return { value, unit, currency: unit === "USD" ? [...currencies][0] ?? null : null, periodStart: all.find(p => p.periodStart)?.periodStart ?? null, periodEnd: all[0]!.periodEnd, span, accessions: [...new Set(all.flatMap(p => p.accessions))] };
  };
  const v = (r: ResolvedValue | null) => r?.value ?? NaN;
  const average = (ref: FindingRef) => { const now = at(ref), then = at(ref, yearAgo); return join((v(now) + v(then)) / 2, "USD", [now, then]); };
  const group = (g: "nonCash" | "workingCapital") => { const p = cashFlowSpan(data, periodEnd, span, c => operatingGroup(c, g)); return p ? { ...p, unit: "USD" as const, span } : null; };
  const statementOrSeries = (capital: CapitalMetric, series: string) => {
    const p = overSpan(span, periodEnd, end => {
      const own = resolveRef(data, { capital }, end, "quarter");
      if (own) return { value: own.value, periodStart: own.periodStart, periodEnd: own.periodEnd, currency: own.currency, accessions: own.accessions };
      const sec = fundamentalAt(data, series, end, "quarter");
      return sec && sec.unit === "USD" ? sec.point : null;
    });
    return p ? { ...p, unit: "USD" as const, span } : null;
  };
  switch (metric) {
    case "depreciationAmortization": return statementOrSeries("depreciation", "depreciation_and_amortization");
    case "stockCompensationExpense": return statementOrSeries("stockCompensation", "stock_based_compensation");
    case "ebitda": { const o = at({ metric: "operating" }), d = at({ derived: "depreciationAmortization" }); return join(v(o) + v(d), "USD", [o, d]); }
    case "netDebt": {
      const sheet = data.capital?.quarters.find(q => near(q.periodEnd, periodEnd))?.balanceSheet;
      const value = operatingExpenseNetDebt(balanceSheetFinancingFacts(sheet ?? null));
      return sheet && value != null ? { value, unit: "USD", currency: sheet.currency, periodStart: null, periodEnd: sheet.asOf, span, accessions: [sheet.source.accession] } : null;
    }
    case "investedCapital": { const debt = at({ capital: "debt" }), leases = at({ capital: "leases" }), equity = at({ capital: "equity" }), cash = at({ capital: "cash" }); return join(v(debt) + v(leases) + v(equity) - v(cash), "USD", [debt, leases, equity, cash]); }
    case "nopat": {
      const o = at({ metric: "operating" }), tax = at({ metric: "tax" }), pretax = at({ metric: "pretax" });
      const rate = v(pretax) > 0 ? Math.min(0.35, Math.max(0, v(tax) / v(pretax))) : 0;
      return join(v(o) * (1 - rate), "USD", [o, tax, pretax]);
    }
    case "averageEquity": return average({ capital: "equity" });
    case "averageAssets": return average({ capital: "totalAssets" });
    case "averageInvestedCapital": return average({ derived: "investedCapital" });
    case "accruals": { const net = at({ metric: "net" }), ocf = at({ capital: "operatingCashFlow" }), assets = at({ derived: "averageAssets" }); return v(assets) > 0 ? join((v(net) - v(ocf)) / v(assets), "ratio", [net, ocf, assets]) : null; }
    case "nonCashCharges": return group("nonCash");
    case "workingCapitalChange": return group("workingCapital");
    case "incrementalReturn": {
      const now = at({ metric: "operating" }), then = at({ metric: "operating" }, yearAgo), ic = at({ derived: "investedCapital" }), icThen = at({ derived: "investedCapital" }, yearAgo);
      const added = v(ic) - v(icThen);
      return added > 0 ? join((v(now) - v(then)) / added, "ratio", [now, then, ic, icThen]) : null;
    }
    case "interestExpense": { const p = overSpan(span, periodEnd, end => interestExpenseAt(data, end)); return p ? { ...p, unit: "USD", span } : null; }
    case "netExternalFunding": { const issued = at({ capital: "debtIssued" }), repaid = at({ capital: "debtRepaid" }), equity = at({ capital: "equityIssued" }); return join(v(issued) - v(repaid) + v(equity), "USD", [issued, repaid, equity]); }
    case "cashRunwayMonths": {
      const cash = at({ capital: "cash" }), fcf = at({ capital: "freeCashFlow" }, periodEnd, "fiscal_year");
      return v(fcf) < 0 && v(cash) >= 0 ? join(v(cash) / (-v(fcf) / 12), "ratio", [cash, fcf]) : null;
    }
    case "debtDueCoverage": {
      const cash = at({ capital: "cash" }), fcf = at({ capital: "freeCashFlow" }, periodEnd, "fiscal_year"), due = at(DEBT_DUE_12M_REF);
      return v(due) > 0 ? join((v(cash) + v(fcf)) / v(due), "ratio", [cash, fcf, due]) : null;
    }
  }
}

export function rpoBuckets(rpo: RpoDisclosure): Array<{ from: number; to: number | null; amount: number | null; share: number | null }> {
  const total = Number(rpo.total);
  return resolveRpoWindows(rpo).map(({ bucket: b, from, to }) => {
    const share = b.share != null ? Number(b.share) * 100 : b.amount != null && total ? Number(b.amount) / total * 100 : null;
    const amount = b.amount != null ? Number(b.amount) : share != null ? total * share / 100 : null;
    return { from, to, amount: amount != null && Number.isFinite(amount) ? amount : null, share: share != null && Number.isFinite(share) ? share : null };
  });
}
export const rpoBucketSpan = (b: { from: number; to: number | null }, locale: Locale = "en") => locale === "zh-CN"
  ? b.from === 0 && b.to != null ? `${b.to} 个月内` : b.to == null ? `${b.from} 个月后` : `${b.from + 1}–${b.to} 个月`
  : b.from === 0 && b.to != null ? `within ${b.to} months` : b.to == null ? `after ${b.from} months` : `${b.from + 1}–${b.to} months`;

function fundamentalAt(data: FindingData, key: string, periodEnd: string, span: FindingSpan): { point: Point; unit: ValueUnit } | null {
  const series = data.fundamentals?.series.find(s => s.metricKey === key && s.available);
  if (!series) return null;
  const unit: ValueUnit = series.unitFamily === "percent" ? "percent" : series.unitFamily === "per_share" ? "per_share" : series.unitFamily === "shares" ? "shares" : series.unitFamily === "multiple" ? "ratio" : "USD";
  const at = (end: string): Point | null => {
    const p = series.points.find(p => near(p.periodEnd, end)), v = p ? finite(p.valueDecimal) : null;
    return p && v != null ? { value: v, periodStart: null, periodEnd: p.periodEnd, currency: unit === "USD" ? series.currency : null, accessions: p.sourceAccession ? [p.sourceAccession] : [] } : null;
  };
  if (span === "fiscal_year" && series.category !== "income_statement" && series.category !== "cash_flow") return null;
  const point = overSpan(span, periodEnd, at);
  return point ? { point, unit } : null;
}

export function resolveRef(data: FindingData, ref: FindingRef, periodEnd: string, span: FindingSpan): ResolvedValue | null {
  if ("ratio" in ref) {
    const n = resolveRef(data, ref.ratio.numerator, periodEnd, span), d = resolveRef(data, ref.ratio.denominator, periodEnd, span);
    if (!n || !d || d.value === 0) return null;
    return { value: n.value / d.value, unit: "ratio", currency: null, periodStart: n.periodStart ?? d.periodStart, periodEnd: n.periodEnd, span, accessions: [...new Set([...n.accessions, ...d.accessions])] };
  }
  const amount = (p: Point | null, unit: ValueUnit = "USD"): ResolvedValue | null => p && { ...p, unit, span };
  if ("metric" in ref) return amount(overSpan(span, periodEnd, end => metricAt(data, ref.metric, end)));
  if ("nodeId" in ref) return amount(overSpan(span, periodEnd, end => nodeAt(data, ref.nodeId, end)));
  if ("capital" in ref) return amount(capitalAt(data, ref.capital, periodEnd, span), ref.capital === "rpoNext12MonthsShare" ? "percent" : "USD");
  if ("fundamental" in ref) { const r = fundamentalAt(data, ref.fundamental, periodEnd, span); return r && amount(r.point, r.unit); }
  if ("derived" in ref) return derivedAt(data, ref.derived, periodEnd, span);
  const hit = ref.schedule.bucket === "total" ? scheduleTotalAt(data.capital, ref.schedule.kind, periodEnd) : scheduleBucketAt(data.capital, ref.schedule.kind, ref.schedule.bucket, periodEnd);
  return hit ? { value: hit.value, unit: "USD", currency: hit.currency, periodStart: null, periodEnd: hit.periodEnd, span, accessions: hit.accessions } : null;
}

const METRIC_LABEL: Record<FlowMetric, string> = { revenue: "Total revenue", cost: "Cost of revenue", gross: "Gross profit", research: "R&D expense", sales: "Sales and marketing expense", administration: "G&A expense", operatingExpenses: "Operating expenses", operating: "Operating income", other: "Non-operating income (expense)", pretax: "Pretax income", tax: "Income tax", net: "Net income" };
const CAPITAL_LABEL: Record<CapitalMetric, string> = {
  operatingCashFlow: "Operating cash flow", capex: "Capex", freeCashFlow: "Free cash flow", financing: "Net financing cash flow", debtIssued: "Debt issued", debtRepaid: "Debt repaid", equityIssued: "Stock issued", buybacks: "Share buybacks", dividends: "Dividends",
  acquisitions: "Acquisitions", investmentsNet: "Net purchases of investments", leasePrincipal: "Lease principal repaid", depreciation: "Depreciation and amortization", stockCompensation: "Stock-based compensation",
  interestPaid: "Cash interest paid", taxesPaid: "Cash taxes paid", unpaidCapex: "Capex incurred but unpaid", leaseAssetsObtained: "Lease assets obtained",
  totalAssets: "Total assets", debt: "Total debt", cash: "Cash and short-term investments", equity: "Shareholders' equity", totalLiabilities: "Total liabilities", currentAssets: "Current assets", currentLiabilities: "Current liabilities",
  receivables: "Receivables", inventory: "Inventory", productive: "Property and equipment", leaseAssets: "Lease right-of-use assets", intangibles: "Goodwill and intangibles", investments: "Investments", leases: "Total lease liabilities (operating and finance)", customerAdvances: "Deferred revenue and customer advances", payables: "Accounts payable and accrued liabilities", deferredTax: "Deferred tax liabilities",
  rpo: "Remaining performance obligations (RPO)", rpoNext12MonthsShare: "RPO recognized within 12 months",
};

const METRIC_LABEL_ZH: Record<FlowMetric, string> = { revenue: "总营收", cost: "营业成本", gross: "毛利", research: "研发费用", sales: "销售及市场费用", administration: "管理费用", operatingExpenses: "营业费用", operating: "营业利润", other: "营业外收支", pretax: "税前利润", tax: "所得税", net: "净利润" };
const CAPITAL_LABEL_ZH: Record<CapitalMetric, string> = {
  operatingCashFlow: "经营现金流", capex: "资本开支", freeCashFlow: "自由现金流", financing: "筹资活动净现金流", debtIssued: "新增借款", debtRepaid: "偿还债务", equityIssued: "股权融资", buybacks: "回购", dividends: "分红",
  acquisitions: "收购支出", investmentsNet: "投资净买入", leasePrincipal: "偿还租赁本金", depreciation: "折旧与摊销", stockCompensation: "股权激励费用",
  interestPaid: "现金支付利息", taxesPaid: "现金支付所得税", unpaidCapex: "已发生未支付的资本开支", leaseAssetsObtained: "新增租赁资产",
  totalAssets: "总资产", debt: "总债务", cash: "现金及短期投资", equity: "股东权益", totalLiabilities: "总负债", currentAssets: "流动资产", currentLiabilities: "流动负债",
  receivables: "应收账款", inventory: "存货", productive: "固定资产", leaseAssets: "租赁使用权资产", intangibles: "商誉及无形资产", investments: "投资", leases: "租赁负债合计（经营及融资租赁）", customerAdvances: "递延收入及客户预付款", payables: "应付账款及应计负债", deferredTax: "递延所得税负债",
  rpo: "剩余履约义务（RPO）", rpoNext12MonthsShare: "12 个月内确认的 RPO",
};
const DERIVED_LABEL: Record<DerivedMetric, [string, string]> = {
  ebitda: ["EBITDA", "EBITDA"], netDebt: NET_DEBT_LABEL, investedCapital: ["Invested capital", "投入资本"], nopat: ["After-tax operating income (NOPAT)", "税后经营利润（NOPAT）"],
  accruals: ["Accruals ratio", "应计项比率"], nonCashCharges: ["Non-cash charges", "非现金项目"], workingCapitalChange: ["Working-capital change", "营运资本变动"],
  averageEquity: ["Average shareholders' equity", "平均股东权益"], averageAssets: ["Average total assets", "平均总资产"], averageInvestedCapital: ["Average invested capital", "平均投入资本"],
  incrementalReturn: ["Return on added capital", "增量资本回报"], interestExpense: ["Interest expense", "利息费用"], netExternalFunding: ["Net external funding", "净外部融资"],
  cashRunwayMonths: ["Cash runway (months)", "现金跑道（月）"], debtDueCoverage: ["Cash plus free cash flow / debt due within 12 months", "现金与自由现金流之和 ÷ 12 个月内到期债务"],
  depreciationAmortization: ["Depreciation and amortization", "折旧与摊销"], stockCompensationExpense: ["Stock-based compensation", "股权激励费用"],
};
const MARGIN_LABEL: Partial<Record<FlowMetric, string>> = { gross: "Gross margin", operating: "Operating margin", net: "Net margin", research: "R&D % of revenue", sales: "S&M % of revenue", administration: "G&A % of revenue" };
const MARGIN_LABEL_ZH: Partial<Record<FlowMetric, string>> = { gross: "毛利率", operating: "营业利润率", net: "净利率", research: "研发费用率", sales: "销售及市场费用率", administration: "管理费用率" };

export function refLabel(data: FindingData, ref: FindingRef, locale: Locale = "en"): string {
  const zh = locale === "zh-CN";
  if ("ratio" in ref) {
    const n = refLabel(data, ref.ratio.numerator, locale), d = refLabel(data, ref.ratio.denominator, locale);
    const margin = zh ? MARGIN_LABEL_ZH : MARGIN_LABEL;
    if ("metric" in ref.ratio.denominator && ref.ratio.denominator.metric === "revenue" && "metric" in ref.ratio.numerator && margin[ref.ratio.numerator.metric]) return margin[ref.ratio.numerator.metric]!;
    return `${n} / ${d}`;
  }
  if ("metric" in ref) return (zh ? METRIC_LABEL_ZH : METRIC_LABEL)[ref.metric];
  if ("capital" in ref) return (zh ? CAPITAL_LABEL_ZH : CAPITAL_LABEL)[ref.capital];
  if ("derived" in ref) return DERIVED_LABEL[ref.derived][zh ? 1 : 0];
  if ("fundamental" in ref) {
    const zhLabel = zh ? (FUNDAMENTAL_METRIC_LABEL_ZH as Record<string, string | undefined>)[ref.fundamental] : undefined;
    return zhLabel ?? data.fundamentals?.series.find(s => s.metricKey === ref.fundamental)?.label ?? FUNDAMENTAL_METRIC_CATALOG[ref.fundamental as keyof typeof FUNDAMENTAL_METRIC_CATALOG]?.label ?? ref.fundamental;
  }
  if ("schedule" in ref) {
    const kindLabel: Record<string, [string, string]> = { debtMaturities: ["Debt maturities", "债务到期"], leasePaymentsDue: ["Lease payments due", "应付租赁款"], purchaseObligations: ["Purchase obligations", "采购义务"] };
    if (ref.schedule.bucket === "total") return `${kindLabel[ref.schedule.kind]![zh ? 1 : 0]}${zh ? "合计" : ", total"}`;
    return scheduleBucketLabel(ref.schedule.kind, { from: ref.schedule.bucket * 12, to: ref.schedule.bucket === 5 ? null : (ref.schedule.bucket + 1) * 12, amount: "0" }, locale);
  }
  for (const q of data.quarters) for (const s of q.segments) { if (s.id === ref.nodeId) return s.name; const c = s.children?.find(c => c.id === ref.nodeId); if (c) return c.name; }
  for (const h of data.history?.quarters ?? []) for (const s of h.segments) { if (s.id === ref.nodeId) return s.name; const c = s.children?.find(c => c.id === ref.nodeId); if (c) return c.name; }
  return ref.nodeId;
}

function compareOf(data: FindingData, e: FindingEvidence, current: ResolvedValue, locale: Locale = "en"): Pick<ResolvedEvidence, "compare" | "compareLabel" | "delta" | "ratio"> | null {
  if (!e.compare) return { compare: null, compareLabel: null, delta: null, ratio: null };
  const months = e.compare === "yoy" ? -12 : -3;
  const compare = resolveRef(data, e.ref, shiftPeriod(e.periodEnd, months), e.span);
  if (!compare) return null;
  const delta = current.unit === "percent" ? current.value - compare.value : current.unit === "ratio" ? current.value - compare.value : compare.value > 0 && current.value > 0 ? (current.value - compare.value) / compare.value * 100 : null;
  return { compare, compareLabel: locale === "zh-CN" ? e.compare === "yoy" ? "上年同期" : "上一季度" : e.compare === "yoy" ? "Year ago" : "Prior quarter", delta, ratio: compare.value > 0 && current.value > 0 ? current.value / compare.value : null };
}

export function resolveEvidence(data: FindingData, e: FindingEvidence, locale: Locale = "en"): ResolvedEvidence | null {
  const current = resolveRef(data, e.ref, e.periodEnd, e.span), compared = current && compareOf(data, e, current, locale);
  return current && compared ? { evidence: e, label: e.label ?? refLabel(data, e.ref, locale), current, ...compared } : null;
}

const MONTH_NAME = String.raw`Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?`;
const PERIOD_UNIT = String.raw`months?|quarters?|years?|weeks?|days?|fiscal\s+(?:years?|quarters?)`;
const PERIOD_UNIT_ZH = String.raw`个?(?:月份?|季度|财季|季|财年|年|周|天|日)`;
const ZH_MAGNITUDE: Record<string, number> = { "万亿": 1e12, "亿": 1e8, "万": 1e4 };
const PROSE_NUMBER = new RegExp(
  String.raw`(?<![\w.])` +
  String.raw`(?<!(?:19|20)\d{2}-(?=(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?(?![\d.]|\s?(?:万亿|亿|万|%|trillion|billion|million|thousand|bn|mn|[TBMK]\b))))` +
  String.raw`(?<!(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-)` +
  String.raw`(FY\s?|[QH](?=\d)|第\s?|(?:Form|Schedule|Rule|Item)\s|(?:${MONTH_NAME})\.?\s)?` +
  String.raw`((?:(?<![万亿元%])[-−])?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)` +
  String.raw`(\s?-?(?:${PERIOD_UNIT})\b|(?:st|nd|rd|th)\b|[QH](?![a-z])|-[KQF]\b|[a-z]\d[\w-]*|\s?${PERIOD_UNIT_ZH})?` +
  String.raw`(\s?(?:万亿|亿|万))?`,
  "gi");

const ENGLISH_SCALE: Record<string, number> = { trillion: 1e12, t: 1e12, billion: 1e9, bn: 1e9, b: 1e9, million: 1e6, mn: 1e6, m: 1e6, thousand: 1e3, k: 1e3 };
export function proseFigures(prose: string): Array<{ value: number; tolerance: number; raw: string; scaled: boolean }> {
  const out: Array<{ value: number; tolerance: number; raw: string; scaled: boolean }> = [];
  for (const match of prose.matchAll(PROSE_NUMBER)) {
    const [, prefix, raw, suffix, magnitude] = match;
    if (prefix || suffix) continue;
    const number = Number(raw!.replace("−", "-").replace(/,/g, ""));
    if (!Number.isFinite(number)) continue;
    const after = prose.slice(match.index! + match[0].length);
    const periodOrdinal = /\b(?:years?|months?|quarters?)[\s–—-]*$/i.test(prose.slice(0, match.index));
    const unit = /^\s?(?:USD|US\$)?\s?(trillion|billion|million|thousand|bn|mn|[tbmk])\b/i.exec(after)?.[1] ?? (periodOrdinal ? null : /^(?:\s?(?:,|and|or|[-–—~]|to)\s?[$€£¥]?\d[\d,]*(?:\.\d+)?)+\s?(?:USD|US\$)?\s?(trillion|billion|million|thousand|bn|mn|[tbmk])\b/i.exec(after)?.[1]) ?? "";
    const rangeMagnitude = magnitude || periodOrdinal ? null : /^(?:\s?(?:[-–—~～]|至|到|、|,|和|及|与|或)\s?\d[\d,]*(?:\.\d+)?)+\s?(万亿|亿|万)/.exec(after)?.[1] ?? null;
    const scale = magnitude ? ZH_MAGNITUDE[magnitude.trim()]! : rangeMagnitude ? ZH_MAGNITUDE[rangeMagnitude]! : ENGLISH_SCALE[unit.toLowerCase()] ?? 1;
    if (scale === 1 && Number.isInteger(number) && number >= 1900 && number <= 2100) continue;
    const digits = raw!.includes(".") ? raw!.length - raw!.indexOf(".") - 1 : 0;
    out.push({ value: Math.abs(number * scale), tolerance: 0.5 * 10 ** -digits * scale, raw: raw!.replace(/,/g, "").replace(/^[-−]/, ""), scaled: scale !== 1 });
  }
  return out;
}
