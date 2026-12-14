import { z } from "zod";
import { openComposer, registerSource } from "../../../foundation/publishing/artifact/document.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { FrozenCompanyResearch, ResearchDependency } from "../../market/shared/contract.ts";
import type { ResearchContextState, ResearchUse } from "../../market/shared/research-context.ts";
import type { MacroValuationPack } from "../../market/macro/index.ts";
import type { SearchHit } from "../../../ai/web-search/types.ts";
import type { FindingPassage } from "../../../lib/findings-contract.ts";
import {
  DISCOUNT_RATE_COMPONENTS,
  EXTENDED_SCENARIO_KEYS,
  SCENARIO_KEYS,
  VALUATION_DIMENSIONS,
  VALUATION_HORIZON_MONTHS,
  VALUATION_METHODS,
  VALUATION_MODEL_TYPES,
  VALUATION_STAGE_MODULES,
  type ConsensusNote,
  type ConsensusTarget,
  type DiscountRate,
  type DiscountRateSources,
  type FactorDistribution,
  type ManagementTarget,
  type PeerMultiples,
  type ReferenceQuote,
  type SanityGate,
  type ScenarioAssumptions,
  type ValuationDimension,
  type ValuationDimensionKey,
  type ValuationEvidence,
  type ValuationGap,
  type ValuationModelResult,
  type ValuationPublication,
  type ValuationSections,
  type ValuationStageLayout,
} from "./contract.ts";
import type { ValuationInput } from "./input.ts";
import type { BetaEstimate, EquityRiskPremiumEstimate, RiskFreeRate } from "./market.ts";
import type {
  CalcContext,
  CalcRequest,
} from "./runtime/calculator.ts";
import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";

export const MIN_FORECAST_YEARS = 5;
export const MAX_FORECAST_YEARS = 10;
export const WEIGHT_SUM_TOLERANCE = 1e-6;

export const RESEARCH_BUDGET = { finds: 8, reads: 14, searches: 4, webReads: 5, transcripts: 3 } as const;
const READ_CHARS = 5_000;
const EXCERPT_CHARS = 500;
export const VALUATION_EVIDENCE_VERSION = "valuation.evidence.v2";

export type RedTeam = {
  weakestAssumptions: Array<{ factor: string; why: string; evidenceIds: string[] }>;
  decisiveCounterEvidence: boolean;
  counterEvidenceIds: string[];
};

export type FrozenResearchSource = {
  sourceId: string;
  title: string;
  text: string;
  url: string;
  publishedAt: string;
  form: string;
  kind: "sec" | "web";
};

export type ValuationPublicEvidence = Record<string, ResearchDependency>;

export const goingConcernSchema = z.object({
  status: z.enum(["unresolved", "resolved", "unknown"]),
  rationale: z.string().min(20).max(800),
  evidence: z.array(z.object({ evidenceId: z.string(), quote: z.string().min(20).max(1500) })).max(6),
});
export type GoingConcernAssessment = z.infer<typeof goingConcernSchema>;

export type ValuationState = {
  publicResearch?: FrozenCompanyResearch;
  publicContextState?: ResearchContextState;
  publicEvidence?: ValuationPublicEvidence;
  materialRefs?: Record<string, MaterialRef>;
  frozenSources?: FrozenResearchSource[];
  nearTermForecast?:
    | { status: "unavailable"; reason: string }
    | {
        status: "available";
        forecasts: Array<{
          metric: string;
          periodStart: string;
          periodEnd: string;
          value: number;
          unit: string;
          basis: string;
          rationale: string;
          evidenceIds: string[];
        }>;
      };
  input: ValuationInput;
  researchAsOf: string;
  now: string;
  quote: ReferenceQuote | null;
  riskFree: RiskFreeRate | null;
  beta: BetaEstimate | null;
  macroPack?: MacroValuationPack | null;
  macroEvidenceIds?: string[];
  equityRiskPremium?: EquityRiskPremiumEstimate | null;
  marketEvidenceIds?: { riskFree?: string; beta?: string; equityRiskPremium?: string };
  peerMultiples: PeerMultiples | null;
  multipleHistory: FactorDistribution | null;
  evidence: Map<string, ValuationEvidence>;
  hits: SearchHit[];
  used: { finds: number; reads: number; searches: number; webReads: number; transcripts: number };
  dimensions: Map<ValuationDimensionKey, ValuationDimension>;
  goingConcern?: GoingConcernAssessment;
  researchDone: boolean;
  calc: { request: CalcRequest; result: ValuationModelResult } | null;
  modelGaps: ValuationGap[];
  insufficient: string | null;
  assumptionsDone: boolean;
  redTeam: RedTeam | null;
  redTeamResolution?: { revised: boolean; resolutionSummary: string } | null;
  revisedAfterReview?: boolean;
  composed: {
    sections: ValuationSections;
    stageLayout?: ValuationStageLayout;
    coreLogicFailed: boolean;
    decisiveCounterEvidence: boolean;
  } | null;
  cancelled: boolean;
};

const money = (v: number) =>
  Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toFixed(2);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export const factLine = (f: ValuationInput["facts"][number]) =>
  `${f.id} | ${f.label} | ${f.value} ${f.unit}${f.unit === "ratio" ? "" : ` (${money(f.value)})`} | ${f.periodType}${f.periodEnd ? ` to ${f.periodEnd}` : ""} | ${f.basis}${f.formula ? ` (${f.formula})` : ""}`;

export const excerptOf = (e: ValuationEvidence) => e.excerpt.replace(/\s+/g, " ").slice(0, EXCERPT_CHARS);

