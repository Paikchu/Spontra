import { VALUATION_METHODS, type DiscountRate, type EquityBridge, type ModelDrivers, type PeerMultiples, type ScenarioAssumptions, type ValuationBridge, type ValuationBridgeStep, type ValuationBridgeStepKey, type ValuationMethodKey, type ValuationModelResult, type ValuationPublication } from "../contract.ts";
import { calculateValuation, ValuationCalcError, type CalcContext, type CalcRequest } from "./calculator.ts";

type FcffDrivers = Extract<ModelDrivers, { modelType: "fcff" }>;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const avg = (list: number[]) => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const pct2 = (v: number) => `${(v * 100).toFixed(2)}%`;
const compactMoney = (v: number) => {
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  return `${sign}${abs.toFixed(2)}`;
};

function alignArray(values: number[], target: number, padWithZero = false): number[] {
  if (values.length === target) return [...values];
  if (values.length > target) return values.slice(0, target);
  const fill = padWithZero ? 0 : (values[values.length - 1] ?? 0);
  return [...values, ...new Array<number>(target - values.length).fill(fill)];
}

/** Extracts consolidated yearly revenue growth and operating margin from either segment-driven or single-line FCFF drivers. */
function consolidatedSeries(drivers: FcffDrivers): { revenue0: number; growth: number[]; margin: number[] } {
  const years = drivers.path.revenueGrowth.length;
  if (!drivers.segments?.length) {
    return { revenue0: drivers.revenue0, growth: [...drivers.path.revenueGrowth], margin: [...drivers.path.operatingMargin] };
  }
  const revenues = new Array<number>(years).fill(0);
  const ebits = drivers.unallocatedEbit ? [...drivers.unallocatedEbit] : new Array<number>(years).fill(0);
  let rev0 = 0;
  for (const seg of drivers.segments) {
    rev0 += seg.revenue0;
    let r = seg.revenue0;
    for (let i = 0; i < years; i++) {
      r *= 1 + (seg.revenueGrowth[i] ?? 0);
      revenues[i] = revenues[i]! + r;
      ebits[i] = ebits[i]! + r * (seg.operatingMargin[i] ?? 0);
    }
  }
  const growth = revenues.map((rev, i) => {
    const prev = i === 0 ? rev0 : revenues[i - 1]!;
    return prev > 0 ? rev / prev - 1 : 0;
  });
  const margin = revenues.map((rev, i) => rev > 0 ? ebits[i]! / rev : 0);
  return { revenue0: rev0, growth, margin };
}

function alignFcffDrivers(drivers: FcffDrivers, targetYears: number): FcffDrivers {
  const cons = consolidatedSeries(drivers);
  const taxRate = alignArray(drivers.path.taxRate, targetYears);
  const normalization = drivers.path.normalization ? alignArray(drivers.path.normalization, targetYears) : undefined;
  const revenueGrowth = alignArray(cons.growth, targetYears);
  const operatingMargin = alignArray(cons.margin, targetYears);
  const path = drivers.path.capitalPlan
    ? {
      revenueGrowth,
      operatingMargin,
      taxRate,
      ...(normalization ? { normalization } : {}),
      capitalPlan: {
        capex: alignArray(drivers.path.capitalPlan.capex, targetYears),
        depreciation: alignArray(drivers.path.capitalPlan.depreciation, targetYears),
        workingCapitalChange: alignArray(drivers.path.capitalPlan.workingCapitalChange, targetYears),
      },
    }
    : {
      revenueGrowth,
      operatingMargin,
      taxRate,
      ...(normalization ? { normalization } : {}),
      salesToCapital: alignArray(drivers.path.salesToCapital, targetYears),
      ...(drivers.path.buildCapex ? {
        buildCapex: (() => {
          const b = alignArray(drivers.path.buildCapex, targetYears, true);
          b[targetYears - 1] = 0;
          return b;
        })(),
      } : {}),
    };
  const out: FcffDrivers = {
    modelType: "fcff",
    revenue0: cons.revenue0,
    path,
    terminalGrowth: drivers.terminalGrowth,
    terminalRoic: drivers.terminalRoic,
    ...(drivers.terminalOperatingMargin != null ? { terminalOperatingMargin: drivers.terminalOperatingMargin } : {}),
    ...(drivers.sotpAdjustments?.length ? { sotpAdjustments: drivers.sotpAdjustments } : {}),
    ...(drivers.sharePath ? { sharePath: { ...drivers.sharePath, annualNetChange: alignArray(drivers.sharePath.annualNetChange, targetYears, true) } } : {}),
    ...(drivers.interestPath ? { interestPath: alignArray(drivers.interestPath, targetYears) } : {}),
  };
  return out;
}

