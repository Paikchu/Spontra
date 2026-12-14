import { DIMENSION_WEIGHTS, EXTENDED_SCENARIO_KEYS, SCENARIO_KEYS, VALUATION_DIMENSIONS, VALUATION_METHODS, type CapitalPlan, type DriverPath, type Confidence, type ConsensusNote, type ConsensusTarget, type DiscountRate, type ForwardRoll, type EquityBridge, type FactorDistribution, type FairValueBasis, type FairValueRange, type ImpliedFrontierPoint, type NormalCaseInput, type NormalCaseResult, type ImpliedPath, type InputCheck, type InputVerification, type Judgement, type ManagementComparison, type ManagementScenario, type ManagementTargetSet, type MethodValuation, type MethodWeightJudgement, type MethodWeights, type ModelDrivers, type MultipleQuartiles, type PeerMultiples, type PeerSelectionBasis, type RevenueAnchor, type SanityGate, type ScenarioAssumptions, type ScenarioEntry, type ScenarioKey, type ScenarioProbabilities, type ScenarioResult, type ScenarioValuation, type SegmentResult, type SegmentYearRow, type Sensitivity, type SensitivityGrid, type ShareCount, type SharePath, type Triangulation, type ValuationDimension, type ValuationMacroAnchors, type ValuationMacroStressResult, type ValuationMethodKey, type ValuationModelResult, type ValuationModelType, type ValuationRange, type ValuationVerdict, type YearRow } from "../contract.ts";
import type { MacroValuationPack } from "../../../market/macro/index.ts";
import { managementComparisonRows, managementDrivers, managementFactsOf, managementGate, managementRequest } from "./management.ts";
import { weightedQuantile } from "./peers.ts";
import { financeLeaseAmount, missingFinancingFactIds } from "./lease-basis.ts";

/**
 * The deterministic valuation calculator. Every amount a report shows comes from here; the model supplies inputs and reasons. Nothing is rounded until it
 * is displayed. Invalid inputs are rejected with a `ValuationCalcError` rather than producing NaN, Infinity or a made-up figure.
 */
export const CALCULATOR_VERSION = "valuation.calc.v14";
/** The default horizon; an fcff path may run `MIN_FORECAST_YEARS`–`MAX_FORECAST_YEARS` years. */
export const FORECAST_YEARS = 5;
export const MIN_FORECAST_YEARS = 5, MAX_FORECAST_YEARS = 10;
/** Terminal growth above this is flagged; above the risk-free rate it is rejected. */
const TERMINAL_GROWTH_FLAG = 0.03;
/** Method bases further apart than this ratio are flagged; a base further than this share from the consensus mean is flagged. */
const DISPERSION_LIMIT = 2, CONSENSUS_DIVERGENCE_LIMIT = 0.5;
/** Terminal value above this share of operating value is a gap the report must name as its first invalidation condition. */
const TERMINAL_SHARE_LIMIT = 0.8;