/** Registers a passage once and returns its id: source identity plus content hash. */
export async function registerEvidence(
  state: ValuationState,
  passage: Pick<FindingPassage, "passageId" | "documentId" | "title" | "form" | "filedAt" | "url" | "path" | "text">,
  kind: "sec" | "web",
  publishedAt: string | null,
  displayedExcerpt?: string,
): Promise<string> {
  const contentSha256 = await sha256(passage.text);
  const content = displayedExcerpt ?? passage.text;
  const excerpt = kind === "sec" ? passage.text : content.slice(0, READ_CHARS);
  const excerptSha256 = await sha256(excerpt);
  const evidenceId = `e${(await sha256(`${VALUATION_EVIDENCE_VERSION}|${kind}|${passage.documentId}|${passage.passageId}|${contentSha256}|${excerptSha256}`)).slice(0, 10)}`;
  if (!state.evidence.has(evidenceId)) {
    const keepIds = kind === "sec" || passage.form === "management";
    state.evidence.set(evidenceId, {
      evidenceId,
      kind,
      title: passage.title.slice(0, 300),
      url: passage.url || null,
      documentId: keepIds ? passage.documentId : null,
      passageId: keepIds ? passage.passageId : null,
      form: passage.form,
      publishedAt: kind === "sec" ? passage.filedAt : publishedAt,
      fetchedAt: state.now,
      excerpt,
      contentSha256,
      path: passage.path.join(" › "),
    });
  }
  return evidenceId;
}

export const knownValuationId = (state: ValuationState, id: string) =>
  state.evidence.has(id) ||
  state.input.facts.some((f) => f.id === id) ||
  state.input.diagnostics.some((d) => d.key === id);

/** Evidence ids as prose cites them: in brackets, in parentheses or bare. */
export const CITATION = /\be[0-9a-f]{10}\b/g;

export const checkValuationIds = (state: ValuationState, ids: readonly string[], what: string): string[] =>
  ids
    .filter((id) => !knownValuationId(state, id))
    .map((id) => `${what} cites ${id}, which is neither registered evidence, a fact id nor a diagnostic key`);

class GoingConcernEvidenceError extends Error {}

export function goingConcernOf(
  state: ValuationState,
  assessment = state.goingConcern,
): GoingConcernAssessment["status"] {
  if (!assessment) return "unknown";
  if (assessment.status !== "unknown" && !assessment.evidence.length) {
    throw new GoingConcernEvidenceError("going-concern unresolved/resolved assessments need quoted registered evidence");
  }
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  for (const cite of assessment.evidence) {
    const evidence = state.evidence.get(cite.evidenceId);
    if (!evidence || normalize(cite.quote).length < 20 || !normalize(evidence.excerpt).includes(normalize(cite.quote))) {
      throw new GoingConcernEvidenceError(
        `going-concern evidence ${cite.evidenceId} must quote a registered passage verbatim`,
      );
    }
  }
  return assessment.status;
}

export function impliedThreshold(state: ValuationState): number | null {
  const d = state.input.distributions.find((x) => x.factor === "revenueGrowth");
  return d ? Math.max(d.p75 - d.p25, 0.01) : null;
}

export async function registerManagementEvidence(state: ValuationState): Promise<string[]> {
  const set = state.input.management;
  if (!set) return [];
  const amount = (t: ManagementTarget) =>
    t.unit === "ratio" ? pct(t.value) : t.unit === "per_share" ? t.value.toFixed(2) : money(t.value);
  const ids: string[] = [];
  for (const source of set.sources) {
    const targets = set.targets.filter((t) => t.sourceIds.includes(source.id));
    if (!targets.length) continue;
    const text = `Management targets (${source.date}): ${targets
      .map(
        (t) =>
          `${t.metric === "segment_revenue" ? `${t.segment} revenue` : t.metric.replace("_", " ")} FY${t.fiscalYear} ${
            t.kind === "floor" ? "at least " : t.kind === "ceiling" ? "at most " : ""
          }${amount(t)}${t.basis === "non_gaap" ? " (non-GAAP)" : ""}${t.kind === "derived" ? " (derived)" : ""}${
            t.note ? ` — ${t.note}` : ""
          }`,
      )
      .join("; ")}.`;
    ids.push(
      await registerEvidence(
        state,
        {
          passageId: `management:${source.id}`,
          documentId: `management:${state.input.ticker}`,
          title: source.title,
          form: "management",
          filedAt: source.date,
          url: source.url,
          path: ["management targets", source.date],
          text,
        },
        "web",
        source.date,
      ),
    );
  }
  return ids;
}