function normalizeWeights(raw: Partial<Record<ValuationMethodKey, number>> | null | undefined): Record<ValuationMethodKey, number> {
  const base: Record<ValuationMethodKey, number> = {
    dcf: finite(raw?.dcf) && raw!.dcf! >= 0 ? raw!.dcf! : 0,
    ev_ebitda_forward: finite(raw?.ev_ebitda_forward) && raw!.ev_ebitda_forward! >= 0 ? raw!.ev_ebitda_forward! : 0,
    pe_forward: finite(raw?.pe_forward) && raw!.pe_forward! >= 0 ? raw!.pe_forward! : 0,
  };
  const sum = VALUATION_METHODS.reduce((s, k) => s + base[k], 0);
  if (!(sum > 0)) return { dcf: 1, ev_ebitda_forward: 0, pe_forward: 0 };
  return { dcf: base.dcf / sum, ev_ebitda_forward: base.ev_ebitda_forward / sum, pe_forward: base.pe_forward / sum };
}

function weightsFromRequest(context: CalcContext | undefined, result: ValuationModelResult): Record<ValuationMethodKey, number> {
  const mw = context?.methodWeights;
  if (mw) {
    const extracted: Partial<Record<ValuationMethodKey, number>> = {};
    for (const k of VALUATION_METHODS) {
      const entry = mw[k];
      extracted[k] = typeof entry === "object" && entry !== null ? entry.weight : entry;
    }
    return normalizeWeights(extracted);
  }
  if (result.methodWeights) {
    return normalizeWeights({
      dcf: result.methodWeights.dcf.weight,
      ev_ebitda_forward: result.methodWeights.ev_ebitda_forward.weight,
      pe_forward: result.methodWeights.pe_forward.weight,
    });
  }
  if (result.scenarios.base.valuation) return normalizeWeights(result.scenarios.base.valuation.weights);
  return { dcf: 1, ev_ebitda_forward: 0, pe_forward: 0 };
}

function weightsFromPublication(pub: ValuationPublication): Record<ValuationMethodKey, number> {
  const m = pub.model;
  if (!m) return { dcf: 1, ev_ebitda_forward: 0, pe_forward: 0 };
  if (m.methodWeights) {
    return normalizeWeights({
      dcf: m.methodWeights.dcf.weight,
      ev_ebitda_forward: m.methodWeights.ev_ebitda_forward.weight,
      pe_forward: m.methodWeights.pe_forward.weight,
    });
  }
  if (m.scenarios.base.valuation) return normalizeWeights(m.scenarios.base.valuation.weights);
  return { dcf: 1, ev_ebitda_forward: 0, pe_forward: 0 };
}

function forwardYearsFromPublication(pub: ValuationPublication, fallback: number): number {
  for (const m of pub.model?.methods ?? []) {
    const match = /\byear\s+(\d+)\b/i.exec(m.label);
    if (match) {
      const n = Number(match[1]);
      if (Number.isInteger(n) && n >= 1 && n <= 10) return n;
    }
  }
  return fallback;
}

type BridgeState = {
  currency: string;
  drivers: FcffDrivers;
  discountRate: DiscountRate;
  shares: { base: number; dilutionReserve: number; basis: string };
  bridge: EquityBridge;
  midYear: boolean;
  horizonMonths: number;
  peers: PeerMultiples | null;
  trailing: { ebitda: number | null; da: number | null; interestExpense: number | null };
  forwardYears: number;
  methodWeights: Record<ValuationMethodKey, number>;
  useContext: boolean;
};