export type ValuationCalcErrorCode = "invalid_input" | "rate_order" | "shares" | "multiple" | "scenario_order" | "unsupported_model";
export class ValuationCalcError extends Error {
  readonly code: ValuationCalcErrorCode;
  constructor(code: ValuationCalcErrorCode, message: string) { super(message); this.name = "ValuationCalcError"; this.code = code; }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const requireFinite = (value: unknown, name: string): number => { if (!finite(value)) throw new ValuationCalcError("invalid_input", `${name} must be a finite number`); return value; };
/** Reject nonfinite numeric results before they can be serialized to null or used in ratios. */
function finiteResult<T>(value: T, name: string): T {
  if (typeof value === "number") requireFinite(value, name);
  else if (Array.isArray(value)) value.forEach((v, i) => finiteResult(v, `${name}[${i}]`));
  else if (value && typeof value === "object") for (const [key, v] of Object.entries(value)) finiteResult(v, `${name}.${key}`);
  return value;
}
const requireDiscountRate = (value: unknown): number => {
  const rate = requireFinite(value, "discount rate");
  if (rate <= 0) throw new ValuationCalcError("invalid_input", "discount rate must be positive");
  return rate;
};
const interpolate = (low: number, high: number, weight: number): number => {
  requireFinite(low, "low"); requireFinite(high, "high"); requireFinite(weight, "weight");
  if (weight < 0 || weight > 1) throw new ValuationCalcError("invalid_input", "weight must be between 0 and 1");
  if (low > high) throw new ValuationCalcError("invalid_input", "low must not exceed high");
  return (1 - weight) * low + weight * high;
};
const requireYears = (values: unknown, name: string, years = FORECAST_YEARS): number[] => {
  if (!Array.isArray(values) || values.length !== years) throw new ValuationCalcError("invalid_input", `${name} must list ${years} yearly values`);
  return values.map((v, i) => requireFinite(v, `${name}[${i + 1}]`));
};
const requireRates = (r: number, g: number) => {
  requireDiscountRate(r); requireFinite(g, "terminal growth");
  if (r <= g) throw new ValuationCalcError("rate_order", "terminal growth must be below the discount rate");
};

/** The forecast horizon an fcff path declares: its revenue-growth length, within the allowed range. */
export function horizonOf(path: { revenueGrowth: unknown }): number {
  const n = Array.isArray(path.revenueGrowth) ? path.revenueGrowth.length : 0;
  if (n < MIN_FORECAST_YEARS || n > MAX_FORECAST_YEARS) throw new ValuationCalcError("invalid_input", `the driver path must list ${MIN_FORECAST_YEARS} to ${MAX_FORECAST_YEARS} yearly values`);
  return n;
}

/** Validate one explicit plan at the calculator boundary; it replaces both implicit reinvestment inputs. */
function capitalPlanOf(path: DriverPath, years: number): CapitalPlan | null {
  if (path.capitalPlan == null) return null;
  if (path.salesToCapital !== undefined || path.buildCapex !== undefined) throw new ValuationCalcError("invalid_input", "capitalPlan is mutually exclusive with salesToCapital and buildCapex");
  const plan = { capex: requireYears(path.capitalPlan.capex, "capitalPlan.capex", years), depreciation: requireYears(path.capitalPlan.depreciation, "capitalPlan.depreciation", years), workingCapitalChange: requireYears(path.capitalPlan.workingCapitalChange, "capitalPlan.workingCapitalChange", years) };
  if (plan.capex.some(v => v < 0) || plan.depreciation.some(v => v < 0)) throw new ValuationCalcError("invalid_input", "capitalPlan capex and depreciation must be non-negative");
  return plan;
}

/** What the calculator may compare the model against; every piece optional, none of it changes a scenario's value. */
export type CalcContext = {
  /** Registered facts by id, for the cited-input verification. */
  facts?: Array<{ id: string; value: number; unit: string }>;
  riskFree?: number | null;
  /** Contracted revenue by forecast year from the RPO disclosure. */
  anchor?: RevenueAnchor | null;
  peers?: PeerMultiples | null;
  consensus?: ConsensusTarget | null;
  /** The company's own trailing EV/EBITDA history, for the implied-multiple gate. */
  multipleHistory?: FactorDistribution | null;
  /** Trailing EBITDA and D&A, and interest expense, for the implied multiple and the forward metrics. */
  trailing?: { ebitda: number | null; da: number | null; interestExpense: number | null };
  /** Years ahead the forward multiples are applied (default 3). */
  forwardYears?: number;
  /**
   * The method weights: judged by the model with a rationale (`MethodWeightJudgement`) or plain numbers; non-negative and
   * summing to 1, else rejected. Without them (the code-only prior) the life-cycle defaults apply.
   */
  methodWeights?: Partial<Record<ValuationMethodKey, number | MethodWeightJudgement>> | null;
  lifecycle?: Lifecycle | null;
  /** Management's cited targets and the period end the forecast years count from: the management scenario, its comparison and its gate. */
  management?: ManagementTargetSet | null;
  periodEnd?: string | null;
  /** The judged probability of bear, base, management and bull (management 0 without a scenario), for the expected value. */
  scenarioProbabilities?: ScenarioProbabilities | null;
  /** The model's explanation of the gap between the base path and management's targets; the rows are computed here. */
  managementComparison?: Judgement | null;
  /** Why no consensus target could be cited, or where it came from. */
  consensusNote?: ConsensusNote | null;
  /** Frozen macro valuation anchor pack supplying discount baseline, terminal growth ceiling & stress shocks. */
  macroPack?: MacroValuationPack | null;
};
export type Lifecycle = "build" | "growth" | "mature";

export type CalcRequest = {
  modelType: ValuationModelType;
  currency: string;
  discountRate: DiscountRate;
  shares: { base: number; dilutionReserve: number; basis: string };
  bridge: EquityBridge;
  scenarios: Record<ScenarioKey, ScenarioAssumptions>;
  price: number | null;
  /** Independently evidenced normal bounds; absent for older callers. */
  fairValueBasis?: FairValueBasis;
  /** Mid-year convention: cash flows at t − 0.5, the terminal at n − 0.5. Default off (year end). */
  midYear?: boolean;
  /**
   * Publish every per-share value this many months forward: the present value rolled at the discount rate, (1 + r)^(months/12).
   * Absent or 0: present values (older callers and the calculator's own tests). The workflow passes VALUATION_HORIZON_MONTHS.
   */
  horizonMonths?: number;
  context?: CalcContext;
};

/**
 * The per-share figures rolled forward: scenario values, the methods, the triangulation, the sensitivities, the
 * management scenario and the ranges, each multiplied by the same factor; the ranges' price ratios are recomputed on the
 * rolled values. Operating values, cash flows, gates, the implied growth and the verification stay as computed today.
 */
function rollForward(model: ValuationModelResult, months: number, r: number): ValuationModelResult {
  if (!(months > 0)) return model;
  const factor = requireFinite((1 + r) ** (months / 12), "forward factor");
  const scale = (v: number) => v * factor;
  const nullable = (v: number | null) => v == null ? null : scale(v);
  const scenario = <T extends ScenarioEntry>(s: T): T => ({
    ...s,
    result: {
      ...s.result,
      perShare: scale(s.result.perShare),
      ...(s.result.sotpPerShare !== undefined ? { sotpPerShare: nullable(s.result.sotpPerShare) } : {}),
    },
    ...(s.valuation ? {
      valuation: {
        ...s.valuation,
        methods: { dcf: nullable(s.valuation.methods.dcf), ev_ebitda_forward: nullable(s.valuation.methods.ev_ebitda_forward), pe_forward: nullable(s.valuation.methods.pe_forward) },
        perShare: scale(s.valuation.perShare),
      },
    } : {}),
  });
  const scenarios = Object.fromEntries(SCENARIO_KEYS.map(k => [k, scenario(model.scenarios[k])])) as Record<ScenarioKey, ScenarioEntry>;
  const range = valuationRange({ bear: scale(model.range.low), base: scale(model.range.base), bull: scale(model.range.high) }, nullable(model.range.expected), model.range.price);
  const forward: ForwardRoll = { months, factor, basis: "discount_rate" };
  return {
    ...model, scenarios, range, forward,
    sensitivities: model.sensitivities.map(x => ({ ...x, perShare: scale(x.perShare) })),
    ...(model.sensitivityGrid ? { sensitivityGrid: { ...model.sensitivityGrid, values: model.sensitivityGrid.values.map(row => row.map(nullable)) } } : {}),
    ...(model.methods ? { methods: model.methods.map(m => ({ ...m, low: nullable(m.low), base: nullable(m.base), high: nullable(m.high) })) } : {}),
    ...(model.triangulation ? { triangulation: { ...model.triangulation, low: scale(model.triangulation.low), base: scale(model.triangulation.base), high: scale(model.triangulation.high) } } : {}),
    ...(model.managementScenario ? { managementScenario: scenario(model.managementScenario) } : {}),
  };
}

/** Discounts a cash-flow path and a terminal value at year `n`: the common kernel every cash-flow model shares. */
export function discountPath(cashFlows: number[], terminalValue: number, r: number, rows: Array<Partial<YearRow>> = [], midYear = false): { pvExplicit: number; pvTerminal: number; yearly: YearRow[] } {
  requireDiscountRate(r);
  finiteResult({ cashFlows, terminalValue, rows }, "discount inputs");
  const shift = midYear ? 0.5 : 0;
  const yearly = cashFlows.map((cashFlow, i) => {
    const discountFactor = 1 / requireFinite((1 + r) ** (i + 1 - shift), "discount divisor");
    const row: YearRow = { year: i + 1, revenue: rows[i]?.revenue ?? null, nopat: rows[i]?.nopat ?? null, reinvestment: rows[i]?.reinvestment ?? null, cashFlow, discountFactor, presentValue: cashFlow * discountFactor };
    if (rows[i]?.buildCapex != null) row.buildCapex = rows[i]!.buildCapex;
    for (const key of ["capex", "depreciation", "workingCapitalChange"] as const) if (rows[i]?.[key] != null) row[key] = rows[i]![key];
    return row;
  });
  const pvExplicit = yearly.reduce((sum, row) => sum + row.presentValue, 0);
  const pvTerminal = terminalValue / requireFinite((1 + r) ** (cashFlows.length - shift), "terminal discount divisor");
  return finiteResult({ pvExplicit, pvTerminal, yearly }, "discount result");
}

/** Gordon terminal value on the year after the last forecast year. */
export const gordonTerminal = (lastCashFlow: number, r: number, g: number) => requireFinite(requireFinite(lastCashFlow * (1 + g), "terminal cash flow") / (r - g), "terminal value");

/**
 * The value-driver terminal: growth has to be paid for with reinvestment at the terminal return on capital, so
 * `FCF = NOPAT × (1 − g/ROIC)`; at ROIC equal to the cost of capital growth adds almost nothing.
 */
function valueDriverTerminal(lastNopat: number, r: number, g: number, terminalRoic: number): { terminalValue: number; reinvestmentRate: number } {
  requireFinite(terminalRoic, "terminal ROIC");
  if (terminalRoic <= 0) throw new ValuationCalcError("invalid_input", "terminal ROIC must be positive");
  if (g < 0) throw new ValuationCalcError("invalid_input", "terminal growth cannot be negative under the value-driver terminal");
  const reinvestmentRate = g / terminalRoic;
  if (reinvestmentRate >= 1) throw new ValuationCalcError("invalid_input", "terminal growth cannot exceed the terminal ROIC");
  return finiteResult({ terminalValue: lastNopat * (1 + g) * (1 - reinvestmentRate) / (r - g), reinvestmentRate }, "value driver terminal");
}

const shareValue = (equity: number, shares: number) => requireFinite(requireFinite(equity, "equity value") / shares, "per-share value");
const terminalShareOf = (pvExplicit: number, pvTerminal: number) => { const total = pvExplicit + pvTerminal; return total > 0 ? pvTerminal / total : null; };

/** One scenario of one model: the equity value and per-share value from its drivers, the shared rate, shares and bridge. */
export function scenarioValue(drivers: ModelDrivers, r: number, shares: number, bridge: EquityBridge, options: { midYear?: boolean } = {}): ScenarioResult {
  requireFinite(shares, "shares");
  finiteResult(bridge, "bridge");
  return finiteResult(evaluateScenario(drivers, r, shares, bridge, options), "scenario result");
}

type FcffDrivers = Extract<ModelDrivers, { modelType: "fcff" }>;

/** Consolidates either explicit segment trajectories (plus optional unallocated EBIT) or single-line revenue/margin drivers. */
function consolidateFcffPath(drivers: FcffDrivers, years: number): { revenue0: number; revenues: number[]; ebits: number[]; margins: number[]; segments?: SegmentResult[] } {
  if (!drivers.segments?.length) {
    const revenue0 = requireFinite(drivers.revenue0, "revenue0");
    const growth = requireYears(drivers.path.revenueGrowth, "revenueGrowth", years);
    const margin = requireYears(drivers.path.operatingMargin, "operatingMargin", years);
    const revenues: number[] = [], ebits: number[] = [];
    let revenue = revenue0;
    for (let i = 0; i < years; i++) {
      revenue = revenue * (1 + growth[i]!);
      revenues.push(revenue);
      ebits.push(revenue * margin[i]!);
    }
    return { revenue0, revenues, ebits, margins: margin };
  }
  const unallocated = drivers.unallocatedEbit !== undefined ? requireYears(drivers.unallocatedEbit, "unallocatedEbit", years) : new Array<number>(years).fill(0);
  const revenues = new Array<number>(years).fill(0);
  const ebits = [...unallocated];
  let totalRev0 = 0;
  const built: Array<{ id: string; name: string; revenue0: number; yearly: SegmentYearRow[] }> = [];
  for (const [sIdx, seg] of drivers.segments.entries()) {
    const label = seg.id || String(sIdx);
    const segRev0 = requireFinite(seg.revenue0, `segments[${label}].revenue0`);
    if (segRev0 < 0) throw new ValuationCalcError("invalid_input", `segments[${label}].revenue0 must be non-negative`);
    const segGrowth = requireYears(seg.revenueGrowth, `segments[${label}].revenueGrowth`, years);
    const segMargin = requireYears(seg.operatingMargin, `segments[${label}].operatingMargin`, years);
    totalRev0 += segRev0;
    let rev = segRev0;
    const yearly: SegmentYearRow[] = [];
    for (let i = 0; i < years; i++) {
      rev = rev * (1 + segGrowth[i]!);
      const opInc = rev * segMargin[i]!;
      revenues[i] = revenues[i]! + rev;
      ebits[i] = ebits[i]! + opInc;
      yearly.push({ year: i + 1, revenue: rev, operatingIncome: opInc, operatingMargin: segMargin[i]! });
    }
    built.push({ id: seg.id, name: seg.name, revenue0: segRev0, yearly });
  }
  const margins = revenues.map((rev, i) => rev > 0 ? ebits[i]! / rev : 0);
  const endRev = revenues[years - 1]!;
  const endEbit = ebits[years - 1]!;
  const segments: SegmentResult[] = built.map(s => {
    const endRow = s.yearly[years - 1]!;
    return {
      ...s,
      revenueShareEnd: endRev > 0 ? endRow.revenue / endRev : 0,
      ebitShareEnd: endEbit > 0 ? endRow.operatingIncome / endEbit : 0,
    };
  });
  return { revenue0: totalRev0, revenues, ebits, margins, segments };
}

/** Compounded economic share count for each forecast year under an explicit dilution/buyback path. */
function compoundedShares(shares: number, sharePath: SharePath, years: number): number[] {
  const changes = requireYears(sharePath.annualNetChange, "sharePath.annualNetChange", years);
  let running = shares;
  const out: number[] = [];
  for (let i = 0; i < years; i++) {
    const c = changes[i]!;
    if (c < -0.2 || c > 0.5) throw new ValuationCalcError("invalid_input", `sharePath.annualNetChange[${i + 1}] must be between -0.2 and 0.5`);
    running = requireFinite(running * (1 + c), `compounded shares[${i + 1}]`);
    if (!(running > 0)) throw new ValuationCalcError("shares", "compounded shares must remain positive");
    out.push(running);
  }
  return out;
}

/** Effective consolidated annual revenue growth rates (identical to path.revenueGrowth when single-line). */
function effectiveGrowthRates(drivers: FcffDrivers, years: number): number[] {
  if (!drivers.segments?.length) return requireYears(drivers.path.revenueGrowth, "revenueGrowth", years);
  const c = consolidateFcffPath(drivers, years);
  return c.revenues.map((rev, i) => {
    const prev = i === 0 ? c.revenue0 : c.revenues[i - 1]!;
    return prev > 0 ? rev / prev - 1 : 0;
  });
}

function evaluateScenario(drivers: ModelDrivers, r: number, shares: number, bridge: EquityBridge, options: { midYear?: boolean }): ScenarioResult {
  requireDiscountRate(r);
  if (!(shares > 0)) throw new ValuationCalcError("shares", "shares must be positive");
  const notes: string[] = [];
  const midYear = options.midYear === true;
  switch (drivers.modelType) {
    case "fcff": {
      requireFinite(drivers.revenue0, "revenue0");
      const path = drivers.path;
      const years = horizonOf(path);
      requireYears(path.revenueGrowth, "revenueGrowth", years);
      requireYears(path.operatingMargin, "operatingMargin", years);
      const tax = requireYears(path.taxRate, "taxRate", years);
      if (drivers.interestPath !== undefined) requireYears(drivers.interestPath, "interestPath", years);
      const capitalPlan = capitalPlanOf(path, years);
      const s2c = capitalPlan ? null : requireYears(path.salesToCapital, "salesToCapital", years);
      const normalization = path.normalization ? requireYears(path.normalization, "normalization", years) : new Array<number>(years).fill(0);
      const buildCapex = path.buildCapex ? requireYears(path.buildCapex, "buildCapex", years) : null;
      if (buildCapex?.some(v => v < 0)) throw new ValuationCalcError("invalid_input", "buildCapex cannot be negative");
      // The build may peak in any year, but it has to end inside the horizon: a terminal that still carries it would be a steady state misread.
      if (buildCapex && buildCapex[years - 1]! > 0) throw new ValuationCalcError("invalid_input", `buildCapex must end inside the horizon: year ${years} still carries ${buildCapex[years - 1]}; extend the horizon or let the build taper to 0`);
      requireRates(r, drivers.terminalGrowth);
      const consolidated = consolidateFcffPath(drivers, years);
      if (consolidated.segments) notes.push(`segment-driven FCFF consolidated across ${consolidated.segments.length} segments${drivers.unallocatedEbit ? " plus unallocated EBIT" : ""}`);
      const rows: Array<Partial<YearRow>> = [], cashFlows: number[] = [];
      let depreciationCap = 0;
      for (let i = 0; i < years; i++) {
        const previous = i === 0 ? consolidated.revenue0 : consolidated.revenues[i - 1]!;
        const revenue = consolidated.revenues[i]!;
        const nopat = consolidated.ebits[i]! * (1 - tax[i]!);
        let reinvestment: number;
        if (capitalPlan) {
          reinvestment = capitalPlan.capex[i]! - capitalPlan.depreciation[i]! + capitalPlan.workingCapitalChange[i]!;
        } else {
          if (s2c![i]! <= 0) throw new ValuationCalcError("invalid_input", "salesToCapital must be positive");
          reinvestment = (revenue - previous) / s2c![i]!;
          // The legacy estimate caps capital released by shrinking revenue; explicit working-capital releases use their stated amounts.
          depreciationCap = Math.abs(nopat) * 0.25;
          if (reinvestment < 0 && -reinvestment > depreciationCap) { reinvestment = -depreciationCap; notes.push(`year ${i + 1}: negative reinvestment capped`); }
          reinvestment += buildCapex?.[i] ?? 0;
        }
        cashFlows.push(nopat - reinvestment + normalization[i]!);
        rows.push({ revenue, nopat, reinvestment, ...(capitalPlan ? { capex: capitalPlan.capex[i]!, depreciation: capitalPlan.depreciation[i]!, workingCapitalChange: capitalPlan.workingCapitalChange[i]! } : buildCapex ? { buildCapex: buildCapex[i]! } : {}) });
      }
      if (capitalPlan) notes.push("Explicit net reinvestment = capex − depreciation + change in working capital; sales-to-capital and build capex are not applied.");
      if (buildCapex) notes.push(`build capex ${buildCapex.reduce((a, b) => a + b, 0)} over ${years} years, outside the sales-to-capital reinvestment`);
      const last = rows[years - 1]!;
      let terminalNopat = last.nopat!;
      if (drivers.terminalOperatingMargin != null) {
        requireFinite(drivers.terminalOperatingMargin, "terminalOperatingMargin");
        terminalNopat = last.revenue! * drivers.terminalOperatingMargin * (1 - tax[years - 1]!);
        notes.push(`terminal NOPAT from a normalized ${(drivers.terminalOperatingMargin * 100).toFixed(1)}% margin (year ${years} margin ${(consolidated.margins[years - 1]! * 100).toFixed(1)}%)`);
      }
      const { terminalValue, reinvestmentRate } = valueDriverTerminal(terminalNopat, r, drivers.terminalGrowth, drivers.terminalRoic);
      notes.push(`terminal reinvestment rate ${(reinvestmentRate * 100).toFixed(1)}% of NOPAT`);
      if (drivers.terminalRoic < r) notes.push("terminal ROIC below the discount rate: terminal growth destroys value");
      const { pvExplicit, pvTerminal, yearly } = discountPath(cashFlows, terminalValue, r, rows, midYear);
      const enterpriseValue = pvExplicit + pvTerminal;
      let sotpTotal = 0;
      const hasSotp = Boolean(drivers.sotpAdjustments?.length);
      if (hasSotp) {
        for (const [idx, item] of drivers.sotpAdjustments!.entries()) {
          const val = requireFinite(item.equityValue, `sotpAdjustments[${item.name || idx}].equityValue`);
          sotpTotal += val;
          notes.push(`SOTP adjustment (${item.name}, ${item.basis}): ${val >= 0 ? "+" : ""}${val.toExponential(3)} equity value`);
        }
      }
      const equityValue = enterpriseValue + bridge.nonOperatingAssets - bridge.debtAndClaims + sotpTotal;
      let perShare: number;
      let effectiveShares = shares;
      let terminalEconomicShares: number | undefined;
      if (drivers.sharePath) {
        const yearlyShares = compoundedShares(shares, drivers.sharePath, years);
        const terminalShares = yearlyShares[years - 1]!;
        const explicitPerShare = yearly.reduce((sum, row, i) => sum + row.presentValue / yearlyShares[i]!, 0);
        const terminalAndBridge = pvTerminal + bridge.nonOperatingAssets - bridge.debtAndClaims + sotpTotal;
        perShare = requireFinite(explicitPerShare + terminalAndBridge / terminalShares, "per-share value");
        effectiveShares = terminalShares;
        terminalEconomicShares = terminalShares;
        const netPct = (terminalShares / shares - 1) * 100;
        notes.push(`dynamic share path: ${netPct >= 0 ? "+" : ""}${netPct.toFixed(1)}% cumulative net ${netPct >= 0 ? "dilution" : "buyback"} over ${years} years (terminal shares ${terminalShares.toExponential(3)})`);
      } else {
        perShare = shareValue(equityValue, shares);
      }
      const sotpPerShare = hasSotp ? shareValue(sotpTotal, effectiveShares) : undefined;
      return {
        perShare, equityValue, enterpriseValue, pvExplicit, pvTerminal, terminalShare: terminalShareOf(pvExplicit, pvTerminal), yearly, notes,
        ...(consolidated.segments ? { segments: consolidated.segments } : {}),
        ...(hasSotp ? { sotpPerShare } : {}),
        ...(terminalEconomicShares !== undefined ? { terminalEconomicShares } : {}),
      };
    }
    case "fcfe": {
      const cf0 = requireFinite(drivers.cfo, "cfo") - requireFinite(drivers.capex, "capex") - requireFinite(drivers.sbc, "sbc") + requireFinite(drivers.normalization, "normalization") + requireFinite(drivers.netBorrowing, "netBorrowing");
      const growth = requireYears(drivers.growth, "growth");
      requireRates(r, drivers.terminalGrowth);
      const cashFlows: number[] = []; let cf = cf0;
      for (const g of growth) { cf = cf * (1 + g); cashFlows.push(cf); }
      const { pvExplicit, pvTerminal, yearly } = discountPath(cashFlows, gordonTerminal(cf, r, drivers.terminalGrowth), r, [], midYear);
      const equityValue = pvExplicit + pvTerminal + bridge.nonOperatingEquityAdjustment;
      return { perShare: shareValue(equityValue, shares), equityValue, enterpriseValue: null, pvExplicit, pvTerminal, terminalShare: terminalShareOf(pvExplicit, pvTerminal), yearly, notes: [`FCFE[0] = ${cf0}`] };
    }
    case "revenue_fcfe": {
      const growth = requireYears(drivers.growth, "growth"), margins = requireYears(drivers.afterSbcEquityCashMargin, "afterSbcEquityCashMargin");
      requireRates(r, drivers.terminalGrowth);
      let revenue = requireFinite(drivers.revenue0, "revenue0");
      const rows: Array<Partial<YearRow>> = [], cashFlows: number[] = [];
      for (let i = 0; i < FORECAST_YEARS; i++) { revenue = revenue * (1 + growth[i]!); cashFlows.push(revenue * margins[i]!); rows.push({ revenue }); }
      const { pvExplicit, pvTerminal, yearly } = discountPath(cashFlows, gordonTerminal(cashFlows[FORECAST_YEARS - 1]!, r, drivers.terminalGrowth), r, rows, midYear);
      const equityValue = pvExplicit + pvTerminal + bridge.nonOperatingEquityAdjustment;
      return { perShare: shareValue(equityValue, shares), equityValue, enterpriseValue: null, pvExplicit, pvTerminal, terminalShare: terminalShareOf(pvExplicit, pvTerminal), yearly, notes };
    }
    case "residual_income": {
      const b0 = requireFinite(drivers.bookEquity0, "bookEquity0");
      const roe = requireYears(drivers.roe, "roe"), payout = requireYears(drivers.payout, "payout");
      const g = requireFinite(drivers.terminalGrowth, "terminalGrowth"), terminalRoe = requireFinite(drivers.terminalRoe, "terminalRoe");
      requireRates(r, g);
      if (b0 <= 0) throw new ValuationCalcError("invalid_input", "opening book equity must be positive");
      if (terminalRoe <= 0 || g < 0 || g > terminalRoe) throw new ValuationCalcError("invalid_input", "terminal ROE must be positive and at least the terminal growth");
      let book = b0; const residuals: number[] = []; const rows: Array<Partial<YearRow>> = [];
      for (let i = 0; i < FORECAST_YEARS; i++) {
        const earnings = roe[i]! * book, dividends = payout[i]! * earnings;
        residuals.push(earnings - r * book);
        rows.push({ nopat: earnings });
        book = book + earnings - dividends;
      }
      if (book <= 0) throw new ValuationCalcError("invalid_input", "book equity must stay positive through the forecast");
      const terminalResidual = (terminalRoe - r) * book;
      const terminalValue = terminalResidual / (r - g);
      const { pvExplicit, pvTerminal, yearly } = discountPath(residuals, terminalValue, r, rows, midYear);
      const equityValue = b0 + pvExplicit + pvTerminal;
      notes.push(`implied terminal payout ${((1 - g / terminalRoe) * 100).toFixed(1)}%`, `book equity after year ${FORECAST_YEARS}: ${book}`);
      return { perShare: shareValue(equityValue, shares), equityValue, enterpriseValue: null, pvExplicit, pvTerminal, terminalShare: null, yearly, notes };
    }
    case "earnings_multiple": {
      const eps = interpolate(drivers.epsLow, drivers.epsHigh, drivers.weight);
      return multipleValue(eps, drivers.multiple, drivers.horizonYears, r, shares, notes);
    }
    case "reported_earnings_multiple":
    case "proforma_earnings_multiple": {
      const eps = requireFinite(drivers.commonEarnings, "commonEarnings") / shares * requireFinite(drivers.earningsScale, "earningsScale");
      if (drivers.commonEarnings <= 0 && drivers.multiple > 0) throw new ValuationCalcError("multiple", "a positive multiple cannot value non-positive earnings");
      return multipleValue(eps, drivers.multiple, drivers.horizonYears, r, shares, notes);
    }
    case "asset_nav": {
      let assetValue = 0, tax = 0;
      for (const [i, asset] of drivers.assets.entries()) {
        const gross = requireFinite(asset.units, `assets[${i}].units`) * requireFinite(asset.price, `assets[${i}].price`);
        assetValue += gross;
        tax += Math.max(gross - requireFinite(asset.costBasis, `assets[${i}].costBasis`), 0) * requireFinite(asset.taxRate, `assets[${i}].taxRate`);
      }
      const equityValue = assetValue - tax + requireFinite(drivers.otherNetAssets, "otherNetAssets") - requireFinite(drivers.debtClaims, "debtClaims") - requireFinite(drivers.preferredClaims, "preferredClaims") - requireFinite(drivers.operatingReserve, "operatingReserve");
      notes.push(`gross asset value ${assetValue}`, `tax on gains ${tax}`);
      return { perShare: shareValue(equityValue, shares), equityValue, enterpriseValue: assetValue, pvExplicit: null, pvTerminal: null, terminalShare: null, yearly: [], notes };
    }
    case "affo_multiple": {
      const perShare = interpolate(drivers.affoLow, drivers.affoHigh, drivers.weight) - requireFinite(drivers.recurringCostPerShare, "recurringCostPerShare");
      return multipleValue(perShare, drivers.multiple, drivers.horizonYears, r, shares, notes);
    }
    case "affo_dcf": {
      const cf0 = requireFinite(drivers.annualAffo, "annualAffo") - requireFinite(drivers.recurringCost, "recurringCost");
      const growth = requireYears(drivers.growth, "growth");
      requireRates(r, drivers.terminalGrowth);
      const cashFlows: number[] = []; let cf = cf0;
      for (const g of growth) { cf = cf * (1 + g); cashFlows.push(cf); }
      const { pvExplicit, pvTerminal, yearly } = discountPath(cashFlows, gordonTerminal(cf, r, drivers.terminalGrowth), r, [], midYear);
      const equityValue = pvExplicit + pvTerminal + bridge.nonOperatingEquityAdjustment;
      return { perShare: shareValue(equityValue, shares), equityValue, enterpriseValue: null, pvExplicit, pvTerminal, terminalShare: terminalShareOf(pvExplicit, pvTerminal), yearly, notes };
    }
  }
  throw new ValuationCalcError("unsupported_model", "unsupported model type");
}

function multipleValue(perShareBasis: number, multiple: number, horizonYears: number, r: number, shares: number, notes: string[]): ScenarioResult {
  requireFinite(multiple, "multiple"); requireFinite(horizonYears, "horizonYears"); requireFinite(r, "discount rate");
  if (multiple < 0) throw new ValuationCalcError("multiple", "multiple cannot be negative");
  if (horizonYears < 0) throw new ValuationCalcError("invalid_input", "horizonYears cannot be negative");
  const perShare = requireFinite(perShareBasis * multiple, "multiple terminal value") / requireFinite((1 + r) ** horizonYears, "multiple discount divisor");
  notes.push(`per-share basis ${perShareBasis}`);
  return { perShare, equityValue: perShare * shares, enterpriseValue: null, pvExplicit: null, pvTerminal: null, terminalShare: null, yearly: [], notes };
}

/** The whole model: three scenarios, the range, the sensitivities on the base case, the market-implied path, and with a context the cross-checks and gates. */
export function calculateValuation(request: CalcRequest): ValuationModelResult {
  const r = requireDiscountRate(request.discountRate.value);
  const base = requireFinite(request.shares.base, "shares.base"), dilution = requireFinite(request.shares.dilutionReserve, "shares.dilutionReserve");
  const shares: ShareCount = { base, dilutionReserve: dilution, economic: requireFinite(base + dilution, "economic shares"), basis: request.shares.basis };
  if (shares.economic <= 0) throw new ValuationCalcError("shares", "economic shares must be positive");
  for (const key of ["nonOperatingAssets", "debtAndClaims", "nonOperatingEquityAdjustment"] as const) requireFinite(request.bridge[key], `bridge.${key}`);
  const expectedBasis = request.discountRate.basis;
  if ((request.modelType === "fcff" && expectedBasis !== "wacc") || (request.modelType !== "fcff" && request.modelType !== "asset_nav" && expectedBasis !== "cost_of_equity")) {
    throw new ValuationCalcError("invalid_input", `${request.modelType} discounts at ${request.modelType === "fcff" ? "wacc" : "cost_of_equity"}, not ${expectedBasis}`);
  }
  const midYear = request.midYear === true;
  const results = {} as Record<ScenarioKey, ScenarioEntry>;
  for (const key of SCENARIO_KEYS) {
    const scenario = request.scenarios[key];
    if (!scenario || scenario.drivers.modelType !== request.modelType) throw new ValuationCalcError("invalid_input", `scenario ${key} is missing or uses another model`);
    results[key] = { ...scenario, result: scenarioValue(scenario.drivers, r, shares.economic, request.bridge, { midYear }) };
  }
  const values = { bear: results.bear.result.perShare, base: results.base.result.perShare, bull: results.bull.result.perShare };
  if (!(values.bear <= values.base && values.base <= values.bull)) throw new ValuationCalcError("scenario_order", `scenario values are out of order (bear ${values.bear}, base ${values.base}, bull ${values.bull}); revise the assumptions`);
  if (request.modelType === "fcff") checkScenarioConsistency(request.scenarios);
  // Three-scenario probabilities on the scenarios themselves (older callers); with a judged four-scenario set in the context they come from there.
  const probabilities = request.context?.scenarioProbabilities ? [] : SCENARIO_KEYS.map(k => request.scenarios[k].probability);
  let expected: number | null = null;
  if (probabilities.length && probabilities.every(finite)) {
    const sum = probabilities.reduce((a, b) => a + b, 0);
    if (probabilities.some(p => p < 0) || Math.abs(sum - 1) > 1e-6) throw new ValuationCalcError("invalid_input", "scenario probabilities must be non-negative and sum to 1");
    expected = SCENARIO_KEYS.reduce((sum, k) => sum + request.scenarios[k].probability! * values[k], 0);
  } else if (probabilities.some(finite)) throw new ValuationCalcError("invalid_input", "give a probability for every scenario or for none");
  const range = valuationRange(values, expected, request.price);
  const sensitivities = sensitivitiesOf(request, r, shares.economic);
  const pvPrice = request.price != null ? request.price / (1 + r) ** ((request.horizonMonths ?? 0) / 12) : null;
  const implied = pvPrice != null && request.modelType === "fcff" ? impliedGrowth(request, r, shares.economic, pvPrice) : null;
  const impliedFrontier = pvPrice != null && pvPrice > 0 && request.modelType === "fcff" ? impliedFrontierOf(request, r, shares.economic, pvPrice) : undefined;
  const sensitivityGrid = request.modelType === "fcff" ? sensitivityGridOf(request, r, shares.economic) : null;
  const baseDrivers = request.scenarios.base.drivers;
  const horizonYears = baseDrivers.modelType === "fcff" ? horizonOf(baseDrivers.path) : FORECAST_YEARS;
  const limitations: string[] = [midYear ? "Cash flows are discounted mid-year; no stub period." : "Cash flows are discounted at year end; no mid-year convention and no stub period."];
  if (request.horizonMonths && !request.context) limitations.push(`Every per-share value is ${request.horizonMonths} months forward: the present value rolled at the discount rate; dividends and buybacks within the period are not deducted.`);
  if (SCENARIO_KEYS.some(k => results[k].result.perShare < 0)) limitations.push("Negative scenario results are raw residual equity shortfalls, not tradable share prices; probability-weighted results retain those raw residuals and are not limited-liability payoffs.");
  const terminalShare = results.base.result.terminalShare;
  if (terminalShare != null && terminalShare > TERMINAL_SHARE_LIMIT) limitations.push(`Terminal value is ${(terminalShare * 100).toFixed(0)}% of the base operating value.`);
  const result: ValuationModelResult = {
    calculatorVersion: CALCULATOR_VERSION, modelType: request.modelType, currency: request.currency, discountRate: request.discountRate, shares, bridge: request.bridge, scenarios: results, range, sensitivities, implied, limitations, horizonYears, midYear,
    ...(impliedFrontier?.length ? { impliedFrontier } : {}),
    ...(sensitivityGrid ? { sensitivityGrid } : {}),
  };
  if (!request.context) return withFairValueRange(request, rollForward(finiteResult(result, "valuation result"), request.horizonMonths ?? 0, r));
  // The cross-checks: the DCF beside the forward multiples, each scenario valued on its own path at the judged weights, the
  // management scenario from cited targets, the probability-weighted expectation, the anchors, the verification and the gates.
  const c = request.context;
  const weights = methodWeightsOf(c.methodWeights ?? null, c.lifecycle ?? null);
  const dcf: MethodValuation = { method: "dcf", label: "Discounted cash flow", low: values.bear, base: values.base, high: values.bull, weight: 0, basis: `${request.modelType}, ${horizonYears} years`, notes: [] };
  const forward = request.modelType === "fcff" ? forwardMethods(request, baseDrivers, results.base.result, r, shares.economic, c) : [];
  const methods = [dcf, ...forward].map(m => ({ ...m, weight: weights[m.method] }));
  const triangulation = triangulate(methods);
  for (const key of SCENARIO_KEYS) results[key].valuation = scenarioValuation(request, results[key].drivers, results[key].result, r, shares.economic, c, weights);
  const weighted = { bear: results.bear.valuation!.perShare, base: results.base.valuation!.perShare, bull: results.bull.valuation!.perShare };
  if (!(weighted.bear <= weighted.base && weighted.base <= weighted.bull)) throw new ValuationCalcError("scenario_order", `method-weighted scenario values are out of order (bear ${weighted.bear}, base ${weighted.base}, bull ${weighted.bull}); the forward multiples on the paths disagree with the DCF order; revise the paths`);
  const management = managementScenarioOf(request, r, shares.economic, c, weights);
  const judged = c.scenarioProbabilities ?? null;
  let expectedWeighted: number | null = null;
  if (judged) {
    const list = EXTENDED_SCENARIO_KEYS.map(k => requireFinite(judged[k]?.probability, `scenarioProbabilities.${k}`));
    if (list.some(p => p < 0) || Math.abs(list.reduce((a, b) => a + b, 0) - 1) > 1e-6) throw new ValuationCalcError("invalid_input", `scenario probabilities must be non-negative and sum to 1 (bear ${list[0]}, base ${list[1]}, management ${list[2]}, bull ${list[3]})`);
    if (!management && judged.management.probability > 0) throw new ValuationCalcError("invalid_input", "the management scenario could not be computed (no cited total-revenue target inside the horizon, or the target path does not value); give it probability 0 with the reason");
    for (const k of SCENARIO_KEYS) results[k].probability = judged[k].probability;
    if (management) management.probability = judged.management.probability;
    expectedWeighted = SCENARIO_KEYS.reduce((sum, k) => sum + judged[k].probability * weighted[k], 0) + (management ? judged.management.probability * management.valuation!.perShare : 0);
  } else if (expected != null) expectedWeighted = SCENARIO_KEYS.reduce((sum, k) => sum + request.scenarios[k].probability! * weighted[k], 0);
  const weightedRange = valuationRange(weighted, expectedWeighted, request.price);
  const verification = c.facts ? verifyCitedInputs(request, c.facts) : null;
  const multipleHistory = c.multipleHistory ?? null, trailingEbitda = c.trailing?.ebitda ?? null;
  const impliedMultiple = results.base.result.enterpriseValue != null && trailingEbitda != null && trailingEbitda > 0 ? results.base.result.enterpriseValue / trailingEbitda : null;
  const managementRows = c.management && c.periodEnd && baseDrivers.modelType === "fcff" ? managementComparisonRows(baseDrivers, c.management, c.periodEnd) : [];
  const managementComparison: ManagementComparison | null = managementRows.length ? { rows: managementRows, explanation: c.managementComparison?.rationale ?? "", evidenceIds: c.managementComparison?.evidenceIds ?? [] } : null;
  const managementGateRow = c.management && c.periodEnd && baseDrivers.modelType === "fcff" ? managementGate(baseDrivers, c.management, c.periodEnd) : null;
  const consensusNote: ConsensusNote = c.consensusNote ?? (c.consensus ? { status: "cited", source: c.consensus.evidenceId, reason: null } : { status: "unavailable", source: null, reason: null });
  const judgedWeights = methodWeightJudgements(c.methodWeights ?? null);
  // The published figures are rolled to the horizon before the gates, so a consensus target (itself a 12-month figure) is compared with the published base.
  const rolled = rollForward({ ...result, scenarios: results, range: weightedRange, methods, triangulation, managementScenario: management }, request.horizonMonths ?? 0, r);
  const gates = sanityGates({ result: rolled, riskFree: c.riskFree ?? null, anchor: c.anchor ?? null, consensus: c.consensus ?? null, consensusNote, triangulation: rolled.triangulation ?? null, methods: rolled.methods ?? null, verification, impliedMultiple, multipleHistory, peers: c.peers ?? null, management: managementGateRow, macroPack: c.macroPack ?? null, forwardYears: c.forwardYears ?? 3 });
  const macroAnchors = macroAnchorsOf(c.macroPack);
  const macroStressTests = macroStressTestsOf(request, rolled.scenarios.base.result.perShare, r, shares.economic, c.macroPack);
  if (appliedMethodCount(triangulation) < 2) limitations.push("No forward-multiple cross-check: fewer than two valuation methods have usable values and positive weights.");
  if (forward.some(m => m.base != null)) limitations.push("The range weighs each scenario's DCF with the forward multiples on its own path at the judged weights; the sensitivities, the terminal share and the market-implied growth are on the base DCF alone.");
  if (request.horizonMonths) limitations.push(`Every per-share value is ${request.horizonMonths} months forward: the present value rolled at the discount rate; dividends and buybacks within the period are not deducted.`);
  return withFairValueRange(request, finiteResult({ ...rolled, limitations, gates, anchors: { revenue: c.anchor ?? null }, verification, peers: c.peers ?? null, consensus: c.consensus ?? null,
    ...(judgedWeights ? { methodWeights: judgedWeights } : {}), ...(judged ? { scenarioProbabilities: judged } : {}), managementComparison, consensusNote,
    ...(macroAnchors ? { macroAnchors } : {}), ...(macroStressTests?.length ? { macroStressTests } : {}) }, "valuation result"));
}

function macroAnchorsOf(macroPack: MacroValuationPack | null | undefined): ValuationMacroAnchors | undefined {
  if (!macroPack) return undefined;
  const curve = macroPack.discountAnchors.yieldCurveAnalysis ?? null;
  const activeSignals = (macroPack.activeSignals ?? [])
    .filter(s => s.severity === "critical" || s.severity === "alert" || s.severity === "watch")
    .slice(0, 6)
    .map(s => ({
      signalId: s.signalId,
      category: s.category,
      severity: s.severity,
      titleZh: s.titleZh,
      valuationImpactZh: s.valuationImpactZh,
    }));
  return {
    snapshotId: macroPack.snapshotId,
    asOf: macroPack.asOf,
    regime: macroPack.regime,
    materialAnchorHash: macroPack.materialAnchorHash,
    riskFree10y: macroPack.discountAnchors.riskFree10y,
    realRate10y: macroPack.discountAnchors.realRate10y,
    breakeven10y: macroPack.discountAnchors.breakeven10y,
    impliedErp: macroPack.discountAnchors.impliedErp,
    erpSource: macroPack.discountAnchors.erpSource,
    igOasBps: macroPack.discountAnchors.igOasBps,
    bbbOasBps: macroPack.discountAnchors.bbbOasBps,
    hyOasBps: macroPack.discountAnchors.hyOasBps,
    longRunNominalGrowth: macroPack.growthAnchors.longRunNominalGrowth,
    terminalGrowthCeiling: macroPack.growthAnchors.terminalGrowthCeiling,
    effectiveCostOfDebtAnchor: macroPack.discountAnchors.effectiveCostOfDebtAnchor,
    waccSpreadSignal: macroPack.discountAnchors.waccSpreadSignal,
    curveSlope10y2yBps: macroPack.discountAnchors.curveSlope10y2yBps,
    curveSlope10y3mBps: macroPack.discountAnchors.curveSlope10y3mBps,
    yieldCurveStatus: curve?.status ?? null,
    yieldCurveInverted: curve?.isInverted ?? ((macroPack.discountAnchors.curveSlope10y2yBps !== null && macroPack.discountAnchors.curveSlope10y2yBps < 0) || (macroPack.discountAnchors.curveSlope10y3mBps !== null && macroPack.discountAnchors.curveSlope10y3mBps < 0)),
    curveInversionDays: curve?.inversionDurationDays ?? null,
    yieldCurveSummaryZh: curve?.headlineZh ?? null,
    yieldCurveValuationImpactZh: curve?.valuationImpactZh ?? null,
    ...(activeSignals.length ? { activeMacroSignals: activeSignals } : {}),
  };
}

function macroStressTestsOf(
  request: CalcRequest,
  basePerShare: number,
  r: number,
  shares: number,
  macroPack: MacroValuationPack | null | undefined,
): ValuationMacroStressResult[] | undefined {
  if (!macroPack?.stressShocks.length) return undefined;
  const comps = request.discountRate.components;
  const beta = comps?.beta ?? 1;
  const eqWeight = comps?.equityWeight ?? 0.85;
  const tax = comps?.taxRate ?? 0.21;
  const horizonYears = (request.horizonMonths ?? 0) / 12;
  const baseDrivers = request.scenarios.base.drivers;
  const out: ValuationMacroStressResult[] = [];

  for (const shock of macroPack.stressShocks) {
    try {
      const rfShift = shock.rfDeltaBps / 10_000;
      const erpShift = shock.erpDeltaBps / 10_000;
      const debtSpreadShift = (shock.hyOasDeltaBps * 0.4) / 10_000;
      const keShift = rfShift + beta * erpShift;
      const kdAfterTaxShift = (rfShift + debtSpreadShift) * (1 - tax);
      const stressedWacc = Math.max(0.04, Math.min(0.25, r + eqWeight * keShift + (1 - eqWeight) * kdAfterTaxShift));

      const stressedDrivers: ModelDrivers = "terminalGrowth" in baseDrivers
        ? {
          ...baseDrivers,
          terminalGrowth: Math.max(-0.01, Math.min(stressedWacc - 0.005, baseDrivers.terminalGrowth + shock.growthDeltaBps / 10_000)),
        }
        : baseDrivers;

      const evalResult = evaluateScenario(stressedDrivers, stressedWacc, shares, request.bridge, { midYear: request.midYear === true });
      const rolledPerShare = horizonYears > 0 ? evalResult.perShare * Math.pow(1 + stressedWacc, horizonYears) : evalResult.perShare;
      const changePercent = Math.abs(basePerShare) > 1e-6 ? ((rolledPerShare - basePerShare) / Math.abs(basePerShare)) * 100 : 0;

      out.push({
        id: shock.id,
        labelEn: shock.labelEn,
        labelZh: shock.labelZh,
        rfDeltaBps: shock.rfDeltaBps,
        erpDeltaBps: shock.erpDeltaBps,
        growthDeltaBps: shock.growthDeltaBps,
        stressedWacc: Math.round(stressedWacc * 100_000) / 100_000,
        stressedPerShare: Math.round(rolledPerShare * 100) / 100,
        changePercent: Math.round(changePercent * 10) / 10,
      });
    } catch {
      // Skip individual shock if driver constraints disallow stress excursion
    }
  }
  return out;
}

/** Evaluate the normal bounds with the same economics as the base, without adding them to the probability distribution. */
function withFairValueRange(request: CalcRequest, model: ValuationModelResult): ValuationModelResult {
  const basis = request.fairValueBasis;
  if (!basis) return model;
  if (basis.status === "unavailable") return { ...model, fairValueRange: { ...basis } };
  const missingFinance = request.bridge.leaseTreatment === "operating_expense" ? missingFinancingFactIds(request.context?.facts ?? []) : [];
  if (missingFinance.length) throw new ValuationCalcError("invalid_input", `normal fair-value range has unresolved inputs: ${missingFinance.join(", ")}; read the missing facts or declare fairValueBasis unavailable; never substitute zero or total leases`);
  const weights = request.context ? methodWeightsOf(request.context.methodWeights ?? null, request.context.lifecycle ?? null) : { dcf: 1, ev_ebitda_forward: 0, pe_forward: 0 };
  const baseValuation = model.scenarios.base.valuation ?? { methods: { dcf: model.range.base, ev_ebitda_forward: null, pe_forward: null }, weights, perShare: model.range.base };
  const check = (name: string, value: ValuationModelResult, valuation: ScenarioValuation) => {
    const failed = value.gates?.filter(g => g.status === "fail") ?? [];
    if (failed.length) throw new ValuationCalcError("invalid_input", `fair value ${name}: ${failed.map(g => `${g.key}: ${g.detail}`).join("; ")}`);
    const missing = VALUATION_METHODS.filter(k => weights[k] > 0 && valuation.methods[k] == null);
    if (missing.length) throw new ValuationCalcError("invalid_input", `fair value ${name}: positive-weight methods ${missing.join(", ")} are unavailable; revise the shared method weights or declare fairValueBasis unavailable`);
  };
  check("base", model, baseValuation);
  const evaluate = (name: "lower" | "upper", input: NormalCaseInput): NormalCaseResult => {
    if (input.drivers.modelType !== request.modelType) throw new ValuationCalcError("invalid_input", `fair value ${name} must use the base model type`);
    const base = request.scenarios.base.drivers;
    if (input.drivers.modelType === "fcff" && base.modelType === "fcff" && !!input.drivers.path.capitalPlan !== !!base.path.capitalPlan) throw new ValuationCalcError("invalid_input", `fair value ${name} must use the base investment mode`);
    const horizon = (drivers: ModelDrivers) => drivers.modelType === "fcff" ? horizonOf(drivers.path) : "horizonYears" in drivers ? drivers.horizonYears : FORECAST_YEARS;
    if (horizon(input.drivers) !== horizon(base)) throw new ValuationCalcError("invalid_input", `fair value ${name} must use the base forecast horizon`);
    const scenario: ScenarioAssumptions = { ...input, probability: null };
    const context: CalcContext = { ...request.context, management: null, scenarioProbabilities: null, managementComparison: null };
    const calculated = calculateValuation({ ...request, fairValueBasis: undefined, scenarios: { bear: scenario, base: scenario, bull: scenario }, context: request.context ? context : undefined });
    const valuation = calculated.scenarios.base.valuation ?? { methods: { dcf: calculated.range.base, ev_ebitda_forward: null, pe_forward: null }, weights, perShare: calculated.range.base };
    check(name, calculated, valuation);
    return { ...input, result: calculated.scenarios.base.result, valuation, gates: calculated.gates ?? [], verification: calculated.verification ?? null };
  };
  const lower = evaluate("lower", basis.lower), upper = evaluate("upper", basis.upper);
  const low = lower.valuation.perShare, base = model.range.base, high = upper.valuation.perShare;
  if (low > base || base > high) throw new ValuationCalcError("scenario_order", `normal fair values are out of order (lower ${low}, base ${base}, upper ${high}); revise the normal operating paths`);
  const fairValueRange: FairValueRange = { status: "available", kind: "normal_cases", low, base, high, lower, upper, rationale: basis.rationale, evidenceIds: [...basis.evidenceIds] };
  return finiteResult({ ...model, fairValueRange }, "fair value range");
}

/** The judged weights with their rationale, when every method was given one; plain numbers leave nothing to publish. */
function methodWeightJudgements(explicit: CalcContext["methodWeights"]): MethodWeights | null {
  if (!explicit) return null;
  const out = {} as MethodWeights;
  for (const key of VALUATION_METHODS) {
    const raw = explicit[key];
    if (!raw || typeof raw !== "object") return null;
    out[key] = { weight: raw.weight, rationale: raw.rationale, evidenceIds: [...raw.evidenceIds] };
  }
  return out;
}

/**
 * One scenario's value by method on its own path: the DCF, and the forward multiples at the peers' median applied to that
 * path's year-`h` EBITDA and core EPS; the judged weights renormalized over the methods that have a value. A method the
 * weights name but the path cannot apply leaves its weight to the others (the `method_unavailable` gate says so); when no
 * weighted method applies the DCF stands alone.
 */
function scenarioValuation(request: CalcRequest, drivers: ModelDrivers, result: ScenarioResult, r: number, shares: number, c: CalcContext, weights: Record<ValuationMethodKey, number>): ScenarioValuation {
  const methods: Record<ValuationMethodKey, number | null> = { dcf: result.perShare, ev_ebitda_forward: null, pe_forward: null };
  if (drivers.modelType === "fcff") for (const m of forwardMethods(request, drivers, result, r, shares, c)) methods[m.method] = m.base;
  const applied = VALUATION_METHODS.filter(k => methods[k] != null && weights[k] > 0);
  const total = applied.reduce((sum, k) => sum + weights[k], 0);
  const applicable = total > 0 ? applied : (["dcf"] as ValuationMethodKey[]);
  const share = total > 0 ? total : 1;
  const normalized = Object.fromEntries(VALUATION_METHODS.map(k => [k, applicable.includes(k) ? (total > 0 ? weights[k] : 1) / share : 0])) as Record<ValuationMethodKey, number>;
  const perShare = VALUATION_METHODS.reduce((sum, k) => sum + normalized[k] * (methods[k] ?? 0), 0);
  return finiteResult({ methods, weights: normalized, perShare }, "scenario valuation");
}

/**
 * The management scenario: the cited targets on the model's own rate, shares, bridge, horizon, tax and sales-to-capital,
 * valued like the researched scenarios and cross-checked on its own path; null without targets inside the horizon.
 */
function managementScenarioOf(request: CalcRequest, r: number, shares: number, c: CalcContext, weights: Record<ValuationMethodKey, number>): ManagementScenario | null {
  const base = request.scenarios.base.drivers;
  if (!c.management || !c.periodEnd || base.modelType !== "fcff") return null;
  const built = managementDrivers(base, c.management, c.periodEnd, managementFactsOf(c.facts ?? [], base.revenue0));
  if (!built) return null;
  // Management targets are company-wide consolidated paths; strip base segments so evaluateScenario values the target path.
  const mgmtDrivers: FcffDrivers = { ...built.drivers };
  delete mgmtDrivers.segments;
  delete mgmtDrivers.unallocatedEbit;
  try {
    const result = scenarioValue(mgmtDrivers, r, shares, request.bridge, { midYear: request.midYear === true });
    const sub = calculateValuation({ ...managementRequest(request, mgmtDrivers), fairValueBasis: undefined });
    const valuation = scenarioValuation(request, mgmtDrivers, result, r, shares, c, weights);
    const judged = c.scenarioProbabilities?.management ?? null;
    const revenue = built.anchors.filter(a => a.metric === "revenue").map(a => `FY${a.fiscalYear} revenue ${(a.target / 1e9).toFixed(1)}B in year ${a.year}`).join(", ");
    const narrative = `Management's cited targets delivered as stated: ${revenue || "the cited targets"}; ${built.notes.join("; ")}. Computed by code from the targets on the base case's discount rate, shares, bridge, horizon, tax and sales-to-capital; never the base.`;
    return { label: "Management scenario (cited targets)", narrative, probability: judged?.probability ?? null, triggers: [], invalidation: [], evidenceIds: judged?.evidenceIds ?? [], drivers: mgmtDrivers, result, valuation,
      triangulation: sub.triangulation ?? null, methods: sub.methods ?? [], anchors: built.anchors, sources: c.management.sources, notes: built.notes };
  } catch (error) {
    if (error instanceof ValuationCalcError && !/finite number/.test(error.message)) return null;
    throw error;
  }
}

/** The forward EV/EBITDA and P/E methods on a path, `forwardYears` ahead, at the ranking peers' quartiles. */
function forwardMethods(request: CalcRequest, drivers: ModelDrivers, scenario: ScenarioResult, r: number, shares: number, c: CalcContext): MethodValuation[] {
  const peers = c.peers ?? null;
  if (drivers.modelType !== "fcff") return [];
  const h = Math.min(Math.max(Math.round(c.forwardYears ?? 3), 1), scenario.yearly.length);
  const metrics = forwardFundamentals(drivers, h, {
    da0: c.trailing?.da ?? null,
    interestExpense0: c.trailing?.interestExpense ?? null,
    shares,
    costOfDebt: request.discountRate.components.costOfDebt,
    cashFlowPath: scenario.yearly.map(y => y.cashFlow),
  });
  const pvExplicit = scenario.yearly.slice(0, h).reduce((sum, y) => sum + y.presentValue, 0);
  const evShares = drivers.sharePath ? compoundedShares(shares, drivers.sharePath, horizonOf(drivers.path))[h - 1]! : shares;
  const out: MethodValuation[] = [];
  const unavailable = (method: ValuationMethodKey, label: string, basis: string, why: string): MethodValuation => ({ method, label, low: null, base: null, high: null, weight: 0, basis, notes: [why] });
  if (peers?.evToEbitda && metrics.ebitda != null && metrics.ebitda > 0) {
    const v = forwardMultipleValue({ metric: metrics.ebitda, multiples: peers.evToEbitda, horizonYears: h, r, kind: "ev", bridge: request.bridge, shares: evShares, pvExplicit });
    out.push({ method: "ev_ebitda_forward", label: `EV/EBITDA on year ${h}`, ...v, weight: 0, basis: `year ${h} EBITDA ${metrics.ebitda.toExponential(3)} × peers p25/median/p75 ${peers.evToEbitda.p25.toFixed(1)}/${peers.evToEbitda.median.toFixed(1)}/${peers.evToEbitda.p75.toFixed(1)} (${peers.evToEbitda.count} peers), terminal enterprise value discounted ${h} years at WACC ${(r * 100).toFixed(2)}%; plus each interim FCFF present value, then today's non-operating assets less claims`, notes: metrics.notes });
  } else out.push(unavailable("ev_ebitda_forward", `EV/EBITDA on year ${h}`, "not applied", peers?.evToEbitda ? "forward EBITDA is not positive" : "no peer EV/EBITDA"));
  const costOfEquity = request.discountRate.components.costOfEquity;
  const hasEquityRate = finite(costOfEquity) && costOfEquity > 0;
  if (peers?.peRatio && metrics.eps != null && metrics.eps > 0 && hasEquityRate) {
    const v = forwardMultipleValue({ metric: metrics.eps, multiples: peers.peRatio, horizonYears: h, r: costOfEquity, kind: "equity" });
    out.push({ method: "pe_forward", label: `P/E on year ${h}`, ...v, weight: 0, basis: `year ${h} core EPS ${metrics.eps.toFixed(2)} × peers p25/median/p75 ${peers.peRatio.p25.toFixed(1)}/${peers.peRatio.median.toFixed(1)}/${peers.peRatio.p75.toFixed(1)} (${peers.peRatio.count} peers), future equity price discounted ${h} years at cost of equity ${(costOfEquity * 100).toFixed(2)}%`, notes: [...metrics.notes, drivers.interestPath ? "This is a present-value reference for a future EPS-times-multiple share price, using the explicit interest path; interim dividends are not separately modeled." : "This is a present-value reference for a future EPS-times-multiple share price, using the trailing-interest (plus incremental build financing when applicable) assumption. Interim dividends are not separately modeled; this is not a complete FCFE valuation."] });
  } else out.push(unavailable("pe_forward", `P/E on year ${h}`, "not applied", metrics.epsStatus === "insufficient_data" ? "Insufficient data: trailing interest expense is unknown; forward EPS and P/E are unavailable" : !hasEquityRate ? "Insufficient data: a positive sourced cost of equity is unavailable; P/E is not discounted at WACC" : peers?.peRatio ? "forward core EPS is not positive" : "no peer P/E"));
  return out;
}

/** The same after-interest operating earnings basis for peer P/E denominators and the subject's projected EPS. */
export function coreEquityEarnings(ebit: number, interestExpense: number | null, taxRate: number): number | null {
  if (interestExpense == null) return null;
  return requireFinite((requireFinite(ebit, "EBIT") - requireFinite(interestExpense, "interest expense")) * (1 - requireFinite(taxRate, "tax rate")), "core equity earnings");
}

/** Year-`h` EBITDA and core EPS: D&A from the explicit plan or scaled with revenue; dynamic interest & share paths supported. */
export function forwardFundamentals(
  drivers: FcffDrivers,
  h: number,
  input: { da0: number | null; interestExpense0: number | null; shares: number; costOfDebt?: number | null; cashFlowPath?: number[] },
): { revenue: number; ebit: number; ebitda: number | null; eps: number | null; epsStatus: "ready" | "insufficient_data"; notes: string[] } {
  const years = horizonOf(drivers.path);
  const n = Math.min(Math.max(h, 1), years);
  const consolidated = consolidateFcffPath(drivers, years);
  const revenue = consolidated.revenues[n - 1]!;
  const ebit = consolidated.ebits[n - 1]!;
  const notes: string[] = [];
  const capitalPlan = capitalPlanOf(drivers.path, years);
  const da = capitalPlan ? capitalPlan.depreciation[n - 1]! : input.da0 != null && consolidated.revenue0 > 0 ? input.da0 * revenue / consolidated.revenue0 : null;
  if (capitalPlan) notes.push(`year ${n} depreciation ${da} from the explicit capital plan`);
  if (da == null) notes.push("no trailing D&A: EBITDA not projected");
  let interest: number | null;
  if (drivers.interestPath != null) {
    const interestPath = requireYears(drivers.interestPath, "interestPath", years);
    interest = interestPath[n - 1]!;
    notes.push(`year ${n} interest expense ${interest.toExponential(2)} from explicit interestPath`);
  } else {
    interest = input.interestExpense0;
    if (interest != null) requireFinite(interest, "interest expense");
    if (capitalPlan && input.cashFlowPath && input.cashFlowPath.length >= n && finite(input.costOfDebt) && input.costOfDebt >= 0) {
      const cumFcff = input.cashFlowPath.slice(0, n).reduce((sum, cf) => sum + cf, 0);
      if (cumFcff < 0 && interest != null) {
        const incremental = -cumFcff * input.costOfDebt * 0.5;
        interest += incremental;
        notes.push(`incremental build financing interest +${incremental.toExponential(2)} on cumulative negative FCFF ${cumFcff.toExponential(2)} through year ${n} at ${(input.costOfDebt * 100).toFixed(2)}% cost of debt`);
      }
    }
  }
  const effectiveShares = drivers.sharePath ? compoundedShares(input.shares, drivers.sharePath, years)[n - 1]! : input.shares;
  if (drivers.sharePath) notes.push(`year ${n} EPS denominator uses compounded shares ${effectiveShares.toExponential(3)} from sharePath`);
  const earnings = coreEquityEarnings(ebit, interest, drivers.path.taxRate[n - 1]!);
  const eps = earnings != null && effectiveShares > 0 ? earnings / effectiveShares : null;
  if (interest == null) notes.push("Insufficient data: trailing interest expense is unknown; EPS not projected");
  else notes.push(`core EPS excludes securities gains: (EBIT − interest ${interest.toExponential(2)}) × (1 − tax)`);
  return finiteResult({ revenue, ebit, ebitda: da != null ? ebit + da : null, eps, epsStatus: eps == null ? "insufficient_data" as const : "ready" as const, notes }, "forward fundamentals");
}

/**
 * Enterprise exit value and each interim FCFF are discounted at WACC before today's equity bridge.
 * An equity exit price is discounted at the separately supplied cost of equity; it is already after financing claims.
 */
function forwardMultipleValue(input: { metric: number; multiples: MultipleQuartiles; horizonYears: number; r: number } & ({ kind: "ev"; bridge: EquityBridge; shares: number; pvExplicit: number } | { kind: "equity" })): { low: number; base: number; high: number } {
  const { metric, multiples, horizonYears: h, r } = input;
  requireFinite(metric, "forward metric"); requireFinite(r, "discount rate");
  requireDiscountRate(r);
  if (input.kind === "ev" && !(input.shares > 0)) throw new ValuationCalcError("shares", "shares must be positive");
  if (h < 0) throw new ValuationCalcError("invalid_input", "horizonYears cannot be negative");
  const discount = requireFinite((1 + r) ** h, "forward discount divisor");
  const value = (multiple: number) => {
    if (multiple < 0) throw new ValuationCalcError("multiple", "multiple cannot be negative");
    if (input.kind === "equity") return requireFinite(metric * multiple, "forward terminal value") / discount;
    const enterpriseValue = requireFinite(input.pvExplicit, "interim FCFF present value") + requireFinite(metric * multiple, "forward terminal value") / discount;
    return requireFinite(enterpriseValue + input.bridge.nonOperatingAssets - input.bridge.debtAndClaims, "present equity value") / input.shares;
  };
  return finiteResult({ low: value(multiples.p25), base: value(multiples.median), high: value(multiples.p75) }, "forward multiple result");
}

/** The tolerance on weights and probabilities summing to 1. */
export const WEIGHT_SUM_TOLERANCE = 1e-6;
/**
 * The method weights: explicit ones (judged by the model, plain numbers or with their rationale) must name every method,
 * be non-negative and sum to 1 within `WEIGHT_SUM_TOLERANCE`, else they are rejected; none are bounded or renormalized.
 * Without explicit weights the life-cycle defaults apply (the code-only prior; never the published run, whose tool requires them).
 */
function methodWeightsOf(explicit: CalcContext["methodWeights"], lifecycle: Lifecycle | null): Record<ValuationMethodKey, number> {
  const defaults: Record<Lifecycle, Record<ValuationMethodKey, number>> = {
    build: { dcf: 0.5, ev_ebitda_forward: 0.3, pe_forward: 0.2 }, growth: { dcf: 0.6, ev_ebitda_forward: 0.25, pe_forward: 0.15 }, mature: { dcf: 0.7, ev_ebitda_forward: 0.15, pe_forward: 0.15 },
  };
  if (!explicit) return { ...defaults[lifecycle ?? "mature"] };
  const chosen = {} as Record<ValuationMethodKey, number>;
  for (const key of VALUATION_METHODS) {
    const raw = explicit[key];
    const w = raw && typeof raw === "object" ? raw.weight : raw;
    if (!finite(w) || w < 0) throw new ValuationCalcError("invalid_input", `methodWeights.${key} must be a non-negative number`);
    chosen[key] = w;
  }
  const total = VALUATION_METHODS.reduce((sum, k) => sum + chosen[k], 0);
  if (Math.abs(total - 1) > WEIGHT_SUM_TOLERANCE) throw new ValuationCalcError("invalid_input", `method weights must sum to 1 (dcf ${chosen.dcf} + ev_ebitda_forward ${chosen.ev_ebitda_forward} + pe_forward ${chosen.pe_forward} = ${total})`);
  return chosen;
}

/** Triangulation weights are positive only for methods with usable values that contributed to the result. */
const appliedMethodCount = (triangulation: Triangulation | null): number => triangulation ? Object.values(triangulation.weights).filter(w => w > 0).length : 0;

/** The football field: method weights renormalized over the methods that applied; dispersion is max/min of the bases. */
function triangulate(methods: MethodValuation[]): Triangulation | null {
  const applied = methods.filter(m => m.base != null && m.low != null && m.high != null && m.weight > 0);
  if (!applied.length) return null;
  const total = applied.reduce((sum, m) => sum + m.weight, 0);
  const weighted = (pick: (m: MethodValuation) => number) => applied.reduce((sum, m) => sum + m.weight / total * pick(m), 0);
  const bases = applied.map(m => m.base!);
  const min = Math.min(...bases), max = Math.max(...bases);
  const weights = Object.fromEntries(VALUATION_METHODS.map(k => [k, applied.find(m => m.method === k) ? applied.find(m => m.method === k)!.weight / total : 0])) as Record<ValuationMethodKey, number>;
  return { low: weighted(m => m.low!), base: weighted(m => m.base!), high: weighted(m => m.high!), dispersion: min > 0 ? max / min : null, weights };
}

export type PeerMultipleInput = {
  ticker: string;
  price: number | null;
  shares: number | null;
  ebitda: number | null;
  coreEarnings: number | null;
  netDebt: number | null;
  weight?: number | null;
  revenueGrowthTtm?: number | null;
  operatingMarginTtm?: number | null;
  capexToEbitdaTtm?: number | null;
};
export type SubjectQuality = {
  revenueGrowthTtm?: number | null;
  operatingMarginTtm?: number | null;
  capexToEbitdaTtm?: number | null;
};

/**
 * Quartiles of the peers' trailing EV/EBITDA and core P/E at their reference closes; peers without a figure are left out.
 * A peer's `weight` (default equal) is its share of the weighted quartiles; weights are renormalized over the peers that answer.
 * Optional peer growth/margin/capex-intensity figures and `subjectQuality` populate `peerQuality` and `qualitySpread`.
 */
export function peerMultiplesOf(
  peers: PeerMultipleInput[],
  asOf: string,
  basis?: PeerSelectionBasis,
  subjectQuality?: SubjectQuality | null,
): PeerMultiples | null {
  const ev: Array<{ value: number; weight: number }> = [];
  const pe: Array<{ value: number; weight: number }> = [];
  const growthPts: Array<{ value: number; weight: number }> = [];
  const marginPts: Array<{ value: number; weight: number }> = [];
  const capexPts: Array<{ value: number; weight: number }> = [];
  const peerQuality: NonNullable<PeerMultiples["peerQuality"]> = [];
  const answered: string[] = [], notes: string[] = [], weights: Record<string, number> = {};
  for (const p of peers) {
    if (!finite(p.price) || !finite(p.shares) || !(p.price! > 0) || !(p.shares! > 0)) { notes.push(`${p.ticker}: no quote or share count`); continue; }
    const marketCap = p.price! * p.shares!, weight = finite(p.weight) && p.weight! > 0 ? p.weight! : 1;
    let used = false;
    let evVal: number | null = null;
    let peVal: number | null = null;
    if (finite(p.ebitda) && p.ebitda! > 0 && finite(p.netDebt)) { evVal = (marketCap + p.netDebt!) / p.ebitda!; ev.push({ value: evVal, weight }); used = true; }
    if (finite(p.coreEarnings) && p.coreEarnings! > 0) { peVal = marketCap / p.coreEarnings!; pe.push({ value: peVal, weight }); used = true; }
    if (used) {
      answered.push(p.ticker);
      weights[p.ticker] = weight;
      const revenueGrowthTtm = finite(p.revenueGrowthTtm) ? p.revenueGrowthTtm : null;
      const operatingMarginTtm = finite(p.operatingMarginTtm) ? p.operatingMarginTtm : null;
      const capexToEbitdaTtm = finite(p.capexToEbitdaTtm) && p.capexToEbitdaTtm >= 0 ? p.capexToEbitdaTtm : null;
      if (revenueGrowthTtm != null) growthPts.push({ value: revenueGrowthTtm, weight });
      if (operatingMarginTtm != null) marginPts.push({ value: operatingMarginTtm, weight });
      if (capexToEbitdaTtm != null) capexPts.push({ value: capexToEbitdaTtm, weight });
      peerQuality.push({ ticker: p.ticker, revenueGrowthTtm, operatingMarginTtm, ...(capexToEbitdaTtm != null ? { capexToEbitdaTtm } : {}), evToEbitda: evVal, peRatio: peVal });
    } else notes.push(`${p.ticker}: no positive EBITDA or core earnings`);
  }
  if (!answered.length) return null;
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  for (const t of answered) weights[t] = weights[t]! / total;
  const quartiles = (list: Array<{ value: number; weight: number }>): MultipleQuartiles | null => list.length < 2 ? null : { p25: weightedQuantile(list, 0.25), median: weightedQuantile(list, 0.5), p75: weightedQuantile(list, 0.75), count: list.length };
  const rawMedianGrowth = growthPts.length ? weightedQuantile(growthPts, 0.5) : null;
  const rawMedianMargin = marginPts.length ? weightedQuantile(marginPts, 0.5) : null;
  const rawMedianCapex = capexPts.length ? weightedQuantile(capexPts, 0.5) : null;
  const peerMedianGrowth = finite(rawMedianGrowth) ? rawMedianGrowth : null;
  const peerMedianMargin = finite(rawMedianMargin) ? rawMedianMargin : null;
  const peerMedianCapexToEbitda = finite(rawMedianCapex) ? rawMedianCapex : null;
  const subjectGrowth = finite(subjectQuality?.revenueGrowthTtm) ? subjectQuality!.revenueGrowthTtm! : null;
  const subjectMargin = finite(subjectQuality?.operatingMarginTtm) ? subjectQuality!.operatingMarginTtm! : null;
  const subjectCapexToEbitda = finite(subjectQuality?.capexToEbitdaTtm) ? subjectQuality!.capexToEbitdaTtm! : null;
  const hasQualitySpread = peerMedianGrowth != null || peerMedianMargin != null || subjectGrowth != null || subjectMargin != null || subjectCapexToEbitda != null || peerMedianCapexToEbitda != null;
  return {
    peers: answered, asOf, evToEbitda: quartiles(ev), peRatio: quartiles(pe), notes, weights,
    ...(basis ? { basis } : {}),
    peerQuality,
    ...(hasQualitySpread ? {
      qualitySpread: {
        subjectGrowth,
        peerMedianGrowth,
        subjectMargin,
        peerMedianMargin,
        ...(subjectCapexToEbitda != null ? { subjectCapexToEbitda } : {}),
        ...(peerMedianCapexToEbitda != null ? { peerMedianCapexToEbitda } : {}),
      },
    } : {}),
  };
}

/**
 * A uniform annual allocation of known RPO windows for comparison with a forecast. Timing within each window is a
 * model assumption, not disclosed annual revenue or a guaranteed floor. An unknown tail is left unallocated.
 */
export function rpoRevenueFloor(input: { asOf: string; total: number; buckets: Array<{ startMonths: number; months: number | null; share: number }>; years: number; revenue0: number }): RevenueAnchor {
  const { total, years, revenue0 } = input;
  requireFinite(total, "rpo total"); requireFinite(revenue0, "revenue0");
  const floor = new Array<number>(years).fill(0);
  const notes: string[] = ["Annual amounts assume uniform recognition within each known window; they are not disclosed annual revenue or guaranteed minimum revenue."];
  const buckets = [...input.buckets].sort((a, b) => a.startMonths - b.startMonths);
  const shareSum = buckets.reduce((sum, b) => sum + b.share, 0);
  if (shareSum > 1.001) throw new ValuationCalcError("invalid_input", "RPO bucket shares exceed 100%");
  if (shareSum < 0.999) notes.push(`${((1 - shareSum) * 100).toFixed(0)}% of the RPO has no structured timing window in this input and is left out of this allocation`);
  buckets.forEach((b, i) => {
    const next = buckets[i + 1];
    let months = b.months;
    if (months == null && next) { months = next.startMonths - b.startMonths; notes.push(`window from month ${b.startMonths} ends at the next disclosed start, month ${next.startMonths}`); }
    if (months == null) { notes.push(`${(b.share * 100).toFixed(0)}% from month ${b.startMonths} has no known end and is not allocated by year`); return; }
    if (!(months > 0)) return;
    const amount = total * b.share, perMonth = amount / months;
    for (let m = b.startMonths; m < b.startMonths + months; m++) { const year = Math.floor(m / 12); if (year < years) floor[year]! += perMonth; }
    if (b.startMonths + months > years * 12) notes.push(`part of the bucket from month ${b.startMonths} falls beyond the ${years}-year horizon`);
  });
  return { source: "rpo", asOf: input.asOf, total, floor, floorToRevenue0: floor.map(f => revenue0 > 0 ? f / revenue0 : 0), notes };
}

/** The forecast against the uniform timing reference, without treating that assumption as a contractual minimum. */
function floorBreaches(drivers: FcffDrivers, anchor: RevenueAnchor): Array<{ year: number; revenue: number; floor: number }> {
  const out: Array<{ year: number; revenue: number; floor: number }> = [];
  const years = horizonOf(drivers.path);
  const revenues = consolidateFcffPath(drivers, years).revenues;
  revenues.forEach((revenue, i) => { const f = anchor.floor[i]; if (f != null && revenue < f) out.push({ year: i + 1, revenue, floor: f }); });
  return out;
}

/** The cited inputs against the registered facts; the bridge may carry more claims than the facts name, never fewer. */
export function verifyCitedInputs(request: CalcRequest, facts: Array<{ id: string; value: number; unit: string }>): InputVerification {
  const fact = (id: string) => facts.find(f => f.id === id)?.value ?? null;
  const checks: InputCheck[] = [];
  const check = (field: string, cited: number, expected: number | null, factIds: string[], tolerance: number, mode: "both" | "at_least" | "at_most", severity: "fail" | "flag" = "fail") => {
    if (expected == null) { checks.push({ field, cited, expected: null, factIds, tolerance, status: "pass", detail: `${field}: no fact to check against` }); return; }
    const scale = Math.max(Math.abs(expected), 1);
    const deviation = (cited - expected) / scale;
    const ok = mode === "both" ? Math.abs(deviation) <= tolerance : mode === "at_least" ? deviation >= -tolerance : deviation <= tolerance;
    checks.push({ field, cited, expected, factIds, tolerance, status: ok ? "pass" : severity, detail: ok ? `${field} matches the facts` : `${field} ${cited} vs facts ${expected} (${mode === "both" ? "±" : mode === "at_least" ? "at least" : "at most"} ${(tolerance * 100).toFixed(1)}%)` });
  };
  const base = request.scenarios.base.drivers;
  if (base.modelType === "fcff") {
    check("revenue0", base.revenue0, fact("revenue_ttm"), ["revenue_ttm"], 0.005, "both");
    if (base.segments?.length) {
      const segmentSum = base.segments.reduce((sum, s) => sum + s.revenue0, 0);
      check("segments.revenue0", segmentSum, base.revenue0, ["revenue_ttm"], 0.01, "both");
    }
  }
  const shareFacts = facts.filter(f => f.unit === "shares");
  if (shareFacts.length) {
    const nearest = shareFacts.reduce((best, f) => Math.abs(f.value - request.shares.base) < Math.abs(best.value - request.shares.base) ? f : best);
    check("shares.base", request.shares.base, nearest.value, [nearest.id], 0.001, "both");
  }
  const debt = fact("debt"), leases = fact("leases"), preferred = fact("preferred_stock"), minority = fact("minority_interest");
  const seniorClaims = (preferred ?? 0) + (minority ?? 0) + (fact("other_senior_claims") ?? 0);
  if (request.bridge.leaseTreatment === "operating_expense") {
    const finance = financeLeaseAmount(facts);
    if (finance == null || fact("finance_lease_debt_overlap") === 1) checks.push({ field: "lease_classification", cited: request.bridge.debtAndClaims, expected: null, factIds: ["finance_leases"], tolerance: 0, status: "flag", detail: "Finance lease liabilities or their overlap with debt could not be reconciled; operating leases cannot be substituted and a normal fair-value range is unavailable." });
    else if (debt != null) check("bridge.debtAndClaims (operating-expense lease basis)", request.bridge.debtAndClaims, debt + finance + seniorClaims, ["debt", fact("finance_leases") != null ? "finance_leases" : "leases", ...(preferred != null ? ["preferred_stock"] : []), ...(minority != null ? ["minority_interest"] : []), ...(fact("other_senior_claims") != null ? ["other_senior_claims"] : [])], 0.02, "both");
  } else {
    if (debt != null) check("bridge.debtAndClaims (debt + leases)", request.bridge.debtAndClaims, debt + (leases ?? 0), ["debt", ...(leases != null ? ["leases"] : [])], 0.02, "at_least");
    if (debt != null && seniorClaims > 0) check("bridge.debtAndClaims (incl. preferred and minority)", request.bridge.debtAndClaims, debt + (leases ?? 0) + seniorClaims, ["debt", ...(leases != null ? ["leases"] : []), ...(preferred ? ["preferred_stock"] : []), ...(minority ? ["minority_interest"] : [])], 0.02, "at_least", "flag");
  }
  const cash = fact("cash"), investments = fact("investments");
  if (cash != null) check("bridge.nonOperatingAssets (cash + investments)", request.bridge.nonOperatingAssets, cash + (investments ?? 0), ["cash", ...(investments != null ? ["investments"] : [])], 0.02, "at_most");
  return { checks, ok: !checks.some(c => c.status === "fail") };
}

/** The gates: fails reject the calculation inside the tool, flags annotate the report. */
export function sanityGates(input: { result: ValuationModelResult; riskFree: number | null; anchor: RevenueAnchor | null; consensus: ConsensusTarget | null; consensusNote?: ConsensusNote | null; triangulation: Triangulation | null; methods?: MethodValuation[] | null; verification: InputVerification | null; impliedMultiple: number | null; multipleHistory: FactorDistribution | null; peers: PeerMultiples | null; management?: SanityGate | null; macroPack?: MacroValuationPack | null; forwardYears?: number | null }): SanityGate[] {
  const { result } = input;
  const gates: SanityGate[] = [];
  const gate = (key: string, status: SanityGate["status"], detail: string, value: number | null = null, limit: number | null = null) => gates.push({ key, status, detail, value, limit });
  const terminalShare = result.scenarios.base.result.terminalShare;
  if (terminalShare != null) gate("terminal_share", terminalShare > TERMINAL_SHARE_LIMIT ? "flag" : "pass", `terminal value is ${(terminalShare * 100).toFixed(0)}% of the base operating value${terminalShare > 1 ? ": explicit-period present value is negative; the model depends on later cash-flow delivery" : ""}`, terminalShare, TERMINAL_SHARE_LIMIT);
  const negative = SCENARIO_KEYS.filter(k => result.scenarios[k].result.perShare < 0 || (result.scenarios[k].valuation?.perShare ?? 0) < 0);
  gate("non_negative_scenarios", negative.length ? "flag" : "pass", negative.length ? `${negative.join(", ")} raw residual equity value is negative: preserve the modeled shortfall and review funding and claim coverage; this is not a negative tradable share price` : "every scenario is non-negative", negative.length ? Math.min(result.scenarios[negative[0]!].result.perShare, result.scenarios[negative[0]!].valuation?.perShare ?? 0) : null, 0);
  const g = "terminalGrowth" in result.scenarios.base.drivers ? result.scenarios.base.drivers.terminalGrowth : null;
  if (g != null) {
    const dynamicCeiling = Math.max(TERMINAL_GROWTH_FLAG, input.macroPack?.growthAnchors.terminalGrowthCeiling ?? TERMINAL_GROWTH_FLAG);
    const aboveRf = input.riskFree != null && g > input.riskFree + 1e-9;
    gate("terminal_growth", aboveRf ? "fail" : g > dynamicCeiling + 1e-9 ? "flag" : "pass", aboveRf ? `terminal growth ${(g * 100).toFixed(1)}% exceeds the risk-free rate ${(input.riskFree! * 100).toFixed(1)}%` : g > dynamicCeiling ? `terminal growth ${(g * 100).toFixed(1)}% exceeds the macro nominal growth ceiling ${(dynamicCeiling * 100).toFixed(1)}%; the narrative must say why` : `terminal growth ${(g * 100).toFixed(1)}%`, g, aboveRf ? input.riskFree : dynamicCeiling);
  }
  if (input.verification?.checks.some(c => c.field === "lease_classification")) gate("lease_classification", "flag", input.verification.checks.find(c => c.field === "lease_classification")!.detail);
  if (input.verification) gate("cited_inputs", input.verification.ok ? (input.verification.checks.some(c => c.status === "flag") ? "flag" : "pass") : "fail", input.verification.checks.filter(c => c.status !== "pass").map(c => c.detail).join("; ") || "cited inputs match the registered facts");
  if (input.anchor) {
    const base = result.scenarios.base.drivers;
    const breaches = base.modelType === "fcff" ? floorBreaches(base, input.anchor) : [];
    gate("rpo_floor", breaches.length ? "flag" : "pass", breaches.length ? `base revenue is below the uniform RPO timing reference in year ${breaches.map(b => `${b.year} (${b.revenue.toExponential(3)} < ${b.floor.toExponential(3)})`).join(", ")}; annual recognition is assumed, not disclosed or guaranteed` : `base revenue is above the uniform RPO timing reference (${input.anchor.floor.map(f => f.toExponential(2)).join(", ")}); this is not a guaranteed revenue floor`, breaches.length ? breaches[0]!.revenue : null, breaches.length ? breaches[0]!.floor : null);
  }
  if (input.multipleHistory && input.impliedMultiple != null) {
    const h = input.multipleHistory;
    const outside = input.impliedMultiple < h.min || input.impliedMultiple > h.max;
    gate("implied_multiple_vs_history", outside ? "flag" : "pass", `base value implies ${input.impliedMultiple.toFixed(1)}x trailing EBITDA; the company traded at ${h.min.toFixed(1)}–${h.max.toFixed(1)}x (median ${h.median.toFixed(1)}x) over ${h.periods.length} weeks`, input.impliedMultiple, outside ? (input.impliedMultiple < h.min ? h.min : h.max) : null);
  }
  const methodCount = appliedMethodCount(input.triangulation);
  if (methodCount < 2) gate("method_dispersion", "flag", `${methodCount === 1 ? "single method" : "no applied methods"}: fewer than two valuation methods have usable values and positive weights`);
  else if (input.triangulation?.dispersion != null) gate("method_dispersion", input.triangulation.dispersion > DISPERSION_LIMIT ? "flag" : "pass", `method bases span ${input.triangulation.dispersion.toFixed(2)}x`, input.triangulation.dispersion, DISPERSION_LIMIT);
  // The judged weights against what the paths could apply: weight on a method without a value is spread over the others (said, never
  // failed); a usable method at weight 0 is a soft flag the rationale has to carry.
  if (input.methods?.length) {
    const unavailable = input.methods.filter(m => m.weight > 0 && m.base == null);
    if (unavailable.length) gate("method_unavailable", "flag", `${unavailable.map(m => `${m.label} weighted ${(m.weight * 100).toFixed(0)}% but not applicable (${m.notes[0] ?? m.basis})`).join("; ")}; the weight is spread over the applied methods`, unavailable.reduce((sum, m) => sum + m.weight, 0), 0);
    const zero = input.methods.filter(m => m.weight === 0 && m.base != null);
    if (zero.length) gate("method_zero_weight", "flag", `${zero.map(m => `${m.label} is usable (${m.low!.toFixed(2)} / ${m.base!.toFixed(2)} / ${m.high!.toFixed(2)}) but weighted 0`).join("; ")}; the weight rationale must say why`, 0, null);
    const dcfMethod = input.methods.find(m => m.method === "dcf");
    const evMethod = input.methods.find(m => m.method === "ev_ebitda_forward");
    const baseDrivers = result.scenarios.base.drivers;
    if (baseDrivers.modelType === "fcff" && dcfMethod?.base != null && dcfMethod.base > 0 && evMethod?.base != null && evMethod.base > 0 && evMethod.weight > 0.25) {
      const years = horizonOf(baseDrivers.path);
      const h = Math.min(Math.max(Math.round(input.forwardYears ?? 3), 1), years);
      const evVsDcfRatio = evMethod.base / dcfMethod.base;
      let postCapexToEbitda: number | null = input.peers?.qualitySpread?.subjectCapexToEbitda ?? null;
      const plan = capitalPlanOf(baseDrivers.path, years);
      if (plan) {
        const ebits = consolidateFcffPath(baseDrivers, years).ebits;
        const startIdx = h < years ? h : 0;
        let sumCapex = 0, sumEbitda = 0;
        for (let i = startIdx; i < years; i++) {
          sumCapex += plan.capex[i]!;
          sumEbitda += ebits[i]! + plan.depreciation[i]!;
        }
        if (sumEbitda > 0) postCapexToEbitda = sumCapex / sumEbitda;
      }
      const peerMedianCapex = input.peers?.qualitySpread?.peerMedianCapexToEbitda ?? null;
      if (evVsDcfRatio > 1.25 && postCapexToEbitda != null && (postCapexToEbitda >= 0.45 || (peerMedianCapex != null && postCapexToEbitda - peerMedianCapex >= 0.15))) {
        gate("build_phase_multiple_distortion", "flag", `EV/EBITDA on year ${h} (${evMethod.base.toFixed(2)}) exceeds DCF (${dcfMethod.base.toFixed(2)}) by +${((evVsDcfRatio - 1) * 100).toFixed(1)}% at ${(evMethod.weight * 100).toFixed(0)}% weight while post-year-${h} CapEx averages ${(postCapexToEbitda * 100).toFixed(0)}% of EBITDA${peerMedianCapex != null ? ` vs peer median ${(peerMedianCapex * 100).toFixed(0)}%` : ""}; unadjusted EV/EBITDA ignores ongoing capital intensity beyond year ${h}.`, evVsDcfRatio, 1.25);
      }
    }
  }
  if (input.management) gates.push(input.management);
  if (input.consensus && input.consensus.mean > 0) {
    const divergence = result.range.base / input.consensus.mean - 1;
    gate("consensus_divergence", Math.abs(divergence) > CONSENSUS_DIVERGENCE_LIMIT ? "flag" : "pass", `base ${result.range.base.toFixed(2)} is ${(divergence * 100).toFixed(0)}% from the consensus mean ${input.consensus.mean.toFixed(2)}${input.consensus.low != null && input.consensus.high != null ? ` (range ${input.consensus.low}–${input.consensus.high})` : ""}${Math.abs(divergence) > CONSENSUS_DIVERGENCE_LIMIT ? "; the expectations-gap section must quantify why" : ""}`, divergence, CONSENSUS_DIVERGENCE_LIMIT);
  } else {
    const convergedCount = result.impliedFrontier?.filter(p => p.converged).length ?? 0;
    const hasReverseDcf = Boolean(result.implied?.converged || convergedCount > 0);
    if (hasReverseDcf) {
      const anchorNote = convergedCount > 0 ? `${convergedCount}-point 2D frontier` : "Reverse DCF path";
      gate("consensus_unavailable", "pass", `no external sell-side target cited; market expectations quantified internally via Reverse DCF (${anchorNote})${input.consensusNote?.reason ? ` (${input.consensusNote.reason})` : ""}`);
    } else {
      gate("consensus_unavailable", "flag", `consensus unavailable${input.consensusNote?.reason ? `: ${input.consensusNote.reason}` : ": no sell-side target was cited"}`);
    }
  }
  const curveAnalysis = input.macroPack?.discountAnchors.yieldCurveAnalysis ?? null;
  const slope10y2y = input.macroPack?.discountAnchors.curveSlope10y2yBps ?? null;
  const slope10y3m = input.macroPack?.discountAnchors.curveSlope10y3mBps ?? null;
  const isCurveInverted = curveAnalysis?.isInverted
    ?? ((slope10y2y != null && slope10y2y < 0) || (slope10y3m != null && slope10y3m < 0));
  if (isCurveInverted) {
    const deepest = [slope10y2y, slope10y3m].filter((v): v is number => v != null && Number.isFinite(v));
    const minSlope = deepest.length ? Math.min(...deepest) : null;
    gate(
      "macro_yield_curve_inversion",
      "flag",
      `US Treasury yield curve is inverted (${slope10y2y != null ? `10Y-2Y ${Math.round(slope10y2y)}bps` : "10Y-2Y n/a"}, ${slope10y3m != null ? `10Y-3M ${Math.round(slope10y3m)}bps` : "10Y-3M n/a"}${curveAnalysis?.inversionDurationDays ? `, ${curveAnalysis.inversionDurationDays} trading days` : ""}): stress-test cyclical margins, refinancing risk, and late-cycle ERP uplift.`,
      minSlope,
      0,
    );
  } else if (curveAnalysis?.status === "bull_steepening_uninvert") {
    gate(
      "macro_yield_curve_inversion",
      "flag",
      `US Treasury curve recently un-inverted via bull steepening (${slope10y2y != null ? `10Y-2Y ${Math.round(slope10y2y)}bps` : "10Y-2Y n/a"}): historically precedes peak earnings revision risk; verify bear-case resilience.`,
      slope10y2y,
      0,
    );
  }

  return gates;
}

/** EV/EBITDA week by week from closes, a share count and the trailing EBITDA and net debt of the newest quarter on or before each date. */
export function multipleHistoryOf(closes: Array<{ date: string; close: number }>, shares: number, quarters: Array<{ periodEnd: string; ebitdaTtm: number; netDebt: number }>): FactorDistribution | null {
  if (!(shares > 0) || !quarters.length) return null;
  const sorted = [...quarters].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const points = closes.flatMap(c => {
    const q = [...sorted].reverse().find(q => q.periodEnd <= c.date);
    return q && q.ebitdaTtm > 0 ? [{ periodEnd: c.date, value: (c.close * shares + q.netDebt) / q.ebitdaTtm }] : [];
  });
  return distributionOf("evToEbitda", points);
}

/** A bull case that grows faster than the base must reinvest at least as much; a scenario is one coherent story. */
function checkScenarioConsistency(scenarios: Record<ScenarioKey, ScenarioAssumptions>) {
  const avg = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const base = scenarios.base.drivers, bull = scenarios.bull.drivers;
  if (base.modelType !== "fcff" || bull.modelType !== "fcff") return;
  if (base.path.capitalPlan || bull.path.capitalPlan) return;
  const baseGrowth = avg(effectiveGrowthRates(base, horizonOf(base.path)));
  const bullGrowth = avg(effectiveGrowthRates(bull, horizonOf(bull.path)));
  const baseReinvest = baseGrowth / avg(base.path.salesToCapital), bullReinvest = bullGrowth / avg(bull.path.salesToCapital);
  if (bullGrowth > baseGrowth + 1e-9 && bullReinvest + 1e-9 < baseReinvest) {
    throw new ValuationCalcError("scenario_order", "reinvestment_inconsistent: the bull case grows faster than the base but reinvests less of its revenue growth");
  }
}

export function valuationRange(values: Record<ScenarioKey, number>, expected: number | null, price: number | null): ValuationRange {
  const ratio = (numerator: number | null, denominator: number | null) => numerator != null && denominator != null && denominator > 0 && numerator >= 0 ? numerator / denominator - 1 : null;
  return {
    low: values.bear, high: values.bull, base: values.base, expected, price,
    marginOfSafety: price != null && price > 0 && values.base > 0 ? 1 - price / values.base : null,
    downsideCoverage: ratio(values.bear, price), expectedUpside: ratio(expected, price), baseUpside: ratio(values.base, price),
  };
}

type Perturbation = { factor: string; step: string; apply: (d: ModelDrivers) => ModelDrivers; rate?: number };
const addAll = (list: number[], delta: number) => list.map(v => v + delta);
const scaleAll = (list: number[], factor: number) => list.map(v => v * factor);

function shiftRevenueGrowth(d: FcffDrivers, delta: number): FcffDrivers {
  return {
    ...d,
    path: { ...d.path, revenueGrowth: addAll(d.path.revenueGrowth, delta) },
    ...(d.segments?.length ? { segments: d.segments.map(s => ({ ...s, revenueGrowth: addAll(s.revenueGrowth, delta) })) } : {}),
  };
}

function shiftOperatingMargin(d: FcffDrivers, delta: number): FcffDrivers {
  return {
    ...d,
    path: { ...d.path, operatingMargin: addAll(d.path.operatingMargin, delta) },
    ...(d.segments?.length ? { segments: d.segments.map(s => ({ ...s, operatingMargin: addAll(s.operatingMargin, delta) })) } : {}),
    ...(d.terminalOperatingMargin != null ? { terminalOperatingMargin: d.terminalOperatingMargin + delta } : {}),
  };
}

/** One-at-a-time moves on the base case, ordered by how much each moves the per-share value. */
export function sensitivitiesOf(request: CalcRequest, r: number, shares: number): Sensitivity[] {
  const base = request.scenarios.base.drivers;
  const options = { midYear: request.midYear === true };
  const baseValue = scenarioValue(base, r, shares, request.bridge, options).perShare;
  const moves: Perturbation[] = [{ factor: "discountRate", step: "+0.5pp", apply: d => d, rate: r + 0.005 }];
  switch (base.modelType) {
    case "fcff":
      moves.push(
        { factor: "revenueGrowth", step: "+1pp", apply: d => d.modelType === "fcff" ? shiftRevenueGrowth(d, 0.01) : d },
        { factor: "operatingMargin", step: "+1pp", apply: d => d.modelType === "fcff" ? shiftOperatingMargin(d, 0.01) : d },
        { factor: "terminalGrowth", step: "+0.5pp", apply: d => d.modelType === "fcff" ? { ...d, terminalGrowth: d.terminalGrowth + 0.005 } : d },
        { factor: "terminalRoic", step: "+1pp", apply: d => d.modelType === "fcff" ? { ...d, terminalRoic: d.terminalRoic + 0.01 } : d },
      );
      if (base.path.capitalPlan) moves.push({ factor: "capex", step: "+10%", apply: d => d.modelType === "fcff" && d.path.capitalPlan ? { ...d, path: { ...d.path, capitalPlan: { ...d.path.capitalPlan, capex: scaleAll(d.path.capitalPlan.capex, 1.1) } } } : d });
      else moves.push({ factor: "salesToCapital", step: "+10%", apply: d => d.modelType === "fcff" && !d.path.capitalPlan ? { ...d, path: { ...d.path, salesToCapital: scaleAll(d.path.salesToCapital, 1.1) } } : d });
      break;
    case "fcfe": case "affo_dcf":
      moves.push(
        { factor: "growth", step: "+1pp", apply: d => d.modelType === base.modelType && "growth" in d ? { ...d, growth: addAll(d.growth, 0.01) } as ModelDrivers : d },
        { factor: "terminalGrowth", step: "+0.5pp", apply: d => "terminalGrowth" in d ? { ...d, terminalGrowth: d.terminalGrowth + 0.005 } as ModelDrivers : d },
      );
      break;
    case "revenue_fcfe":
      moves.push(
        { factor: "growth", step: "+1pp", apply: d => d.modelType === "revenue_fcfe" ? { ...d, growth: addAll(d.growth, 0.01) } : d },
        { factor: "afterSbcEquityCashMargin", step: "+1pp", apply: d => d.modelType === "revenue_fcfe" ? { ...d, afterSbcEquityCashMargin: addAll(d.afterSbcEquityCashMargin, 0.01) } : d },
        { factor: "terminalGrowth", step: "+0.5pp", apply: d => d.modelType === "revenue_fcfe" ? { ...d, terminalGrowth: d.terminalGrowth + 0.005 } : d },
      );
      break;
    case "residual_income":
      moves.push(
        { factor: "roe", step: "+1pp", apply: d => d.modelType === "residual_income" ? { ...d, roe: addAll(d.roe, 0.01) } : d },
        { factor: "terminalRoe", step: "+1pp", apply: d => d.modelType === "residual_income" ? { ...d, terminalRoe: d.terminalRoe + 0.01 } : d },
        { factor: "terminalGrowth", step: "+0.5pp", apply: d => d.modelType === "residual_income" ? { ...d, terminalGrowth: d.terminalGrowth + 0.005 } : d },
      );
      break;
    case "earnings_multiple": case "reported_earnings_multiple": case "proforma_earnings_multiple": case "affo_multiple":
      moves.push({ factor: "multiple", step: "+10%", apply: d => "multiple" in d ? { ...d, multiple: d.multiple * 1.1 } as ModelDrivers : d });
      break;
    case "asset_nav":
      moves.push({ factor: "assetPrices", step: "+10%", apply: d => d.modelType === "asset_nav" ? { ...d, assets: d.assets.map(a => ({ ...a, price: a.price * 1.1 })) } : d });
      break;
  }
  const out: Sensitivity[] = [];
  for (const move of moves) {
    try {
      const value = scenarioValue(move.apply(base), move.rate ?? r, shares, request.bridge, options).perShare;
      out.push({ factor: move.factor, step: move.step, perShare: value, changePercent: baseValue !== 0 ? (value / baseValue - 1) * 100 : 0 });
    } catch (error) {
      if (!(error instanceof ValuationCalcError) || /finite number/.test(error.message)) throw error;
      // A sensitivity outside a model constraint (such as r <= g) is not defined.
    }
  }
  return out.sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
}

/**
 * Reverse DCF: the constant revenue growth over the forecast that, with the base case's other drivers, makes the
 * base per-share value equal the price. Solved by bisection on a monotone interval; `converged` false when the price
 * sits outside what any growth in [−50%, +100%] produces.
 */
export function impliedGrowth(request: Pick<CalcRequest, "scenarios" | "bridge" | "midYear">, r: number, shares: number, price: number): ImpliedPath | null {
  const base = request.scenarios.base.drivers;
  if (base.modelType !== "fcff" || !(price > 0)) return null;
  const years = horizonOf(base.path);
  const withConstGrowth = (g: number): FcffDrivers => ({
    ...base,
    path: { ...base.path, revenueGrowth: new Array<number>(years).fill(g) },
    ...(base.segments?.length ? { segments: base.segments.map(s => ({ ...s, revenueGrowth: new Array<number>(years).fill(g) })) } : {}),
  });
  const valueAt = (g: number) => scenarioValue(withConstGrowth(g), r, shares, request.bridge, { midYear: request.midYear === true }).perShare;
  const baseRates = effectiveGrowthRates(base, years);
  const baseAverage = baseRates.reduce((a, b) => a + b, 0) / years;
  let low = -0.5, high = 1.0;
  let fLow: number, fHigh: number;
  try { fLow = valueAt(low) - price; fHigh = valueAt(high) - price; } catch (error) {
    if (!(error instanceof ValuationCalcError) || /finite number/.test(error.message)) throw error;
    return null;
  }
  if (fLow > 0 || fHigh < 0 || !(fLow <= fHigh)) return { factor: "revenueGrowth", implied: fLow > 0 ? low : high, baseAverage, gap: (fLow > 0 ? low : high) - baseAverage, converged: false };
  for (let i = 0; i < 80 && high - low > 1e-7; i++) {
    const mid = (low + high) / 2;
    const f = valueAt(mid) - price;
    if (f > 0) high = mid; else low = mid;
  }
  const implied = (low + high) / 2;
  return { factor: "revenueGrowth", implied, baseAverage, gap: implied - baseAverage, converged: true };
}

const FRONTIER_MARGIN_SHIFTS = [-0.04, -0.02, 0, 0.02, 0.04] as const;

/** 2D Reverse DCF Frontier: market-implied constant revenue growth across five parallel operating-margin shifts. */
export function impliedFrontierOf(request: Pick<CalcRequest, "scenarios" | "bridge" | "midYear">, r: number, shares: number, price: number): ImpliedFrontierPoint[] {
  const base = request.scenarios.base.drivers;
  if (base.modelType !== "fcff" || !(price > 0)) return [];
  const years = horizonOf(base.path);
  const baseMargins = base.segments?.length ? consolidateFcffPath(base, years).margins : base.path.operatingMargin;
  const baseAvgMargin = baseMargins.reduce((a, b) => a + b, 0) / years;
  const points: ImpliedFrontierPoint[] = [];
  for (const delta of FRONTIER_MARGIN_SHIFTS) {
    const shifted = shiftOperatingMargin(base, delta);
    const solved = impliedGrowth({ ...request, scenarios: { ...request.scenarios, base: { ...request.scenarios.base, drivers: shifted } } }, r, shares, price);
    if (!solved) continue;
    points.push({
      operatingMargin: baseAvgMargin + delta,
      marginDeltaPp: Math.round(delta * 100),
      impliedRevenueGrowth: solved.implied,
      gapToBase: solved.gap,
      converged: solved.converged,
    });
  }
  return points;
}

const GRID_WACC_SHIFTS = [-0.01, -0.005, 0, 0.005, 0.01] as const;
const GRID_MARGIN_SHIFTS = [-0.02, -0.01, 0, 0.01, 0.02] as const;
const GRID_WACC_LABELS = ["-1.0pp", "-0.5pp", "0pp", "+0.5pp", "+1.0pp"];
const GRID_MARGIN_LABELS = ["-2.0pp", "-1.0pp", "0pp", "+1.0pp", "+2.0pp"];

/** 5×5 sensitivity matrix on the FCFF base case: WACC rows × operating-margin columns (null when a constraint fails). */
export function sensitivityGridOf(request: Pick<CalcRequest, "scenarios" | "bridge" | "midYear">, r: number, shares: number): SensitivityGrid | null {
  const base = request.scenarios.base.drivers;
  if (base.modelType !== "fcff") return null;
  const options = { midYear: request.midYear === true };
  const values: Array<Array<number | null>> = [];
  for (const dR of GRID_WACC_SHIFTS) {
    const row: Array<number | null> = [];
    for (const dM of GRID_MARGIN_SHIFTS) {
      try {
        row.push(scenarioValue(shiftOperatingMargin(base, dM), r + dR, shares, request.bridge, options).perShare);
      } catch (error) {
        if (!(error instanceof ValuationCalcError) || /finite number/.test(error.message)) throw error;
        row.push(null);
      }
    }
    values.push(row);
  }
  return { rowFactor: "discountRate", colFactor: "operatingMargin", rowLabels: [...GRID_WACC_LABELS], colLabels: [...GRID_MARGIN_LABELS], values };
}

/** Quartiles of a factor's history, with the percentile rank of a value: the share of observations at or below it. */
export function distributionOf(factor: string, periods: Array<{ periodEnd: string; value: number }>): FactorDistribution | null {
  const values = periods.map(p => p.value).filter(finite).sort((a, b) => a - b);
  if (values.length < 3) return null;
  const q = (p: number) => { const i = (values.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return values[lo]! + (values[hi]! - values[lo]!) * (i - lo); };
  return { factor, periods: periods.filter(p => finite(p.value)), min: values[0]!, p25: q(0.25), median: q(0.5), p75: q(0.75), max: values[values.length - 1]! };
}
export function percentileRank(distribution: FactorDistribution, value: number): number {
  const values = distribution.periods.map(p => p.value);
  return values.filter(v => v <= value).length / values.length;
}
export const outsideHistory = (distribution: FactorDistribution, value: number) => value < distribution.min || value > distribution.max;

/** Cost of equity and WACC from sourced components; returns null for a component set too incomplete to use. */
export function discountRateBaseline(c: { riskFree: number; beta: number; equityRiskPremium: number; costOfDebt: number | null; taxRate: number | null; equityWeight: number | null }, basis: "wacc" | "cost_of_equity"): { value: number; costOfEquity: number } | null {
  if (![c.riskFree, c.beta, c.equityRiskPremium].every(finite)) return null;
  const costOfEquity = c.riskFree + c.beta * c.equityRiskPremium;
  if (basis === "cost_of_equity") return { value: costOfEquity, costOfEquity };
  if (!finite(c.costOfDebt) || !finite(c.taxRate) || !finite(c.equityWeight)) return null;
  const kd = Math.max(c.costOfDebt, c.riskFree);
  return { value: c.equityWeight * costOfEquity + (1 - c.equityWeight) * kd * (1 - c.taxRate), costOfEquity };
}

// ---- Scores, confidence and verdict ----

const VALID_SCORE = (score: number) => score >= 0 && score <= 10 && Math.abs(score * 2 - Math.round(score * 2)) < 1e-9;

/** The fixed-weight composite, one decimal; null as soon as any dimension is unscored. Weights are never redistributed. */
export function weightedScore(dimensions: ReadonlyArray<Pick<ValuationDimension, "key" | "score">>): number | null {
  const byKey = new Map(dimensions.map(d => [d.key, d.score]));
  let total = 0;
  for (const key of VALUATION_DIMENSIONS) {
    const score = byKey.get(key);
    if (score == null || !VALID_SCORE(score)) return null;
    total += DIMENSION_WEIGHTS[key] * score;
  }
  return Math.round(total * 10) / 10;
}

const CONFIDENCE_RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
/** The lowest dimension confidence; low whenever a dimension is unscored. */
export function overallConfidence(dimensions: ReadonlyArray<Pick<ValuationDimension, "score" | "confidence">>): Confidence {
  if (dimensions.length < VALUATION_DIMENSIONS.length || dimensions.some(d => d.score == null)) return "low";
  const lowest = Math.min(...dimensions.map(d => CONFIDENCE_RANK[d.confidence]));
  return (Object.keys(CONFIDENCE_RANK) as Confidence[]).find(c => CONFIDENCE_RANK[c] === lowest) ?? "low";
}

export type VerdictInput = {
  dimensions: ReadonlyArray<Pick<ValuationDimension, "key" | "score" | "confidence">>;
  marginOfSafety: number | null;
  /** Whether a comparable model and quote exist at all. */
  hasModel: boolean;
  /** Research found a decisive, unanswered counter-argument to the long-term thesis. */
  decisiveCounterEvidence: boolean;
  /** Evidence the core long-term logic has failed. */
  coreLogicFailed: boolean;
};
/** The report's conclusion, in the order the spec fixes: not_supported, then supported, otherwise pending. */
export function verdictOf(input: VerdictInput): ValuationVerdict {
  if (input.coreLogicFailed) return "not_supported";
  if (input.hasModel && input.marginOfSafety != null && input.marginOfSafety <= 0) return "not_supported";
  const score = weightedScore(input.dimensions);
  const catalysts = input.dimensions.find(d => d.key === "mispricingCatalysts")?.score ?? null;
  if (score != null && CONFIDENCE_RANK[overallConfidence(input.dimensions)] >= CONFIDENCE_RANK.medium && input.hasModel && input.marginOfSafety != null && input.marginOfSafety > 0
    && catalysts != null && catalysts >= 8 && !input.decisiveCounterEvidence) return "supported";
  return "pending";
}

/** The ceilings the spec puts on a dimension given what the numbers say; a score above its ceiling is rejected. */
export function dimensionCeilings(input: { marginOfSafety: number | null; downsideCoverage: number | null; bearProbability: number | null; terminalShare: number | null; hasIndependentConsensus: boolean; impliedGap: number | null; impliedGapThreshold: number | null; goingConcernUnresolved: boolean }): Partial<Record<ValuationDimension["key"], number>> {
  const ceilings: Partial<Record<ValuationDimension["key"], number>> = {};
  if (input.marginOfSafety == null || input.marginOfSafety <= 0) ceilings.valuationSafety = 5.5;
  else {
    if (input.downsideCoverage != null && input.downsideCoverage < -0.4 && (input.bearProbability ?? 0) >= 0.25) ceilings.valuationSafety = 7.5;
    if (input.terminalShare != null && input.terminalShare > TERMINAL_SHARE_LIMIT) ceilings.valuationSafety = Math.min(ceilings.valuationSafety ?? 10, 7.5);
  }
  const quantifiedGap = input.impliedGap != null && input.impliedGapThreshold != null && Math.abs(input.impliedGap) > input.impliedGapThreshold;
  if (!input.hasIndependentConsensus && !quantifiedGap) ceilings.mispricingCatalysts = input.impliedGap == null ? 7.5 : 6;
  if (input.goingConcernUnresolved) ceilings.financialResilience = 7.5;
  return ceilings;
}