export async function registerMacroAnchorEvidence(state: ValuationState): Promise<string[]> {
  const pack = state.macroPack;
  if (!pack) return [];
  const d = pack.discountAnchors;
  const g = pack.growthAnchors;
  const curve = d.yieldCurveAnalysis;
  const activeSignals = (pack.activeSignals ?? []).filter(s => s.severity === "critical" || s.severity === "alert");
  const text = [
    `Frozen MacroValuationPack ${pack.snapshotId} (${pack.asOf}, regime=${pack.regime}, confidence=${pack.regimeConfidence}):`,
    `Risk-Free 10Y=${d.riskFree10y != null ? pct(d.riskFree10y) : "n/a"}, Real 10Y=${d.realRate10y != null ? pct(d.realRate10y) : "n/a"},`,
    `10Y Breakeven=${d.breakeven10y != null ? pct(d.breakeven10y) : "n/a"}, Implied ERP=${pct(d.impliedErp)} (${d.erpSource}),`,
    `Curve 10Y-2Y=${d.curveSlope10y2yBps ?? "n/a"}bps, 10Y-3M=${d.curveSlope10y3mBps ?? "n/a"}bps${curve ? ` (status=${curve.status}, inverted=${curve.isInverted}, days=${curve.inversionDurationDays}, dynamics=${curve.curveDynamics})` : ""},`,
    `IG OAS=${d.igOasBps ?? "n/a"}bps, BBB OAS=${d.bbbOasBps ?? "n/a"}bps, HY OAS=${d.hyOasBps ?? "n/a"}bps,`,
    `Effective Cost-of-Debt Anchor=${d.effectiveCostOfDebtAnchor != null ? pct(d.effectiveCostOfDebtAnchor) : "n/a"},`,
    `Long-run Nominal Growth=${pct(g.longRunNominalGrowth)}, Terminal Growth Ceiling=${pct(g.terminalGrowthCeiling)}, Profit Share=${g.corporateProfitShareRegime}.`,
    curve && (curve.isInverted || curve.status === "bull_steepening_uninvert")
      ? `Yield Curve Valuation Impact: ${curve.valuationImpactEn}`
      : "",
    activeSignals.length
      ? `Active Macro Risk Signals: ${activeSignals.map(s => `[${s.severity}] ${s.titleEn}: ${s.valuationImpactEn}`).join(" | ")}`
      : "",
  ].filter(Boolean).join(" ");
  const id = await registerEvidence(
    state,
    {
      passageId: `macro:${pack.snapshotId}`,
      documentId: `macro:${pack.materialAnchorHash}`,
      title: `Spontra Macro Valuation Pack (${pack.asOf}, ${pack.regime})`,
      form: "macro_pack",
      filedAt: pack.asOf,
      url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates",
      path: ["market.macro", pack.snapshotId],
      text,
    },
    "web",
    pack.asOf,
  );
  state.macroEvidenceIds = [id];
  return [id];
}

export async function registerMarketEvidence(state: ValuationState): Promise<NonNullable<ValuationState["marketEvidenceIds"]>> {
  const registered: NonNullable<ValuationState["marketEvidenceIds"]> = {};
  if (state.riskFree) {
    const rf = state.riskFree;
    registered.riskFree = await registerEvidence(
      state,
      {
        passageId: `market:rf:${state.input.currency}:${rf.date}`,
        documentId: `market:${state.input.ticker}`,
        title: `${rf.label} (${rf.date})`,
        form: "market_rate",
        filedAt: rf.date,
        url: rf.sourceUrl,
        path: ["market rates", "risk-free"],
        text: `${rf.label} as of ${rf.date}: ${(rf.value * 100).toFixed(2)}% (${rf.value.toFixed(4)} decimal).`,
      },
      "web",
      rf.date,
    );
  }
  if (state.beta) {
    const b = state.beta;
    const raw = b.rawBeta ?? b.beta;
    const blume = b.blumeBeta ?? 0.67 * raw + 0.33;
    registered.beta = await registerEvidence(
      state,
      {
        passageId: `market:beta:${state.input.ticker}:${b.to}`,
        documentId: `market:${state.input.ticker}`,
        title: `2Y Weekly Regression Beta vs ${b.index} (${b.from} to ${b.to})`,
        form: "market_rate",
        filedAt: b.to,
        url: b.sourceUrl,
        path: ["market rates", "beta"],
        text: `${state.input.ticker} weekly log-return regression beta against ${b.index} (${b.observations} overlapping weekly observations, ${b.from} to ${b.to}): raw beta ${raw.toFixed(3)}, Blume-adjusted beta ${blume.toFixed(3)} (0.67 × raw + 0.33).`,
      },
      "web",
      b.to,
    );
  }
  if (state.equityRiskPremium) {
    const erp = state.equityRiskPremium;
    registered.equityRiskPremium = await registerEvidence(
      state,
      {
        passageId: `market:erp:${state.input.currency}:${erp.date}`,
        documentId: `market:${state.input.ticker}`,
        title: `${erp.label} (${erp.date})`,
        form: "market_benchmark",
        filedAt: erp.date,
        url: erp.sourceUrl,
        path: ["market rates", "equity risk premium"],
        text: `${erp.label} as of ${erp.date}: ${(erp.value * 100).toFixed(2)}% (${erp.value.toFixed(4)} decimal). Source excerpt: ${erp.excerpt}`,
      },
      "web",
      erp.date,
    );
  }
  state.marketEvidenceIds = registered;
  return registered;
}

export function enrichedPeerMultiples(state: ValuationState): PeerMultiples | null {
  const peers = state.peerMultiples;
  if (!peers) return null;
  const fact = (id: string) => state.input.facts.find((f) => f.id === id)?.value ?? null;
  const subjectGrowth = state.input.diagnostics.find((d) => d.key === "revenueGrowthTtm")?.value ?? null;
  const subjectMargin = fact("operating_margin_ttm");
  const capex = fact("capex_ttm");
  const ebitda = fact("ebitda_ttm");
  const subjectCapex = capex != null && ebitda != null && ebitda > 0 ? Math.abs(capex) / ebitda : null;
  const existing = peers.qualitySpread;
  const nextSubjectGrowth = existing?.subjectGrowth ?? subjectGrowth;
  const nextSubjectMargin = existing?.subjectMargin ?? subjectMargin;
  const peerMedianGrowth = existing?.peerMedianGrowth ?? null;
  const peerMedianMargin = existing?.peerMedianMargin ?? null;
  const nextSubjectCapex = existing?.subjectCapexToEbitda ?? subjectCapex;
  const peerMedianCapex = existing?.peerMedianCapexToEbitda ?? null;
  if (
    nextSubjectGrowth == null &&
    nextSubjectMargin == null &&
    peerMedianGrowth == null &&
    peerMedianMargin == null &&
    nextSubjectCapex == null &&
    peerMedianCapex == null
  ) {
    return peers;
  }
  return {
    ...peers,
    qualitySpread: {
      subjectGrowth: nextSubjectGrowth,
      peerMedianGrowth,
      subjectMargin: nextSubjectMargin,
      peerMedianMargin,
      ...(nextSubjectCapex != null ? { subjectCapexToEbitda: nextSubjectCapex } : {}),
      ...(peerMedianCapex != null ? { peerMedianCapexToEbitda: peerMedianCapex } : {}),
    },
  };
}