function evaluateBridgeState(state: BridgeState): number | null {
  const scenario: ScenarioAssumptions = {
    narrative: "bridge",
    probability: null,
    triggers: [],
    invalidation: [],
    evidenceIds: [],
    drivers: state.drivers,
  };
  const request: CalcRequest = {
    modelType: "fcff",
    currency: state.currency,
    discountRate: state.discountRate,
    shares: state.shares,
    bridge: state.bridge,
    scenarios: { bear: scenario, base: scenario, bull: scenario },
    price: null,
    midYear: state.midYear,
    horizonMonths: state.horizonMonths,
    context: state.useContext
      ? {
        peers: state.peers,
        trailing: state.trailing,
        forwardYears: state.forwardYears,
        methodWeights: state.methodWeights,
      }
      : undefined,
  };
  try {
    const res = calculateValuation(request);
    return finite(res.range.base) ? res.range.base : null;
  } catch (error) {
    if (error instanceof ValuationCalcError) return null;
    throw error;
  }
}

/**
 * Computes a deterministic sequential attribution waterfall explaining the change from a prior ready
 * FCFF publication's base per-share value to the current calculation's base per-share value.
 * Swaps one factor group at a time (revenue -> margin -> reinvestment -> discountRate -> capitalStructure
 * -> multiplesAndWeights -> residual) so `priorBase + sum(steps) === currentBase` exactly.
 */