const years = z.array(z.number()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS);
const ids = (max: number, min = 0) => z.array(z.string().max(40)).min(min).max(max);
const commonPath = {
  revenueGrowth: years,
  operatingMargin: years,
  taxRate: years,
  normalization: years.optional(),
};
const capitalPlan = z.object({
  capex: z.array(z.number().nonnegative()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS),
  depreciation: z.array(z.number().nonnegative()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS),
  workingCapitalChange: years,
});
const driverPath = z.union([
  z.object({
    ...commonPath,
    salesToCapital: years,
    buildCapex: years.optional(),
    capitalPlan: z.null().optional(),
  }),
  z.object({
    ...commonPath,
    capitalPlan,
    salesToCapital: z.never().optional(),
    buildCapex: z.never().optional(),
  }),
]);
const segmentDriverPath = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  revenue0: z.number().nonnegative(),
  revenueGrowth: years,
  operatingMargin: years,
  rationale: z.string().max(1000).optional(),
  evidenceIds: ids(8).optional(),
});
const sotpAdjustment = z.object({
  name: z.string().min(1).max(160),
  basis: z.string().min(3).max(400),
  equityValue: z.number().finite(),
  rationale: z.string().min(20).max(1000),
  evidenceIds: ids(8, 1),
});
const sharePathSchema = z.object({
  annualNetChange: years,
  rationale: z.string().min(20).max(1000),
  evidenceIds: ids(8, 1),
});
const driversSchema = z.discriminatedUnion("modelType", [
  z.object({
    modelType: z.literal("fcff"),
    revenue0: z.number(),
    path: driverPath,
    terminalGrowth: z.number(),
    terminalRoic: z.number(),
    terminalOperatingMargin: z.number().optional(),
    segments: z.array(segmentDriverPath).min(1).max(12).optional(),
    unallocatedEbit: years.optional(),
    sotpAdjustments: z.array(sotpAdjustment).max(8).optional(),
    sharePath: sharePathSchema.optional(),
    interestPath: years.optional(),
  }),
  z.object({
    modelType: z.literal("fcfe"),
    cfo: z.number(),
    capex: z.number(),
    sbc: z.number(),
    normalization: z.number(),
    netBorrowing: z.number(),
    growth: z.array(z.number()).length(5),
    terminalGrowth: z.number(),
  }),
  z.object({
    modelType: z.literal("revenue_fcfe"),
    revenue0: z.number(),
    growth: z.array(z.number()).length(5),
    afterSbcEquityCashMargin: z.array(z.number()).length(5),
    terminalGrowth: z.number(),
  }),
  z.object({
    modelType: z.literal("residual_income"),
    bookEquity0: z.number(),
    roe: z.array(z.number()).length(5),
    payout: z.array(z.number()).length(5),
    terminalRoe: z.number(),
    terminalGrowth: z.number(),
  }),
  z
    .object({
      modelType: z.literal("earnings_multiple"),
      epsLow: z.number(),
      epsHigh: z.number(),
      weight: z.number().min(0).max(1),
      multiple: z.number(),
      horizonYears: z.number(),
    })
    .refine((d) => d.epsLow <= d.epsHigh, "epsLow must not exceed epsHigh"),
  z.object({
    modelType: z.literal("reported_earnings_multiple"),
    commonEarnings: z.number(),
    earningsScale: z.number(),
    multiple: z.number(),
    horizonYears: z.number(),
  }),
  z.object({
    modelType: z.literal("proforma_earnings_multiple"),
    commonEarnings: z.number(),
    earningsScale: z.number(),
    multiple: z.number(),
    horizonYears: z.number(),
  }),
  z.object({
    modelType: z.literal("asset_nav"),
    assets: z.array(z.object({ units: z.number(), price: z.number(), costBasis: z.number(), taxRate: z.number() })).min(1),
    otherNetAssets: z.number(),
    debtClaims: z.number(),
    preferredClaims: z.number(),
    operatingReserve: z.number(),
  }),
  z
    .object({
      modelType: z.literal("affo_multiple"),
      affoLow: z.number(),
      affoHigh: z.number(),
      weight: z.number().min(0).max(1),
      recurringCostPerShare: z.number(),
      multiple: z.number(),
      horizonYears: z.number(),
    })
    .refine((d) => d.affoLow <= d.affoHigh, "affoLow must not exceed affoHigh"),
  z.object({
    modelType: z.literal("affo_dcf"),
    annualAffo: z.number(),
    recurringCost: z.number(),
    growth: z.array(z.number()).length(5),
    terminalGrowth: z.number(),
  }),
]);
const judgement = z.object({ rationale: z.string().min(20).max(1200), evidenceIds: ids(10, 1) });
const weightJudgement = z.object({ weight: z.number().min(0).max(1), rationale: z.string().min(60).max(1500), evidenceIds: ids(10, 1) });
const probabilityJudgement = z.object({ probability: z.number().min(0).max(1), rationale: z.string().min(20).max(1000), evidenceIds: ids(10) });
const managementProbability = probabilityJudgement.extend({ rationale: z.string().min(5).max(1000) });
const sumsToOne = (values: number[]) => Math.abs(values.reduce((a, b) => a + b, 0) - 1) <= WEIGHT_SUM_TOLERANCE;
const component = z.object({ value: z.number().nullable(), source: z.string().min(3).max(400), evidenceIds: ids(6) });
export const scenarioSchema = z.object({
  narrative: z.string().min(20).max(1500),
  triggers: z.array(z.string().min(5).max(400)).min(1).max(6),
  invalidation: z.array(z.string().min(5).max(400)).min(1).max(6),
  evidenceIds: ids(12, 1),
  drivers: driversSchema,
  assumptions: z.object({ revenue: judgement, margin: judgement, capex: judgement }),
});

export const calcSchema = z.object({
  modelType: z.enum(VALUATION_MODEL_TYPES),
  discountRate: z
    .object({
      basis: z.enum(["wacc", "cost_of_equity"]),
      riskFree: component,
      beta: component,
      equityRiskPremium: component,
      costOfDebt: component,
      taxRate: component,
      equityWeight: component,
      rationale: z.string().min(20).max(1500),
    })
    .refine(
      (d) =>
        d.basis === "wacc"
          ? DISCOUNT_RATE_COMPONENTS.every((k) => d[k].value != null)
          : (["riskFree", "beta", "equityRiskPremium"] as const).every((k) => d[k].value != null),
      {
        message:
          "wacc needs a value for riskFree, beta, equityRiskPremium, costOfDebt, taxRate and equityWeight; cost_of_equity for riskFree, beta and equityRiskPremium",
      },
    ),
  shares: z.object({ baseFactId: z.string(), dilutionPercent: z.number().min(0).max(0.5), rationale: z.string().min(10).max(800) }),
  bridge: z.object({
    leaseTreatment: z.literal("operating_expense"),
    nonOperatingAssets: z.number(),
    debtAndClaims: z.number(),
    nonOperatingEquityAdjustment: z.number(),
    notes: z.array(z.string().max(400)).min(1).max(10),
  }),
  scenarios: z.object({ bear: scenarioSchema, base: scenarioSchema, bull: scenarioSchema }),
  fairValueBasis: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("available"),
      kind: z.literal("normal_cases"),
      lower: scenarioSchema,
      upper: scenarioSchema,
      rationale: z.string().min(60).max(1500),
      evidenceIds: ids(12, 1),
    }),
    z.object({ status: z.literal("unavailable"), reason: z.string().min(20).max(1000), evidenceIds: ids(12) }),
  ]),
  midYear: z.boolean(),
  forwardYears: z.number().int().min(1).max(5),
  methodWeights: z
    .object({ dcf: weightJudgement, ev_ebitda_forward: weightJudgement, pe_forward: weightJudgement })
    .refine((w) => sumsToOne(VALUATION_METHODS.map((k) => w[k].weight)), {
      message: `method weights must sum to 1 (tolerance ${WEIGHT_SUM_TOLERANCE})`,
    }),
  scenarioProbabilities: z
    .object({ bear: probabilityJudgement, base: probabilityJudgement, management: managementProbability, bull: probabilityJudgement })
    .refine((p) => sumsToOne(EXTENDED_SCENARIO_KEYS.map((k) => p[k].probability)), {
      message: `scenario probabilities must sum to 1 (tolerance ${WEIGHT_SUM_TOLERANCE})`,
    }),
  managementComparison: z.object({ explanation: z.string().min(40).max(1500), evidenceIds: ids(10, 1) }).nullable(),
  consensus: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("cited"),
      mean: z.number().positive(),
      low: z.number().nullable(),
      high: z.number().nullable(),
      count: z.number().int().nullable(),
      asOf: z.string().max(10).nullable(),
      evidenceId: z.string(),
      source: z.string().min(3).max(300),
    }),
    z.object({ status: z.literal("unavailable"), reason: z.string().min(20).max(600) }),
  ]),
});
export type CalcArgs = z.infer<typeof calcSchema>;
export type ScenarioArgs = z.infer<typeof scenarioSchema>;

export const REPORT_LEVEL_GATES = new Set([
  "consensus_unavailable",
  "consensus_divergence",
  "lease_classification",
  "method_unavailable",
  "method_zero_weight",
  "peers_unavailable",
  "build_phase_multiple_distortion",
]);
const GATE_GAP: Partial<Record<string, ValuationGap["code"]>> = {
  terminal_share: "tv_share_high",
  terminal_growth: "terminal_growth_high",
  cited_inputs: "cited_input_mismatch",
  rpo_floor: "rpo_floor_breached",
  implied_multiple_vs_history: "implied_multiple_outside_history",
  method_dispersion: "method_dispersion",
  consensus_divergence: "consensus_divergence",
  consensus_unavailable: "unverified_consensus",
  non_negative_scenarios: "negative_scenario",
  lease_classification: "missing_inputs",
  management_targets: "management_target_gap",
  method_unavailable: "method_unavailable",
  method_zero_weight: "method_zero_weight",
  build_phase_multiple_distortion: "build_phase_multiple_distortion",
};