export function computeValuationBridge(
  prior: ValuationPublication | null,
  currentRequest: CalcRequest,
  currentResult: ValuationModelResult,
): ValuationBridge | null {
  if (!prior?.model) return null;
  const priorModel = prior.model;
  if (priorModel.modelType !== "fcff" || currentRequest.modelType !== "fcff" || currentResult.modelType !== "fcff") return null;
  if (prior.currency !== currentRequest.currency) return null;
  const priorDrivers = priorModel.scenarios.base.drivers;
  const currDrivers = currentRequest.scenarios.base.drivers;
  if (priorDrivers.modelType !== "fcff" || currDrivers.modelType !== "fcff") return null;

  const priorBase = priorModel.range.base;
  const currentBase = currentResult.range.base;
  if (!finite(priorBase) || !finite(currentBase)) return null;
  if (!finite(priorModel.discountRate.value) || priorModel.discountRate.value <= 0) return null;
  if (!finite(priorModel.shares.economic) || priorModel.shares.economic <= 0) return null;
  if (!finite(currentRequest.discountRate.value) || currentRequest.discountRate.value <= 0) return null;
  if (!finite(currentResult.shares.economic) || currentResult.shares.economic <= 0) return null;

  const priorYears = priorDrivers.path.revenueGrowth.length;
  const currYears = currDrivers.path.revenueGrowth.length;
  if (priorYears < 5 || priorYears > 10 || currYears < 5 || currYears > 10) return null;

  const notes: string[] = [];
  if (priorYears !== currYears) notes.push(`Forecast horizon changed from ${priorYears} to ${currYears} years; prior drivers were aligned to ${currYears} years before sequential attribution.`);

  const priorCons = consolidatedSeries(priorDrivers);
  const currCons = consolidatedSeries(currDrivers);
  const alignedPriorDrivers = alignFcffDrivers(priorDrivers, currYears);

  const priorFact = (id: string) => prior.facts.find(f => f.id === id)?.value ?? null;
  const currForwardYears = currentRequest.context?.forwardYears ?? 3;
  const priorForwardYears = forwardYearsFromPublication(prior, currForwardYears);
  const priorWeights = weightsFromPublication(prior);
  const currWeights = weightsFromRequest(currentRequest.context, currentResult);
  const priorUseContext = Boolean(priorModel.scenarios.base.valuation || priorModel.methods?.length);
  const currUseContext = Boolean(currentRequest.context);

  const state: BridgeState = {
    currency: currentRequest.currency,
    drivers: alignedPriorDrivers,
    discountRate: priorModel.discountRate,
    shares: { base: priorModel.shares.base, dilutionReserve: priorModel.shares.dilutionReserve, basis: priorModel.shares.basis },
    bridge: priorModel.bridge,
    midYear: priorModel.midYear === true,
    horizonMonths: priorModel.forward?.months ?? 0,
    peers: priorModel.peers ?? null,
    trailing: { ebitda: priorFact("ebitda_ttm"), da: priorFact("da_ttm"), interestExpense: priorFact("interest_expense_ttm") },
    forwardYears: priorForwardYears,
    methodWeights: priorWeights,
    useContext: priorUseContext,
  };

  const baseline = evaluateBridgeState(state);
  if (baseline == null) return null;
  if (Math.abs(baseline - priorBase) > 1e-4) {
    notes.push(`Re-evaluated prior baseline (${baseline.toFixed(2)}) differs slightly from stored prior base (${priorBase.toFixed(2)}) due to calculator version or horizon alignment; difference is reconciled in residual.`);
  }

  let anchor = baseline;
  const steps: ValuationBridgeStep[] = [];
  const step = (key: ValuationBridgeStepKey, label: string, mutate: () => void, detail: string) => {
    mutate();
    const next = evaluateBridgeState(state);
    if (next != null && finite(next)) {
      steps.push({ key, label, deltaPerShare: next - anchor, detail });
      anchor = next;
    } else {
      notes.push(`Step "${key}" could not be evaluated in isolation due to a model constraint; its effect is carried into subsequent steps or residual.`);
      steps.push({ key, label, deltaPerShare: 0, detail: `${detail} (deferred due to intermediate rate/reinvestment constraint)` });
    }
  };

  // 1. Revenue trajectory (base revenue0, yearly revenue growth, terminal growth — holding prior margins constant)
  step(
    "revenue",
    "Revenue trajectory",
    () => {
      state.drivers = {
        ...state.drivers,
        revenue0: currCons.revenue0,
        path: { ...state.drivers.path, revenueGrowth: [...currCons.growth] },
        terminalGrowth: currDrivers.terminalGrowth,
      };
      delete state.drivers.segments;
      delete state.drivers.unallocatedEbit;
    },
    `Avg growth ${pct(avg(priorCons.growth))} → ${pct(avg(currCons.growth))}; terminal growth ${pct(priorDrivers.terminalGrowth)} → ${pct(currDrivers.terminalGrowth)}`,
  );

  // 2. Operating margin, segment mix, tax, normalization & terminal margin
  step(
    "margin",
    "Operating margin & tax",
    () => {
      const nextPath = {
        ...state.drivers.path,
        revenueGrowth: [...currDrivers.path.revenueGrowth],
        operatingMargin: [...currDrivers.path.operatingMargin],
        taxRate: [...currDrivers.path.taxRate],
        ...(currDrivers.path.normalization ? { normalization: [...currDrivers.path.normalization] } : {}),
      };
      if (!currDrivers.path.normalization) delete nextPath.normalization;
      state.drivers = {
        ...state.drivers,
        revenue0: currDrivers.revenue0,
        path: nextPath,
        ...(currDrivers.terminalOperatingMargin != null ? { terminalOperatingMargin: currDrivers.terminalOperatingMargin } : {}),
        ...(currDrivers.segments?.length ? { segments: currDrivers.segments } : {}),
        ...(currDrivers.unallocatedEbit ? { unallocatedEbit: [...currDrivers.unallocatedEbit] } : {}),
      };
      if (currDrivers.terminalOperatingMargin == null) delete state.drivers.terminalOperatingMargin;
      if (!currDrivers.segments?.length) delete state.drivers.segments;
      if (!currDrivers.unallocatedEbit) delete state.drivers.unallocatedEbit;
    },
    `Avg margin ${pct(avg(priorCons.margin))} → ${pct(avg(currCons.margin))}; avg tax ${pct(avg(priorDrivers.path.taxRate))} → ${pct(avg(currDrivers.path.taxRate))}${currDrivers.segments?.length ? ` (${currDrivers.segments.length} segments)` : ""}`,
  );

  // 3. Reinvestment mode (capitalPlan vs salesToCapital/buildCapex) & terminal ROIC
  step(
    "reinvestment",
    "Reinvestment & capex",
    () => {
      const common = {
        revenueGrowth: [...state.drivers.path.revenueGrowth],
        operatingMargin: [...state.drivers.path.operatingMargin],
        taxRate: [...state.drivers.path.taxRate],
        ...(state.drivers.path.normalization ? { normalization: [...state.drivers.path.normalization] } : {}),
      };
      state.drivers = {
        ...state.drivers,
        path: currDrivers.path.capitalPlan
          ? {
            ...common,
            capitalPlan: {
              capex: [...currDrivers.path.capitalPlan.capex],
              depreciation: [...currDrivers.path.capitalPlan.depreciation],
              workingCapitalChange: [...currDrivers.path.capitalPlan.workingCapitalChange],
            },
          }
          : {
            ...common,
            salesToCapital: [...currDrivers.path.salesToCapital],
            ...(currDrivers.path.buildCapex ? { buildCapex: [...currDrivers.path.buildCapex] } : {}),
          },
        terminalRoic: currDrivers.terminalRoic,
      };
    },
    `${priorDrivers.path.capitalPlan ? "explicit capital plan" : "sales-to-capital"} → ${currDrivers.path.capitalPlan ? "explicit capital plan" : "sales-to-capital"}; terminal ROIC ${pct(priorDrivers.terminalRoic)} → ${pct(currDrivers.terminalRoic)}`,
  );

  // 4. Discount rate (WACC & cost of equity components)
  step(
    "discountRate",
    "Discount rate (WACC)",
    () => {
      state.discountRate = currentRequest.discountRate;
    },
    `WACC ${pct2(priorModel.discountRate.value)} → ${pct2(currentRequest.discountRate.value)}`,
  );

  // 5. Capital structure, equity bridge, share count / sharePath, SOTP & interestPath
  const priorNetBridge = priorModel.bridge.nonOperatingAssets - priorModel.bridge.debtAndClaims;
  const currNetBridge = currentRequest.bridge.nonOperatingAssets - currentRequest.bridge.debtAndClaims;
  step(
    "capitalStructure",
    "Capital structure & bridge",
    () => {
      state.shares = currentRequest.shares;
      state.bridge = currentRequest.bridge;
      state.drivers = {
        ...state.drivers,
        ...(currDrivers.sharePath ? { sharePath: currDrivers.sharePath } : {}),
        ...(currDrivers.sotpAdjustments?.length ? { sotpAdjustments: currDrivers.sotpAdjustments } : {}),
        ...(currDrivers.interestPath ? { interestPath: [...currDrivers.interestPath] } : {}),
      };
      if (!currDrivers.sharePath) delete state.drivers.sharePath;
      if (!currDrivers.sotpAdjustments?.length) delete state.drivers.sotpAdjustments;
      if (!currDrivers.interestPath) delete state.drivers.interestPath;
    },
    `Shares ${compactMoney(priorModel.shares.economic)} → ${compactMoney(currentResult.shares.economic)}; net bridge ${compactMoney(priorNetBridge)} → ${compactMoney(currNetBridge)}${currDrivers.sotpAdjustments?.length ? `; ${currDrivers.sotpAdjustments.length} SOTP item(s)` : ""}${currDrivers.sharePath ? "; dynamic share path" : ""}`,
  );

  // 6. Peer multiples, method weights, forward horizon, trailing D&A/interest, mid-year & roll-forward
  const priorEv = priorModel.peers?.evToEbitda?.median;
  const currEv = currentRequest.context?.peers?.evToEbitda?.median;
  step(
    "multiplesAndWeights",
    "Peer multiples & weights",
    () => {
      state.peers = currentRequest.context?.peers ?? null;
      state.methodWeights = currWeights;
      state.forwardYears = currForwardYears;
      state.trailing = currentRequest.context?.trailing ?? { ebitda: null, da: null, interestExpense: null };
      state.midYear = currentRequest.midYear === true;
      state.horizonMonths = currentRequest.horizonMonths ?? currentResult.forward?.months ?? 0;
      state.useContext = currUseContext;
    },
    `DCF weight ${pct(priorWeights.dcf)} → ${pct(currWeights.dcf)}${priorEv != null || currEv != null ? `; peer EV/EBITDA median ${priorEv != null ? `${priorEv.toFixed(1)}x` : "n/a"} → ${currEv != null ? `${currEv.toFixed(1)}x` : "n/a"}` : ""}`,
  );

  // 7. Residual ensures priorBase + sum(steps) === currentBase exactly.
  const totalDelta = currentBase - priorBase;
  const explained = steps.reduce((sum, s) => sum + s.deltaPerShare, 0);
  const residual = totalDelta - explained;
  if (!finite(residual)) return null;
  steps.push({
    key: "residual",
    label: "Residual & methodology",
    deltaPerShare: residual,
    detail: Math.abs(residual) < 0.01
      ? "Rounding and minor interaction residual"
      : "Horizon alignment, calculator version baseline and cross-factor interaction residual",
  });

  if (steps.some(s => !finite(s.deltaPerShare))) return null;
  return {
    priorVersionId: prior.versionId,
    priorPeriodEnd: prior.financialPeriodEnd,
    priorResearchAsOf: prior.researchAsOf,
    priorBase,
    currentBase,
    totalDelta,
    steps,
    notes,
  };
}