export function gateGaps(gates: SanityGate[]): ValuationGap[] {
  return gates.flatMap((g) =>
    g.status === "pass" || !GATE_GAP[g.key] ? [] : [{ code: GATE_GAP[g.key]!, field: g.key, message: g.detail, evidenceIds: [] }],
  );
}

const managementEvidenceIds = (state: ValuationState) =>
  [...state.evidence.values()].filter((e) => e.documentId === `management:${state.input.ticker}`).map((e) => e.evidenceId);

function driverEvidenceErrors(state: ValuationState, d: ScenarioArgs["drivers"], label: string): string[] {
  if (d.modelType !== "fcff") return [];
  const errors: string[] = [];
  for (const seg of d.segments ?? []) {
    if (seg.evidenceIds?.length) errors.push(...checkValuationIds(state, seg.evidenceIds, `${label} segment ${seg.name}`));
  }
  for (const adj of d.sotpAdjustments ?? []) {
    errors.push(...checkValuationIds(state, adj.evidenceIds, `${label} sotpAdjustment ${adj.name}`));
  }
  if (d.sharePath) {
    errors.push(...checkValuationIds(state, d.sharePath.evidenceIds, `${label} sharePath`));
  }
  return errors;
}

export function buildCalcContext(
  state: ValuationState,
  args: CalcArgs,
  consensus: ConsensusTarget | null,
  consensusNote: ConsensusNote,
  anchor?: CalcContext["anchor"],
): CalcContext {
  const fact = (id: string) => state.input.facts.find((f) => f.id === id)?.value ?? null;
  return {
    facts: state.input.facts.map((f) => ({ id: f.id, value: f.value, unit: f.unit })),
    riskFree: state.riskFree?.value ?? null,
    anchor: anchor ?? null,
    peers: enrichedPeerMultiples(state),
    consensus,
    consensusNote,
    multipleHistory: state.multipleHistory,
    trailing: {
      ebitda: fact("ebitda_ttm"),
      da: fact("da_ttm"),
      interestExpense: fact("interest_expense_ttm"),
    },
    forwardYears: args.forwardYears,
    methodWeights: args.methodWeights,
    lifecycle: state.input.lifecycle,
    management: state.input.management,
    periodEnd: state.input.financialPeriodEnd,
    scenarioProbabilities: args.scenarioProbabilities,
    managementComparison: args.managementComparison
      ? { rationale: args.managementComparison.explanation, evidenceIds: args.managementComparison.evidenceIds }
      : null,
    macroPack: state.macroPack ?? null,
  };
}

/** Validates a `CalcArgs` payload against registered evidence & facts and runs `calculateValuation`. */
export async function evaluateValuationArgs(
  state: ValuationState,
  rawArgs: unknown,
): Promise<{ ok: true; request: CalcRequest; result: ValuationModelResult; gaps: ValuationGap[] } | { ok: false; errors: string[] }> {
  const [
    { calculateValuation, discountRateBaseline, horizonOf, MIN_FORECAST_YEARS: CALC_MIN_YEARS, outsideHistory, percentileRank, ValuationCalcError },
    { computeValuationBridge },
    { anchorOf },
  ] = await Promise.all([
    import("./runtime/calculator.ts"),
    import("./runtime/bridge.ts"),
    import("./runtime/prior.ts"),
  ]);
  const parsed = calcSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `model-request.${i.path.join(".")}: ${i.message}`),
    };
  }
  const args = parsed.data;
  const facts = state.input.facts;
  const errors: string[] = [];
  const baseShares = facts.find((f) => f.id === args.shares.baseFactId && f.unit === "shares");
  if (!baseShares) {
    errors.push(
      `shares.baseFactId must be a share-count fact id (${facts
        .filter((f) => f.unit === "shares")
        .map((f) => f.id)
        .join(", ") || "none available"})`,
    );
  }
  errors.push(...checkValuationIds(state, args.fairValueBasis.evidenceIds, "fairValueBasis"));
  for (const key of VALUATION_METHODS) errors.push(...checkValuationIds(state, args.methodWeights[key].evidenceIds, `methodWeights.${key}`));
  for (const key of EXTENDED_SCENARIO_KEYS) {
    errors.push(...checkValuationIds(state, args.scenarioProbabilities[key].evidenceIds, `scenarioProbabilities.${key}`));
  }
  for (const key of DISCOUNT_RATE_COMPONENTS) errors.push(...checkValuationIds(state, args.discountRate[key].evidenceIds, `discountRate.${key}`));
  if (args.consensus.status === "cited" && !state.evidence.has(args.consensus.evidenceId)) {
    errors.push(`consensus cites ${args.consensus.evidenceId}, which is not registered evidence`);
  }
  const managementIds = managementEvidenceIds(state);
  const management = args.scenarioProbabilities.management;
  if (state.input.management) {
    if (!args.managementComparison) errors.push("managementComparison is required when management targets exist");
    else errors.push(...checkValuationIds(state, args.managementComparison.evidenceIds, "managementComparison"));
    if (!management.evidenceIds.some((id) => managementIds.includes(id))) {
      errors.push(`scenarioProbabilities.management must cite management evidence (${managementIds.join(", ") || "none registered"})`);
    }
  } else {
    if (args.managementComparison) errors.push("managementComparison must be null when no management targets exist");
    if (management.probability !== 0) errors.push("scenarioProbabilities.management must be 0 when no targets exist");
  }

  for (const key of SCENARIO_KEYS) {
    const s = args.scenarios[key];
    if (s.drivers.modelType !== args.modelType) errors.push(`scenario ${key} uses ${s.drivers.modelType}, not ${args.modelType}`);
    errors.push(
      ...checkValuationIds(state, s.evidenceIds, `scenario ${key}`),
      ...(["revenue", "margin", "capex"] as const).flatMap((k) => checkValuationIds(state, s.assumptions[k].evidenceIds, `scenario ${key} ${k}`)),
      ...driverEvidenceErrors(state, s.drivers, `scenario ${key}`),
    );
    if (s.drivers.modelType === "fcff") {
      try {
        horizonOf(s.drivers.path);
      } catch (err) {
        errors.push(`scenario ${key}: ${(err as Error).message}`);
      }
    }
  }
  const lengths = new Set(
    SCENARIO_KEYS.map((k) => {
      const d = args.scenarios[k].drivers;
      return d.modelType === "fcff" ? d.path.revenueGrowth.length : 0;
    }),
  );
  if (lengths.size > 1) errors.push("every scenario must use the same horizon");
  if (args.fairValueBasis.status === "available") {
    for (const key of ["lower", "upper"] as const) {
      const normal = args.fairValueBasis[key];
      errors.push(
        ...checkValuationIds(state, normal.evidenceIds, `normal ${key}`),
        ...(["revenue", "margin", "capex"] as const).flatMap((k) => checkValuationIds(state, normal.assumptions[k].evidenceIds, `normal ${key} ${k}`)),
        ...driverEvidenceErrors(state, normal.drivers, `normal ${key}`),
      );
    }
  }
  if (errors.length) return { ok: false, errors };

  const d = args.discountRate;
  const baseline = discountRateBaseline(
    {
      riskFree: d.riskFree.value!,
      beta: d.beta.value!,
      equityRiskPremium: d.equityRiskPremium.value!,
      costOfDebt: d.costOfDebt.value,
      taxRate: d.taxRate.value,
      equityWeight: d.equityWeight.value,
    },
    d.basis,
  );
  if (!baseline) return { ok: false, errors: ["discountRate could not be computed from components"] };

  const gaps: ValuationGap[] = [];
  if (!d.equityRiskPremium.evidenceIds.length) {
    gaps.push({
      code: "discount_rate_unsourced",
      message: `The equity risk premium ${pct(d.equityRiskPremium.value!)} cites no registered evidence (stated source: ${d.equityRiskPremium.source}).`,
      evidenceIds: [],
    });
  }
  const sources = Object.fromEntries(
    DISCOUNT_RATE_COMPONENTS.map((k) => [k, { source: d[k].source, evidenceIds: d[k].evidenceIds }]),
  ) as DiscountRateSources;
  const discountRate: DiscountRate = {
    value: baseline.value,
    basis: d.basis,
    components: {
      riskFree: d.riskFree.value,
      beta: d.beta.value,
      equityRiskPremium: d.equityRiskPremium.value,
      costOfEquity: baseline.costOfEquity,
      costOfDebt: d.costOfDebt.value,
      taxRate: d.taxRate.value,
      equityWeight: d.equityWeight.value,
    },
    rationale: d.rationale,
    sourceRefs: [...new Set(DISCOUNT_RATE_COMPONENTS.flatMap((k) => d[k].evidenceIds))],
    sources,
  };
  const consensus: ConsensusTarget | null =
    args.consensus.status === "cited"
      ? {
          mean: args.consensus.mean,
          low: args.consensus.low,
          high: args.consensus.high,
          count: args.consensus.count,
          asOf: args.consensus.asOf,
          evidenceId: args.consensus.evidenceId,
        }
      : null;
  const consensusNote: ConsensusNote =
    args.consensus.status === "cited"
      ? { status: "cited", source: args.consensus.source, reason: null }
      : { status: "unavailable", source: null, reason: args.consensus.reason };

  const base = args.scenarios.base.drivers;
  const forecastYears = base.modelType === "fcff" ? base.path.revenueGrowth.length : CALC_MIN_YEARS;
  const rpo = state.input.rpo;
  const anchor =
    rpo && base.modelType === "fcff"
      ? anchorOf(
          {
            asOf: rpo.asOf,
            total: Number(rpo.total),
            buckets: rpo.buckets.map((b) => ({
              start: b.start,
              months: b.months,
              share: b.share == null ? null : Number(b.share),
            })),
          },
          forecastYears,
          base.revenue0,
        )
      : null;

  const request: CalcRequest = {
    modelType: args.modelType,
    currency: state.input.currency,
    discountRate,
    shares: {
      base: baseShares!.value,
      dilutionReserve: baseShares!.value * args.shares.dilutionPercent,
      basis: `${baseShares!.id}; dilution ${(args.shares.dilutionPercent * 100).toFixed(2)}% of base; ${args.shares.rationale}`,
    },
    bridge: args.bridge,
    price: state.quote?.usable ? state.quote.price : null,
    midYear: args.midYear,
    horizonMonths: VALUATION_HORIZON_MONTHS,
    fairValueBasis: args.fairValueBasis,
    scenarios: Object.fromEntries(
      SCENARIO_KEYS.map((k) => [k, { ...args.scenarios[k], probability: null } satisfies ScenarioAssumptions]),
    ) as Record<"bear" | "base" | "bull", ScenarioAssumptions>,
    context: buildCalcContext(state, args, consensus, consensusNote, anchor),
  };

  let result: ValuationModelResult;
  try {
    result = calculateValuation(request);
  } catch (err) {
    if (err instanceof ValuationCalcError) {
      return { ok: false, errors: [`Calculator rejected inputs (${err.code}): ${err.message}`] };
    }
    throw err;
  }

  const failedGates = (result.gates ?? []).filter((g) => g.status === "fail");
  if (failedGates.length) {
    return {
      ok: false,
      errors: failedGates.map((g) => `Gate failed [${g.key}]: ${g.detail}`),
    };
  }

  const valuationBridge = computeValuationBridge(state.input.priorPublication ?? null, request, result);
  if (valuationBridge) result = { ...result, valuationBridge };

  if (args.modelType === "fcff") {
    for (const key of SCENARIO_KEYS) {
      const path = args.scenarios[key].drivers;
      if (path.modelType !== "fcff") continue;
      const avg = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
      const yearly = result.scenarios[key].result.yearly;
      const realizedGrowth =
        path.segments?.length && yearly.length
          ? yearly.map((row, idx) => {
              const prev = idx === 0 ? path.revenue0 : yearly[idx - 1]!.revenue;
              return prev && prev > 0 && row.revenue != null ? row.revenue / prev - 1 : (path.path.revenueGrowth[idx] ?? 0);
            })
          : path.path.revenueGrowth;
      const realizedMargin =
        path.segments?.length && result.scenarios[key].result.segments?.length
          ? yearly.map((row, idx) => {
              const segEbit = result.scenarios[key].result.segments!.reduce((sum, seg) => sum + (seg.yearly[idx]?.operatingIncome ?? 0), 0);
              const unalloc = path.unallocatedEbit?.[idx] ?? 0;
              return row.revenue && row.revenue > 0 ? (segEbit + unalloc) / row.revenue : (path.path.operatingMargin[idx] ?? 0);
            })
          : path.path.operatingMargin;
      for (const [factor, val] of [
        ["revenueGrowth", avg(realizedGrowth)],
        ["operatingMargin", avg(realizedMargin)],
      ] as const) {
        const distribution = state.input.distributions.find((x) => x.factor === factor);
        if (!distribution) continue;
        void percentileRank(distribution, val);
        if (outsideHistory(distribution, val)) {
          gaps.push({
            code: "assumption_out_of_history_range",
            field: `${key}.${factor}`,
            message: `${key} ${factor} ${pct(val)} is outside the company's history (${pct(distribution.min)} to ${pct(distribution.max)}); the narrative must say why this time differs.`,
            evidenceIds: args.scenarios[key].evidenceIds,
          });
        }
      }
    }
  }

  gaps.push(...gateGaps(result.gates ?? []));
  if (result.fairValueRange?.status === "available") {
    for (const key of ["lower", "upper"] as const) {
      gaps.push(
        ...gateGaps(result.fairValueRange[key].gates.filter((g) => !REPORT_LEVEL_GATES.has(g.key))).map((g) => ({
          ...g,
          field: `normal.${key}.${g.field}`,
        })),
      );
    }
  }

  return { ok: true, request, result, gaps };
}

export function ensurePublicContextAdapter(state: ValuationState): ResearchContextState {
  const context = (state.publicContextState ??= {
    composer: openComposer({
      kind: "filing-report",
      ticker: state.input.ticker,
      subject: state.input.ticker,
      title: "Valuation public context",
      lang: "en",
    }),
  });
  for (const evidence of state.evidence.values()) {
    if (!evidence.documentId?.startsWith("public-research:")) {
      registerSource(context.composer, evidence.evidenceId, {
        title: evidence.title,
        url: evidence.url,
        kind: evidence.kind === "sec" ? "sec" : "web",
      });
    }
  }
  return context;
}

export function valuationPublicResearchGate(state: ValuationState): string | null {
  if (!state.publicResearch) return null;
  const context = ensurePublicContextAdapter(state);
  const uses = context.researchUses ?? [];
  for (const item of state.publicResearch.reports) {
    const validForReport = uses.filter(
      (use) =>
        use.reportId === item.report.reportId &&
        use.version === item.report.version &&
        item.report.claims.some((c) => c.id === use.claimId) &&
        ["adopted", "rejected", "not_applicable"].includes(use.decision) &&
        use.reason.trim().length > 0,
    );
    if (!validForReport.length) {
      return `Record at least one adopted, rejected or not_applicable decision with a concrete company-specific reason for frozen public report ${item.report.reportId} (${item.report.version}).`;
    }
  }
  const payload = JSON.stringify({
    dimensions: [...state.dimensions.values()],
    calculation: state.calc,
    composition: state.composed,
  });
  for (const [id, dependency] of Object.entries(state.publicEvidence ?? {})) {
    if (
      payload.includes(id) &&
      !uses.some(
        (use) =>
          use.reportId === dependency.reportId &&
          use.version === dependency.version &&
          use.claimId === dependency.claimId,
      )
    ) {
      return `Record applicability before citing public valuation evidence ${id}.`;
    }
  }
  return null;
}

export function valuationPublicDependencies(
  state: ValuationState,
): NonNullable<ValuationPublication["researchDependencies"]> {
  return (state.publicContextState?.researchUses ?? [])
    .filter((use): use is ResearchUse => use.decision === "adopted")
    .map((use) => {
      const claim = state.publicResearch?.reports
        .find((r) => r.report.reportId === use.reportId && r.report.version === use.version)
        ?.report.claims.find((c) => c.id === use.claimId);
      if (!claim) throw new Error("Adopted valuation claim missing from frozen context");
      return {
        reportId: use.reportId,
        version: use.version,
        claimId: use.claimId,
        shockId: claim.shockId,
        financialVariable: use.financialVariable,
        companyEvidenceIds: use.companySources,
        reason: use.reason,
      };
    });
}
