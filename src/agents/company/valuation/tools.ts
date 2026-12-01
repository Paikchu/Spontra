import type { FrozenCompanyResearch } from "../../market/shared/contract.ts";
import type { MacroValuationPack } from "../../market/macro/index.ts";
import type { ResearchContextState } from "../../market/shared/company-tools.ts";
import type { ValuationPublicEvidence } from "./public-research.ts";
import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";
import { D1CacheStore } from "../../../foundation/storage/sec-cache.ts";
import { blockText } from "../../../foundation/publishing/artifact/document.ts";
import { readArtifactVersion } from "../../../foundation/publishing/artifact/store.ts";
import { readFilingImpact } from "../earnings/index.ts";
import { businessTreeCacheKey } from "../business/index.ts";
import type { BusinessTree } from "../business/tree-contract.ts";
import type { BusinessMapDirectory, BusinessMapDocument } from "../business/publication/contract.ts";
import { readBusinessMapDocument } from "../business/reader.ts";
import { nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { nativeSearchSchema, datedHits } from "../../../ai/web-search/native.ts";
import { z } from "zod";
import type { FindingPassage } from "../../../lib/findings-contract.ts";
import { VALUATION_HORIZON_MONTHS, DISCOUNT_RATE_COMPONENTS, EXTENDED_SCENARIO_KEYS, SCENARIO_KEYS, VALUATION_DIMENSIONS, VALUATION_METHODS, VALUATION_MODEL_TYPES, VALUATION_STAGE_MODULES, type ConsensusNote, type ConsensusTarget, type DiscountRate, type DiscountRateSources, type FactorDistribution, type ManagementTarget, type PeerMultiples, type SanityGate, type ScenarioAssumptions, type ValuationDimension, type ValuationDimensionKey, type ValuationEvidence, type ValuationGap, type ValuationModelResult, type ValuationSections, type ValuationStageLayout } from "./contract.ts";
import { calculateValuation, dimensionCeilings, discountRateBaseline, horizonOf, MAX_FORECAST_YEARS, MIN_FORECAST_YEARS, outsideHistory, percentileRank, ValuationCalcError, WEIGHT_SUM_TOLERANCE, type CalcContext, type CalcRequest } from "./runtime/calculator.ts";
import { computeValuationBridge } from "./runtime/bridge.ts";
import { anchorOf } from "./runtime/prior.ts";
import { EXCLUDED_HOSTS, PAGE_CACHE_MS, hostOf, readWebPage } from "../../../ai/web-search/read-page.ts";
import { renderTable } from "../../../ai/compose/render-table.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { materialTools } from "../../../foundation/filing-material/tools.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { defineTool, type AnyTool, type ToolContext } from "../../../ai/tools/registry.ts";
import { readyTranscripts } from "../earnings/index.ts";
import type { SearchHit } from "../../../ai/web-search/types.ts";
import { researchSearch, researchSearchConfigured } from "../../../ai/web-search/research-search.ts";
import type { BetaEstimate, EquityRiskPremiumEstimate, RiskFreeRate } from "./market.ts";
import type { ValuationInput } from "./input.ts";
import type { ReferenceQuote } from "./contract.ts";

/**
 * The tools of the valuation agent.
 * Reads register evidence; scores and assumptions may only cite what was registered; every figure comes from the
 * calculator. Three recipes share one state and allow different subsets: research, assumptions and composition.
 */
export const RESEARCH_BUDGET = { finds: 8, reads: 14, searches: 4, webReads: 5, transcripts: 3 } as const;
const READ_CHARS = 5_000, EXCERPT_CHARS = 500;
export const VALUATION_EVIDENCE_VERSION = "valuation.evidence.v2";

export type RedTeam = { weakestAssumptions: Array<{ factor: string; why: string; evidenceIds: string[] }>; decisiveCounterEvidence: boolean; counterEvidenceIds: string[] };
const goingConcernSchema = z.object({
  status: z.enum(["unresolved", "resolved", "unknown"]),
  rationale: z.string().min(20).max(800),
  evidence: z.array(z.object({ evidenceId: z.string(), quote: z.string().min(20).max(1500) })).max(6),
});
type GoingConcernAssessment = z.infer<typeof goingConcernSchema>;
export type FrozenResearchSource = { sourceId: string; title: string; text: string; url: string; publishedAt: string; form: string; kind: "sec" | "web" };

export type ValuationState = {
  publicResearch?: FrozenCompanyResearch;
  publicContextState?: ResearchContextState;
  publicEvidence?: ValuationPublicEvidence;
  materialRefs?: Record<string, MaterialRef>;
  frozenSources?: FrozenResearchSource[];
  nearTermForecast?: { status: "unavailable"; reason: string } | { status: "available"; forecasts: Array<{ metric: string; periodStart: string; periodEnd: string; value: number; unit: string; basis: string; rationale: string; evidenceIds: string[] }> };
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
  /** The ranking peers' trailing multiples at their reference closes, and the company's own EV/EBITDA history; null when the market did not answer. */
  peerMultiples: PeerMultiples | null;
  multipleHistory: FactorDistribution | null;
  evidence: Map<string, ValuationEvidence>;
  hits: SearchHit[];
  used: { finds: number; reads: number; searches: number; webReads: number; transcripts: number };
  dimensions: Map<ValuationDimensionKey, ValuationDimension>;
  /** Internal research classification; public dimensions retain their existing shape. */
  goingConcern?: GoingConcernAssessment;
  researchDone: boolean;
  calc: { request: CalcRequest; result: ValuationModelResult } | null;
  valuationDraft?: ValuationDraft;
  modelGaps: ValuationGap[];
  insufficient: string | null;
  assumptionsDone: boolean;
  redTeam: RedTeam | null;
  redTeamResolution?: { revised: boolean; resolutionSummary: string } | null;
  revisedAfterReview?: boolean;
  composed: { sections: ValuationSections; stageLayout?: ValuationStageLayout; coreLogicFailed: boolean; decisiveCounterEvidence: boolean } | null;
  cancelled: boolean;
};

const tool = defineTool<ValuationState>();
const untrusted = (host: string, text: string) => `<untrusted source="${host}">\n${text}\n</untrusted>`;
const money = (v: number) => Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toFixed(2);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
export const factLine = (f: ValuationInput["facts"][number]) => `${f.id} | ${f.label} | ${f.value} ${f.unit}${f.unit === "ratio" ? "" : ` (${money(f.value)})`} | ${f.periodType}${f.periodEnd ? ` to ${f.periodEnd}` : ""} | ${f.basis}${f.formula ? ` (${f.formula})` : ""}`;

/** Registers a passage once and returns its id: source identity plus content hash, so a re-split passage is new evidence. */
async function registerEvidence(state: ValuationState, passage: FindingPassage, kind: "sec" | "web", publishedAt: string | null, displayedExcerpt?: string): Promise<string> {
  const contentSha256 = await sha256(passage.text);
  const content = displayedExcerpt ?? (passage.table ? renderTable(passage.table, []) : passage.text);
  const excerpt = kind === "sec" ? passage.text : content.slice(0, READ_CHARS);
  const excerptSha256 = await sha256(excerpt);
  const evidenceId = `e${(await sha256(`${VALUATION_EVIDENCE_VERSION}|${kind}|${passage.documentId}|${passage.passageId}|${contentSha256}|${excerptSha256}`)).slice(0, 10)}`;
  if (!state.evidence.has(evidenceId)) {
    // A filing passage and a management-target passage keep their document and passage ids (the latter are found by `management:<ticker>`); a web page carries none.
    const keepIds = kind === "sec" || passage.form === "management";
    state.evidence.set(evidenceId, { evidenceId, kind, title: passage.title.slice(0, 300), url: passage.url || null, documentId: keepIds ? passage.documentId : null, passageId: keepIds ? passage.passageId : null, form: passage.form,
      publishedAt: kind === "sec" ? passage.filedAt : publishedAt, fetchedAt: state.now, excerpt, contentSha256, path: passage.path.join(" › ") });
  }
  return evidenceId;
}

const knownId = (state: ValuationState, id: string) => state.evidence.has(id) || state.input.facts.some(f => f.id === id) || state.input.diagnostics.some(d => d.key === id);
/** Evidence ids as prose cites them: in brackets, in parentheses or bare. */
export const CITATION = /\be[0-9a-f]{10}\b/g;
const checkIds = (state: ValuationState, ids: string[], what: string): string[] => ids.filter(id => !knownId(state, id)).map(id => `${what} cites ${id}, which is neither registered evidence, a fact id nor a diagnostic key`);

class GoingConcernEvidenceError extends Error {}

/** The researcher interprets the disclosure, including negation and mitigation; code verifies its citations.
 * No assessment means unknown, never resolved. Gaps and keyword mentions alone are not assessments.
 * Revalidate at every consumer so invalid evidence cannot silently disable the ceiling at publication.
 */
export function goingConcernOf(state: ValuationState, assessment = state.goingConcern): GoingConcernAssessment["status"] {
  if (!assessment) return "unknown";
  if (assessment.status !== "unknown" && !assessment.evidence.length) throw new GoingConcernEvidenceError("going-concern unresolved/resolved assessments need quoted registered evidence");
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  for (const cite of assessment.evidence) {
    const evidence = state.evidence.get(cite.evidenceId);
    if (!evidence || normalize(cite.quote).length < 20 || !normalize(evidence.excerpt).includes(normalize(cite.quote))) {
      throw new GoingConcernEvidenceError(`going-concern evidence ${cite.evidenceId} must quote a registered passage verbatim`);
    }
  }
  return assessment.status;
}

const dimensionSchema = z.object({
  key: z.enum(VALUATION_DIMENSIONS), score: z.number().nullable(), confidence: z.enum(["high", "medium", "low"]),
  rationale: z.string().min(80).max(1000), supportingEvidenceIds: z.array(z.string()).max(12), counterEvidenceIds: z.array(z.string()).max(12),
  gaps: z.array(z.string().max(300)).max(6), nextCheck: z.string().min(10).max(400),
  goingConcern: goingConcernSchema.optional(),
});

function submitDimension(state: ValuationState, value: z.infer<typeof dimensionSchema>, allowed: ValuationDimensionKey[]): string {
  const { goingConcern, ...dimension } = value;
  const errors: string[] = [];
  if (!allowed.includes(value.key)) errors.push(`${value.key} is not scored in this phase`);
  if (value.score != null && (value.score < 0 || value.score > 10 || Math.abs(value.score * 2 - Math.round(value.score * 2)) > 1e-9)) errors.push("score must be 0–10 in steps of 0.5, or null");
  errors.push(...checkIds(state, value.supportingEvidenceIds, "supportingEvidenceIds"), ...checkIds(state, value.counterEvidenceIds, "counterEvidenceIds"));
  if (value.score != null && !value.supportingEvidenceIds.some(id => state.evidence.has(id) && state.evidence.get(id)!.kind === "sec")) errors.push("a scored dimension needs at least one registered filing passage among its supporting evidence");
  if (value.score == null && !value.gaps.length) errors.push("an unscored dimension must name the gap that prevents a score");
  if (goingConcern && value.key !== "financialResilience") errors.push("goingConcern belongs only to financialResilience");
  if (value.key === "financialResilience") {
    const assessment = goingConcern ?? state.goingConcern;
    if (!assessment) errors.push("financialResilience needs goingConcern: unresolved, resolved or unknown, with the rationale and the quoted evidence");
    try {
      if (goingConcernOf(state, assessment) === "unresolved" && value.score != null && value.score > 7.5) errors.push("financialResilience cannot exceed 7.5 with unresolved going-concern evidence");
    } catch (error) {
      if (!(error instanceof GoingConcernEvidenceError)) throw error;
      errors.push(error.message);
    }
    for (const cite of assessment?.evidence ?? []) {
      if (![...value.supportingEvidenceIds, ...value.counterEvidenceIds].includes(cite.evidenceId)) errors.push(`going-concern evidence ${cite.evidenceId} must also be cited by the dimension`);
    }
  }
  if (errors.length) return `Not accepted:\n  ${errors.join("\n  ")}`;
  if (goingConcern) state.goingConcern = goingConcern;
  state.dimensions.set(value.key, dimension);
  return `${value.key} recorded: score ${value.score ?? "null"}, confidence ${value.confidence}.`;
}

const years = z.array(z.number()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS);
const ids = (max: number, min = 0) => z.array(z.string().max(40)).min(min).max(max);
const commonPath = { revenueGrowth: years, operatingMargin: years, taxRate: years, normalization: years.optional() };
const capitalPlan = z.object({ capex: z.array(z.number().nonnegative()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS), depreciation: z.array(z.number().nonnegative()).min(MIN_FORECAST_YEARS).max(MAX_FORECAST_YEARS), workingCapitalChange: years });
const driverPath = z.union([
  z.object({ ...commonPath, salesToCapital: years, buildCapex: years.optional(), capitalPlan: z.null().optional() }),
  z.object({ ...commonPath, capitalPlan, salesToCapital: z.never().optional(), buildCapex: z.never().optional() }),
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
const drivers = z.discriminatedUnion("modelType", [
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
  z.object({ modelType: z.literal("fcfe"), cfo: z.number(), capex: z.number(), sbc: z.number(), normalization: z.number(), netBorrowing: z.number(), growth: z.array(z.number()).length(5), terminalGrowth: z.number() }),
  z.object({ modelType: z.literal("revenue_fcfe"), revenue0: z.number(), growth: z.array(z.number()).length(5), afterSbcEquityCashMargin: z.array(z.number()).length(5), terminalGrowth: z.number() }),
  z.object({ modelType: z.literal("residual_income"), bookEquity0: z.number(), roe: z.array(z.number()).length(5), payout: z.array(z.number()).length(5), terminalRoe: z.number(), terminalGrowth: z.number() }),
  z.object({ modelType: z.literal("earnings_multiple"), epsLow: z.number(), epsHigh: z.number(), weight: z.number().min(0).max(1), multiple: z.number(), horizonYears: z.number() }).refine(d => d.epsLow <= d.epsHigh, "epsLow must not exceed epsHigh"),
  z.object({ modelType: z.literal("reported_earnings_multiple"), commonEarnings: z.number(), earningsScale: z.number(), multiple: z.number(), horizonYears: z.number() }),
  z.object({ modelType: z.literal("proforma_earnings_multiple"), commonEarnings: z.number(), earningsScale: z.number(), multiple: z.number(), horizonYears: z.number() }),
  z.object({ modelType: z.literal("asset_nav"), assets: z.array(z.object({ units: z.number(), price: z.number(), costBasis: z.number(), taxRate: z.number() })).min(1), otherNetAssets: z.number(), debtClaims: z.number(), preferredClaims: z.number(), operatingReserve: z.number() }),
  z.object({ modelType: z.literal("affo_multiple"), affoLow: z.number(), affoHigh: z.number(), weight: z.number().min(0).max(1), recurringCostPerShare: z.number(), multiple: z.number(), horizonYears: z.number() }).refine(d => d.affoLow <= d.affoHigh, "affoLow must not exceed affoHigh"),
  z.object({ modelType: z.literal("affo_dcf"), annualAffo: z.number(), recurringCost: z.number(), growth: z.array(z.number()).length(5), terminalGrowth: z.number() }),
]);
/**
 * Every judgement the calculation rests on is a required argument: a missing or malformed one is a schema error the model reads and corrects; nothing is defaulted by code.
 */
const judgement = z.object({ rationale: z.string().min(20).max(1200), evidenceIds: ids(10, 1) });
const weightJudgement = z.object({ weight: z.number().min(0).max(1), rationale: z.string().min(60).max(1500), evidenceIds: ids(10, 1) });
const probabilityJudgement = z.object({ probability: z.number().min(0).max(1), rationale: z.string().min(20).max(1000), evidenceIds: ids(10) });
/** The management scenario's probability: without a target set the rationale is just "no target set". */
const managementProbability = probabilityJudgement.extend({ rationale: z.string().min(5).max(1000) });
const sumsToOne = (values: number[]) => Math.abs(values.reduce((a, b) => a + b, 0) - 1) <= WEIGHT_SUM_TOLERANCE;
/** A discount-rate component: its value (null only when the basis does not need it), where it came from and the evidence or fact ids behind it. */
const component = z.object({ value: z.number().nullable(), source: z.string().min(3).max(400), evidenceIds: ids(6) });
const scenarioSchema = z.object({
  narrative: z.string().min(20).max(1500), triggers: z.array(z.string().min(5).max(400)).min(1).max(6), invalidation: z.array(z.string().min(5).max(400)).min(1).max(6), evidenceIds: ids(12, 1), drivers,
  /** Why the revenue, margin and capex paths run as they do, each with its evidence. */
  assumptions: z.object({ revenue: judgement, margin: judgement, capex: judgement }),
});
const calcSchema = z.object({
  modelType: z.enum(VALUATION_MODEL_TYPES),
  discountRate: z.object({
    basis: z.enum(["wacc", "cost_of_equity"]), riskFree: component, beta: component, equityRiskPremium: component, costOfDebt: component, taxRate: component, equityWeight: component,
    rationale: z.string().min(20).max(1500),
  }).refine(d => d.basis === "wacc" ? DISCOUNT_RATE_COMPONENTS.every(k => d[k].value != null) : (["riskFree", "beta", "equityRiskPremium"] as const).every(k => d[k].value != null), { message: "wacc needs a value for riskFree, beta, equityRiskPremium, costOfDebt, taxRate and equityWeight; cost_of_equity for riskFree, beta and equityRiskPremium (the others null with the reason as source)" }),
  shares: z.object({ baseFactId: z.string(), dilutionPercent: z.number().min(0).max(0.5), rationale: z.string().min(10).max(800) }),
  bridge: z.object({ leaseTreatment: z.literal("operating_expense"), nonOperatingAssets: z.number(), debtAndClaims: z.number(), nonOperatingEquityAdjustment: z.number(), notes: z.array(z.string().max(400)).min(1).max(10) }),
  scenarios: z.object({ bear: scenarioSchema, base: scenarioSchema, bull: scenarioSchema }),
  fairValueBasis: z.discriminatedUnion("status", [
    z.object({ status: z.literal("available"), kind: z.literal("normal_cases"), lower: scenarioSchema, upper: scenarioSchema, rationale: z.string().min(60).max(1500), evidenceIds: ids(12, 1) }),
    z.object({ status: z.literal("unavailable"), reason: z.string().min(20).max(1000), evidenceIds: ids(12) }),
  ]),
  /** Mid-year discounting (true) or year end (false). */
  midYear: z.boolean(),
  /** The forecast year the forward multiples are applied to (usually 3). */
  forwardYears: z.number().int().min(1).max(5),
  /**
   * The weight of each method, judged from the business and its outlook; non-negative, summing to 1, no bounds. A method
   * that cannot be applied still gets a weight (0) with the reason; the calculator says which methods applied.
   */
  methodWeights: z.object({ dcf: weightJudgement, ev_ebitda_forward: weightJudgement, pe_forward: weightJudgement }).refine(w => sumsToOne(VALUATION_METHODS.map(k => w[k].weight)), { message: `the three method weights must sum to 1 (tolerance ${WEIGHT_SUM_TOLERANCE})` }),
  /** The probability of each scenario, judged with evidence; the four sum to 1. management is 0 with the reason when the company has no cited target set. */
  scenarioProbabilities: z.object({ bear: probabilityJudgement, base: probabilityJudgement, management: managementProbability, bull: probabilityJudgement }).refine(p => sumsToOne(EXTENDED_SCENARIO_KEYS.map(k => p[k].probability)), { message: `the four scenario probabilities must sum to 1 (tolerance ${WEIGHT_SUM_TOLERANCE})` }),
  /** The explanation of the gap between the base path and management's cited targets (the figures are computed); null only when the company has no target set. */
  managementComparison: z.object({ explanation: z.string().min(40).max(1500), evidenceIds: ids(10, 1) }).nullable(),
  /** A sell-side consensus target read from a registered page (compared, never copied), or the reason none could be cited. */
  consensus: z.discriminatedUnion("status", [
    z.object({ status: z.literal("cited"), mean: z.number().positive(), low: z.number().nullable(), high: z.number().nullable(), count: z.number().int().nullable(), asOf: z.string().max(10).nullable(), evidenceId: z.string(), source: z.string().min(3).max(300) }),
    z.object({ status: z.literal("unavailable"), reason: z.string().min(20).max(600) }),
  ]),
});
export type CalcArgs = z.infer<typeof calcSchema>;
export type ScenarioArgs = z.infer<typeof scenarioSchema>;
const VALUATION_CASE_KEYS = ["base", "bear", "bull", "lower", "upper"] as const;
export type ValuationCaseKey = typeof VALUATION_CASE_KEYS[number];
export const VALUATION_CASE_TOOLS = { base: "set_base_case", bear: "set_bear_case", bull: "set_bull_case", lower: "set_lower_case", upper: "set_upper_case" } as const;
const commonValuationSchema = calcSchema.omit({ scenarios: true, fairValueBasis: true }).extend({
  fairValueBasis: z.discriminatedUnion("status", [calcSchema.shape.fairValueBasis.options[0].omit({ lower: true, upper: true }).strict(), calcSchema.shape.fairValueBasis.options[1].strict()]),
}).strict();
export type CommonValuationArgs = z.infer<typeof commonValuationSchema>;
export type ValuationDraft = { common: CommonValuationArgs; cases: Partial<Record<ValuationCaseKey, ScenarioArgs>> };

function valuationDraftStatus(state: Pick<ValuationState, "valuationDraft">): { status: "unconfigured" } | { status: "configured"; modelType: CommonValuationArgs["modelType"]; fairValueStatus: CommonValuationArgs["fairValueBasis"]["status"]; recorded: ValuationCaseKey[]; missing: ValuationCaseKey[] } {
  const draft = state.valuationDraft;
  if (!draft) return { status: "unconfigured" };
  const required: readonly ValuationCaseKey[] = draft.common.fairValueBasis.status === "available" ? VALUATION_CASE_KEYS : ["base", "bear", "bull"];
  return { status: "configured", modelType: draft.common.modelType, fairValueStatus: draft.common.fairValueBasis.status, recorded: VALUATION_CASE_KEYS.filter(k => !!draft.cases[k]), missing: required.filter(k => !draft.cases[k]) };
}

function driverEvidenceErrors(state: ValuationState, d: ScenarioArgs["drivers"], label: string): string[] {
  if (d.modelType !== "fcff") return [];
  const errors: string[] = [];
  for (const seg of d.segments ?? []) {
    if (seg.evidenceIds?.length) errors.push(...checkIds(state, seg.evidenceIds, `${label} segment ${seg.name}`));
  }
  for (const adj of d.sotpAdjustments ?? []) {
    errors.push(...checkIds(state, adj.evidenceIds, `${label} sotpAdjustment ${adj.name}`));
  }
  if (d.sharePath) {
    errors.push(...checkIds(state, d.sharePath.evidenceIds, `${label} sharePath`));
  }
  return errors;
}

/** Every accepted draft edit invalidates all results and judgements that depended on the prior inputs. */
function invalidateValuation(state: ValuationState): void {
  state.calc = null;
  state.dimensions.delete("valuationSafety");
  state.assumptionsDone = false;
  state.redTeam = null;
  state.redTeamResolution = null;
  state.composed = null;
  delete state.nearTermForecast;
  state.modelGaps = [];
  state.insufficient = null;
}

function configureValuation(state: ValuationState, common: CommonValuationArgs): string {
  const errors = commonArgumentErrors(state, common);
  if (errors.length) return `Not accepted:\n  ${errors.join("\n  ")}`;
  const previous = state.valuationDraft;
  const cases = previous?.common.modelType === common.modelType ? previous.cases : {};
  state.valuationDraft = { common, cases };
  invalidateValuation(state);
  return `Valuation configured for ${common.modelType}. ${previous && previous.common.modelType !== common.modelType ? "The model type changed; all cases were cleared. " : ""}Draft status: ${JSON.stringify(valuationDraftStatus(state))}`;
}

function setValuationCase(state: ValuationState, key: ValuationCaseKey, value: ScenarioArgs): string {
  const draft = state.valuationDraft;
  if (!draft) return "Not accepted: call configure_valuation before setting a case.";
  if (value.drivers.modelType !== draft.common.modelType) return `Not accepted: ${key} uses ${value.drivers.modelType}; the configured model is ${draft.common.modelType}.`;
  const errors = [
    ...checkIds(state, value.evidenceIds, `${key} case`),
    ...(["revenue", "margin", "capex"] as const).flatMap(k => checkIds(state, value.assumptions[k].evidenceIds, `${key} ${k} assumption`)),
    ...driverEvidenceErrors(state, value.drivers, `${key} case`),
  ];
  if (errors.length) return `Not accepted:\n  ${errors.join("\n  ")}`;
  draft.cases[key] = value;
  invalidateValuation(state);
  return `${key} case recorded. Draft status: ${JSON.stringify(valuationDraftStatus(state))}`;
}

function calculatePreparedValuation(state: ValuationState): string {
  const draft = state.valuationDraft, status = valuationDraftStatus(state);
  if (!draft || status.status === "unconfigured") return "Not accepted: call configure_valuation first.";
  if (status.missing.length) return `Not accepted: missing cases ${status.missing.join(", ")}; submit ${status.missing.map(k => VALUATION_CASE_TOOLS[k]).join(", ")} before calculating.`;
  const { bear, base, bull, lower, upper } = draft.cases;
  const fairValueBasis = draft.common.fairValueBasis.status === "available" ? { ...draft.common.fairValueBasis, lower, upper } : draft.common.fairValueBasis;
  const parsed = calcSchema.safeParse({ ...draft.common, scenarios: { bear, base, bull }, fairValueBasis });
  if (!parsed.success) return `Not accepted: prepared inputs do not match the calculator schema: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
  return runCalculation(state, parsed.data, "calculate_prepared_valuation");
}

/** Management's registered target evidence ids, the ones the management scenario has to cite. */
const managementEvidenceIds = (state: ValuationState) => [...state.evidence.values()].filter(e => e.documentId === `management:${state.input.ticker}`).map(e => e.evidenceId);

function commonArgumentErrors(state: ValuationState, args: CommonValuationArgs): string[] {
  const errors: string[] = [], facts = state.input.facts;
  const baseShares = facts.find(f => f.id === args.shares.baseFactId && f.unit === "shares");
  if (!baseShares) errors.push(`shares.baseFactId must be a share-count fact id (${facts.filter(f => f.unit === "shares").map(f => f.id).join(", ") || "none available"})`);
  errors.push(...checkIds(state, args.fairValueBasis.evidenceIds, "fairValueBasis"));
  for (const key of VALUATION_METHODS) errors.push(...checkIds(state, args.methodWeights[key].evidenceIds, `methodWeights.${key}`));
  for (const key of EXTENDED_SCENARIO_KEYS) errors.push(...checkIds(state, args.scenarioProbabilities[key].evidenceIds, `scenarioProbabilities.${key}`));
  for (const key of DISCOUNT_RATE_COMPONENTS) errors.push(...checkIds(state, args.discountRate[key].evidenceIds, `discountRate.${key}`));
  if (args.consensus.status === "cited" && !state.evidence.has(args.consensus.evidenceId)) errors.push(`consensus cites ${args.consensus.evidenceId}, which is not registered evidence`);
  // The management scenario exists only for a company with a cited target set, and then it has to cite that evidence.
  const managementIds = managementEvidenceIds(state);
  const management = args.scenarioProbabilities.management;
  if (state.input.management) {
    if (!args.managementComparison) errors.push("managementComparison is required: this company has cited management targets; explain the gap between the base path and them");
    else errors.push(...checkIds(state, args.managementComparison.evidenceIds, "managementComparison"));
    if (!management.evidenceIds.some(id => managementIds.includes(id))) errors.push(`scenarioProbabilities.management must cite management's registered target evidence (${managementIds.join(", ") || "none registered"})`);
  } else {
    if (args.managementComparison) errors.push("managementComparison must be null: this company has no cited management target set");
    if (management.probability !== 0) errors.push("scenarioProbabilities.management must be 0 (rationale: no target set): this company has no cited management targets");
  }
  return errors;
}

function enrichedPeerMultiples(state: ValuationState): PeerMultiples | null {
  const peers = state.peerMultiples;
  if (!peers) return null;
  const fact = (id: string) => state.input.facts.find(f => f.id === id)?.value ?? null;
  const subjectGrowth = state.input.diagnostics.find(d => d.key === "revenueGrowthTtm")?.value ?? null;
  const subjectMargin = fact("operating_margin_ttm");
  const capex = fact("capex_ttm"), ebitda = fact("ebitda_ttm");
  const subjectCapex = capex != null && ebitda != null && ebitda > 0 ? Math.abs(capex) / ebitda : null;
  const existing = peers.qualitySpread;
  const nextSubjectGrowth = existing?.subjectGrowth ?? subjectGrowth;
  const nextSubjectMargin = existing?.subjectMargin ?? subjectMargin;
  const peerMedianGrowth = existing?.peerMedianGrowth ?? null;
  const peerMedianMargin = existing?.peerMedianMargin ?? null;
  const nextSubjectCapex = existing?.subjectCapexToEbitda ?? subjectCapex;
  const peerMedianCapex = existing?.peerMedianCapexToEbitda ?? null;
  if (nextSubjectGrowth == null && nextSubjectMargin == null && peerMedianGrowth == null && peerMedianMargin == null && nextSubjectCapex == null && peerMedianCapex == null) return peers;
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

function formatSensitivityGridHighlights(grid: NonNullable<ValuationModelResult["sensitivityGrid"]>): string {
  const cells: Array<{ row: string; col: string; value: number }> = [];
  grid.values.forEach((row, rIdx) => {
    row.forEach((val, cIdx) => {
      if (val != null && Number.isFinite(val)) {
        cells.push({ row: grid.rowLabels[rIdx] ?? `r${rIdx}`, col: grid.colLabels[cIdx] ?? `c${cIdx}`, value: val });
      }
    });
  });
  if (!cells.length) return "";
  const sorted = [...cells].sort((a, b) => a.value - b.value);
  const low = sorted[0]!;
  const high = sorted[sorted.length - 1]!;
  const midR = Math.floor(grid.rowLabels.length / 2);
  const midC = Math.floor(grid.colLabels.length / 2);
  const center = grid.values[midR]?.[midC];
  return `sensitivity grid (${grid.rowFactor} × ${grid.colFactor}): min ${low.value.toFixed(2)} at (${low.row}, ${low.col}), center ${center != null ? center.toFixed(2) : "n/a"} at (${grid.rowLabels[midR] ?? "0"}, ${grid.colLabels[midC] ?? "0"}), max ${high.value.toFixed(2)} at (${high.row}, ${high.col})`;
}

function runCalculation(state: ValuationState, args: CalcArgs, calculatorTool: "calculate_valuation" | "calculate_prepared_valuation" = "calculate_valuation"): string {
  const errors = commonArgumentErrors(state, args);
  const facts = state.input.facts;
  const baseShares = facts.find(f => f.id === args.shares.baseFactId && f.unit === "shares");
  for (const key of SCENARIO_KEYS) {
    const s = args.scenarios[key];
    if (s.drivers.modelType !== args.modelType) errors.push(`scenario ${key} uses ${s.drivers.modelType}, not ${args.modelType}`);
    errors.push(
      ...checkIds(state, s.evidenceIds, `scenario ${key}`),
      ...(["revenue", "margin", "capex"] as const).flatMap(k => checkIds(state, s.assumptions[k].evidenceIds, `scenario ${key} ${k} assumption`)),
      ...driverEvidenceErrors(state, s.drivers, `scenario ${key}`),
    );
    if (s.drivers.modelType === "fcff") { try { horizonOf(s.drivers.path); } catch (error) { errors.push(`scenario ${key}: ${(error as Error).message}`); } }
  }
  const lengths = new Set(SCENARIO_KEYS.map(k => { const d = args.scenarios[k].drivers; return d.modelType === "fcff" ? d.path.revenueGrowth.length : 0; }));
  if (lengths.size > 1) errors.push("every scenario must use the same horizon");
  if (args.fairValueBasis.status === "available") for (const key of ["lower", "upper"] as const) {
    const normal = args.fairValueBasis[key];
    errors.push(
      ...checkIds(state, normal.evidenceIds, `normal ${key}`),
      ...(["revenue", "margin", "capex"] as const).flatMap(k => checkIds(state, normal.assumptions[k].evidenceIds, `normal ${key} ${k}`)),
      ...driverEvidenceErrors(state, normal.drivers, `normal ${key}`),
    );
  }
  if (errors.length) return `Not accepted:\n  ${errors.join("\n  ")}`;
  // The discount rate from its sourced components; every one is required by the schema for the basis chosen.
  const d = args.discountRate;
  const baseline = discountRateBaseline({ riskFree: d.riskFree.value!, beta: d.beta.value!, equityRiskPremium: d.equityRiskPremium.value!, costOfDebt: d.costOfDebt.value, taxRate: d.taxRate.value, equityWeight: d.equityWeight.value }, d.basis);
  if (!baseline) return "Not accepted: the discount rate could not be computed from the components given.";
  const value = baseline.value;
  const gaps: ValuationGap[] = [];
  if (!d.equityRiskPremium.evidenceIds.length) gaps.push({ code: "discount_rate_unsourced", message: `The equity risk premium ${pct(d.equityRiskPremium.value!)} cites no registered evidence (stated source: ${d.equityRiskPremium.source}).`, evidenceIds: [] });
  const sources = Object.fromEntries(DISCOUNT_RATE_COMPONENTS.map(k => [k, { source: d[k].source, evidenceIds: d[k].evidenceIds }])) as DiscountRateSources;
  const discountRate: DiscountRate = { value, basis: d.basis, components: { riskFree: d.riskFree.value, beta: d.beta.value, equityRiskPremium: d.equityRiskPremium.value, costOfEquity: baseline.costOfEquity, costOfDebt: d.costOfDebt.value, taxRate: d.taxRate.value, equityWeight: d.equityWeight.value }, rationale: d.rationale, sourceRefs: [...new Set(DISCOUNT_RATE_COMPONENTS.flatMap(k => d[k].evidenceIds))], sources };
  const consensus: ConsensusTarget | null = args.consensus.status === "cited" ? { mean: args.consensus.mean, low: args.consensus.low, high: args.consensus.high, count: args.consensus.count, asOf: args.consensus.asOf, evidenceId: args.consensus.evidenceId } : null;
  const consensusNote: ConsensusNote = args.consensus.status === "cited" ? { status: "cited", source: args.consensus.source, reason: null } : { status: "unavailable", source: null, reason: args.consensus.reason };
  const request: CalcRequest = {
    modelType: args.modelType, currency: state.input.currency, discountRate, shares: { base: baseShares!.value, dilutionReserve: baseShares!.value * args.shares.dilutionPercent, basis: `${baseShares!.id}; dilution ${(args.shares.dilutionPercent * 100).toFixed(2)}% of base; ${args.shares.rationale}` },
    bridge: args.bridge, price: state.quote?.usable ? state.quote.price : null, midYear: args.midYear, horizonMonths: VALUATION_HORIZON_MONTHS,
    fairValueBasis: args.fairValueBasis,
    // The scenarios' probabilities are the judged ones; the calculator writes them onto each scenario from the four-way set.
    scenarios: Object.fromEntries(SCENARIO_KEYS.map(k => [k, { ...args.scenarios[k], probability: null } satisfies ScenarioAssumptions])) as Record<"bear" | "base" | "bull", ScenarioAssumptions>,
    context: calcContext(state, args, consensus, consensusNote),
  };
  let result: ValuationModelResult;
  try { result = calculateValuation(request); }
  catch (error) {
    if (error instanceof ValuationCalcError) return `The calculator rejected the inputs (${error.code}): ${error.message}. Revise and call ${calculatorTool} again.`;
    throw error;
  }
  // A failed gate is a modelling error, not an opinion: the calculation is not recorded until the path is revised.
  const failed = (result.gates ?? []).filter(g => g.status === "fail");
  if (failed.length) return `Not accepted (gates):\n  ${failed.map(g => `${g.key}: ${g.detail}`).join("\n  ")}\nRevise (longer horizon, build capex that ends, a normalized terminal margin, a lower terminal growth, inputs equal to the facts) and call ${calculatorTool} again.`;
  const valuationBridge = computeValuationBridge(state.input.priorPublication ?? null, request, result);
  if (valuationBridge) result = { ...result, valuationBridge };
  // Each assumption against the company's own history: outside it needs the scenario to say why this time is different.
  const placements: string[] = [];
  if (args.modelType === "fcff") {
    for (const key of SCENARIO_KEYS) {
      const path = args.scenarios[key].drivers;
      if (path.modelType !== "fcff") continue;
      const avg = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
      const yearly = result.scenarios[key].result.yearly;
      const realizedGrowth = path.segments?.length && yearly.length
        ? yearly.map((row, idx) => {
          const prev = idx === 0 ? path.revenue0 : yearly[idx - 1]!.revenue;
          return prev && prev > 0 && row.revenue != null ? row.revenue / prev - 1 : path.path.revenueGrowth[idx] ?? 0;
        })
        : path.path.revenueGrowth;
      const realizedMargin = path.segments?.length && result.scenarios[key].result.segments?.length
        ? yearly.map((row, idx) => {
          const segEbit = result.scenarios[key].result.segments!.reduce((sum, seg) => sum + (seg.yearly[idx]?.operatingIncome ?? 0), 0);
          const unalloc = path.unallocatedEbit?.[idx] ?? 0;
          return row.revenue && row.revenue > 0 ? (segEbit + unalloc) / row.revenue : path.path.operatingMargin[idx] ?? 0;
        })
        : path.path.operatingMargin;
      for (const [factor, val] of [["revenueGrowth", avg(realizedGrowth)], ["operatingMargin", avg(realizedMargin)]] as const) {
        const distribution = state.input.distributions.find(x => x.factor === factor);
        if (!distribution) continue;
        const rank = percentileRank(distribution, val);
        placements.push(`${key} ${factor} ${pct(val)} sits at the ${Math.round(rank * 100)}th percentile of ${distribution.periods.length} years (${pct(distribution.min)}–${pct(distribution.max)})`);
        if (outsideHistory(distribution, val)) gaps.push({ code: "assumption_out_of_history_range", field: `${key}.${factor}`, message: `${key} ${factor} ${pct(val)} is outside the company's history (${pct(distribution.min)} to ${pct(distribution.max)}); the narrative must say why this time differs.`, evidenceIds: args.scenarios[key].evidenceIds });
      }
    }
  }
  const terminalShare = result.scenarios.base.result.terminalShare;
  gaps.push(...gateGaps(result.gates ?? []));
  if (result.fairValueRange?.status === "available") for (const key of ["lower", "upper"] as const) gaps.push(...gateGaps(result.fairValueRange[key].gates.filter(g => !REPORT_LEVEL_GATES.has(g.key))).map(g => ({ ...g, field: `normal.${key}.${g.field}` })));
  state.calc = { request, result };
  state.modelGaps = gaps;
  state.insufficient = null;
  const r = result.range;
  const line = (k: "bear" | "base" | "bull") => { const s = result.scenarios[k]; return `${k}: DCF ${s.result.perShare.toFixed(2)}, weighted ${s.valuation ? s.valuation.perShare.toFixed(2) : "n/a"} per share, p=${pct(args.scenarioProbabilities[k].probability)}` + (s.result.terminalShare != null ? ` (terminal ${pct(s.result.terminalShare)})` : ""); };
  const ms = result.managementScenario ?? null;
  const ceilings = dimensionCeilings({ marginOfSafety: r.marginOfSafety, downsideCoverage: r.downsideCoverage, bearProbability: args.scenarioProbabilities.bear.probability, terminalShare, hasIndependentConsensus: !!consensus, impliedGap: result.implied?.gap ?? null, impliedGapThreshold: impliedThreshold(state), goingConcernUnresolved: goingConcernOf(state) === "unresolved" });
  const methods = (result.methods ?? []).map(m => `${m.method} (weight ${pct(m.weight)}): ${m.base != null ? `${m.low!.toFixed(2)} / ${m.base.toFixed(2)} / ${m.high!.toFixed(2)}` : `not applied — ${m.notes[0] ?? "n/a"}`}`);
  const flagged = (result.gates ?? []).filter(g => g.status !== "pass");
  const baseRes = result.scenarios.base.result;
  const segmentLine = baseRes.segments?.length
    ? `base segments: ${baseRes.segments.map(seg => {
      const endRow = seg.yearly.at(-1);
      return `${seg.name} (${money(seg.revenue0)} → ${endRow ? money(endRow.revenue) : "n/a"}, end rev share ${pct(seg.revenueShareEnd)}, end EBIT share ${pct(seg.ebitShareEnd)}, end OPM ${endRow ? pct(endRow.operatingMargin) : "n/a"})`;
    }).join("; ")}${baseRes.sotpPerShare != null ? `; SOTP adjustment ${baseRes.sotpPerShare >= 0 ? "+" : ""}${baseRes.sotpPerShare.toFixed(2)}/sh` : ""}${baseRes.terminalEconomicShares != null ? `; terminal economic shares ${money(baseRes.terminalEconomicShares)}` : ""}`
    : [baseRes.sotpPerShare != null ? `SOTP adjustment ${baseRes.sotpPerShare >= 0 ? "+" : ""}${baseRes.sotpPerShare.toFixed(2)}/sh` : "", baseRes.terminalEconomicShares != null ? `terminal economic shares ${money(baseRes.terminalEconomicShares)}` : ""].filter(Boolean).join("; ");
  const frontierLine = result.impliedFrontier?.length
    ? `2D market-implied frontier (margin shift → implied revenue CAGR): ${result.impliedFrontier.map(pt => `${pt.marginDeltaPp >= 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp (${pct(pt.operatingMargin)} OPM) → ${pct(pt.impliedRevenueGrowth)} (gap ${pt.gapToBase >= 0 ? "+" : ""}${pct(pt.gapToBase)}${pt.converged ? "" : ", NC"})`).join("; ")}`
    : "";
  const gridLine = result.sensitivityGrid ? formatSensitivityGridHighlights(result.sensitivityGrid) : "";
  const qs = result.peers?.qualitySpread;
  const qualitySpreadLine = qs
    ? `peer quality spread: subject TTM growth ${qs.subjectGrowth != null ? pct(qs.subjectGrowth) : "n/a"} vs peer median ${qs.peerMedianGrowth != null ? pct(qs.peerMedianGrowth) : "n/a"}; subject TTM operating margin ${qs.subjectMargin != null ? pct(qs.subjectMargin) : "n/a"} vs peer median ${qs.peerMedianMargin != null ? pct(qs.peerMedianMargin) : "n/a"}; subject CapEx/EBITDA ${qs.subjectCapexToEbitda != null ? pct(qs.subjectCapexToEbitda) : "n/a"} vs peer median ${qs.peerMedianCapexToEbitda != null ? pct(qs.peerMedianCapexToEbitda) : "n/a"}`
    : "";
  const bridgeLine = result.valuationBridge
    ? `valuation bridge vs prior (${result.valuationBridge.priorPeriodEnd}): ${result.valuationBridge.priorBase.toFixed(2)} → ${result.valuationBridge.currentBase.toFixed(2)} (${result.valuationBridge.totalDelta >= 0 ? "+" : ""}${result.valuationBridge.totalDelta.toFixed(2)}/sh); ${result.valuationBridge.steps.filter(s => Math.abs(s.deltaPerShare) >= 0.01).map(s => `${s.key} ${s.deltaPerShare >= 0 ? "+" : ""}${s.deltaPerShare.toFixed(2)}`).join(", ") || "no material deltas"}`
    : "";
  return [
    `Calculated (${result.modelType}, ${result.horizonYears} years, r = ${pct(value)} ${d.basis} from components; economic shares ${money(result.shares.economic)}).`,
    result.fairValueRange?.status === "available" ? `Normal fair-value range: ${result.fairValueRange.low.toFixed(2)} – ${result.fairValueRange.base.toFixed(2)} – ${result.fairValueRange.high.toFixed(2)} per share; independent normal operating paths, not stress endpoints or a price target. ${result.fairValueRange.rationale}` : `Normal fair-value range unavailable: ${result.fairValueRange?.status === "unavailable" ? result.fairValueRange.reason : "not assessed"}.`,
    SCENARIO_KEYS.map(line).join("\n"),
    segmentLine,
    ms ? `management (cited targets, computed by code): DCF ${ms.result.perShare.toFixed(2)}, weighted ${ms.valuation ? ms.valuation.perShare.toFixed(2) : "n/a"} per share, p=${pct(args.scenarioProbabilities.management.probability)}${ms.result.terminalShare != null ? ` (terminal ${pct(ms.result.terminalShare)})` : ""}; ${ms.anchors.filter(a => a.metric === "revenue").map(a => `FY${a.fiscalYear} revenue ${money(a.target)} in year ${a.year}`).join(", ")}` : "management scenario: none (no cited total-revenue target inside the horizon)",
    `range (method-weighted): ${r.low.toFixed(2)} – ${r.base.toFixed(2)} – ${r.high.toFixed(2)}; expected (probability-weighted over bear/base/management/bull): ${r.expected != null ? r.expected.toFixed(2) : "n/a"}; price ${r.price ?? "n/a"}; margin of safety on the base ${r.marginOfSafety != null ? pct(r.marginOfSafety) : "n/a"}; downside coverage ${r.downsideCoverage != null ? pct(r.downsideCoverage) : "n/a"}`,
    `methods on the base path (p25 / median / p75 of peers ${result.peers?.peers.join(", ") || "none"}): ${methods.join("; ")}${result.triangulation ? `; football field ${result.triangulation.low.toFixed(2)}–${result.triangulation.high.toFixed(2)}, base ${result.triangulation.base.toFixed(2)}` : ""}`,
    qualitySpreadLine,
    result.managementComparison ? `management comparison: ${result.managementComparison.rows.map(row => `year ${row.year} (FY${row.fiscalYear}) base ${money(row.base)} vs target ${money(row.target)} (${row.gap >= 0 ? "+" : ""}${(row.gap * 100).toFixed(0)}%)`).join("; ")}` : "",
    result.implied ? `market-implied constant revenue growth: ${pct(result.implied.implied)} vs base average ${pct(result.implied.baseAverage)} (gap ${pct(result.implied.gap)}${result.implied.converged ? "" : ", not converged"})` : "",
    frontierLine,
    gridLine,
    bridgeLine,
    `gates: ${(result.gates ?? []).length - flagged.length} pass${flagged.length ? `; ${flagged.map(g => `${g.key} ${g.status}: ${g.detail}`).join("; ")}` : ""}`,
    `sensitivities (base DCF): ${result.sensitivities.slice(0, 4).map(s => `${s.factor} ${s.step} → ${s.changePercent >= 0 ? "+" : ""}${s.changePercent.toFixed(1)}%`).join("; ")}`,
    placements.length ? `history: ${placements.join("; ")}` : "",
    `ceilings now in force: ${Object.entries(ceilings).map(([k, v]) => `${k} ≤ ${v}`).join(", ") || "none"}`,
    "Submit valuationSafety with submit_dimension, then finish_assumptions; or revise and calculate again.",
  ].filter(Boolean).join("\n");
}

/** What the calculator compares the model against: facts, an assumed uniform RPO timing reference, peers and history. */
function calcContext(state: ValuationState, args: CalcArgs, consensus: ConsensusTarget | null, consensusNote: ConsensusNote): CalcContext {
  const fact = (id: string) => state.input.facts.find(f => f.id === id)?.value ?? null;
  const base = args.scenarios.base.drivers;
  const years = base.modelType === "fcff" ? base.path.revenueGrowth.length : MIN_FORECAST_YEARS;
  const rpo = state.input.rpo;
  const anchor = rpo && base.modelType === "fcff" ? anchorOf({ asOf: rpo.asOf, total: Number(rpo.total), buckets: rpo.buckets.map(b => ({ start: b.start, months: b.months, share: b.share == null ? null : Number(b.share) })) }, years, base.revenue0) : null;
  return {
    facts: state.input.facts.map(f => ({ id: f.id, value: f.value, unit: f.unit })), riskFree: state.riskFree?.value ?? null, anchor, peers: enrichedPeerMultiples(state), consensus, consensusNote, multipleHistory: state.multipleHistory,
    trailing: { ebitda: fact("ebitda_ttm"), da: fact("da_ttm"), interestExpense: fact("interest_expense_ttm") }, forwardYears: args.forwardYears, methodWeights: args.methodWeights, lifecycle: state.input.lifecycle,
    management: state.input.management, periodEnd: state.input.financialPeriodEnd, scenarioProbabilities: args.scenarioProbabilities,
    managementComparison: args.managementComparison ? { rationale: args.managementComparison.explanation, evidenceIds: args.managementComparison.evidenceIds } : null,
    macroPack: state.macroPack ?? null,
  };
}

const REPORT_LEVEL_GATES = new Set(["consensus_unavailable", "consensus_divergence", "lease_classification", "method_unavailable", "method_zero_weight", "peers_unavailable", "build_phase_multiple_distortion"]);
const GATE_GAP: Partial<Record<string, ValuationGap["code"]>> = { terminal_share: "tv_share_high", terminal_growth: "terminal_growth_high", cited_inputs: "cited_input_mismatch", rpo_floor: "rpo_floor_breached", implied_multiple_vs_history: "implied_multiple_outside_history", method_dispersion: "method_dispersion", consensus_divergence: "consensus_divergence", consensus_unavailable: "unverified_consensus", non_negative_scenarios: "negative_scenario", lease_classification: "missing_inputs", management_targets: "management_target_gap", method_unavailable: "method_unavailable", method_zero_weight: "method_zero_weight", build_phase_multiple_distortion: "build_phase_multiple_distortion" };
/** Flagged gates as gaps the report carries; a passing gate leaves nothing behind. */
function gateGaps(gates: SanityGate[]): ValuationGap[] {
  return gates.flatMap(g => g.status === "pass" || !GATE_GAP[g.key] ? [] : [{ code: GATE_GAP[g.key]!, field: g.key, message: g.detail, evidenceIds: [] }]);
}

/** The interquartile range of revenue growth, as the spec's threshold for a quantified expectations gap. */
export function impliedThreshold(state: ValuationState): number | null {
  const d = state.input.distributions.find(x => x.factor === "revenueGrowth");
  return d ? Math.max(d.p75 - d.p25, 0.01) : null;
}

function formatBusinessGuideOverview(guide: BusinessMapDirectory): string {
  const lines: string[] = [
    `Business Guide (${guide.ticker}, period ${guide.periodEnd}, version ${guide.publicationVersion}, currency ${guide.currency})`,
    `Overview: ${guide.overview}`,
  ];
  if (guide.totalRevenue != null || guide.totalOperatingIncome != null) {
    lines.push(`Consolidated totals: revenue ${guide.totalRevenue != null ? money(guide.totalRevenue) : "n/a"}, operating income ${guide.totalOperatingIncome != null ? money(guide.totalOperatingIncome) : "n/a"}`);
  }
  if (guide.companyOutlook) {
    const o = guide.companyOutlook;
    lines.push(
      `Company outlook (${o.signal} / ${o.signalLabel}): ${o.verdict}`,
      ...(o.marketImpliedView ? [`Market-implied view: ${o.marketImpliedView}`] : []),
      ...(o.variantPerception ? [`Variant perception: ${o.variantPerception}`] : []),
      ...(o.whatChanged?.length ? [`What changed: ${o.whatChanged.join(" | ")}`] : []),
      `Key drivers: ${o.keyDrivers.join(" | ")}`,
      `Key risks: ${o.keyRisks.join(" | ")}`,
      `Watch items: ${o.watchItems.join(" | ")}`,
    );
  }
  lines.push("Segments (businessId | title | revenue & share | YoY/QoQ | EBIT & OPM & YoY pts | +100bps annual EBIT | role | momentum | outlook):");
  for (const b of guide.businesses) {
    const rev = b.revenue != null ? `${money(b.revenue)}${b.revenueSharePct != null ? ` (${b.revenueSharePct.toFixed(1)}%)` : ""}` : "n/a";
    const growth = `${b.yoyGrowthPct != null ? `YoY ${b.yoyGrowthPct >= 0 ? "+" : ""}${b.yoyGrowthPct.toFixed(1)}%` : "YoY n/a"}${b.qoqGrowthPct != null ? `, QoQ ${b.qoqGrowthPct >= 0 ? "+" : ""}${b.qoqGrowthPct.toFixed(1)}%` : ""}`;
    const ebit = `${b.operatingIncome != null ? money(b.operatingIncome) : "n/a"}${b.operatingIncomeSharePct != null ? ` (${b.operatingIncomeSharePct.toFixed(1)}% share)` : ""}, OPM ${b.operatingMarginPct != null ? `${b.operatingMarginPct.toFixed(1)}%` : "n/a"}${b.operatingMarginYoyPts != null ? ` (${b.operatingMarginYoyPts >= 0 ? "+" : ""}${b.operatingMarginYoyPts.toFixed(1)}pp YoY)` : ""}`;
    const sens = b.margin100bpsAnnualEbitImpact != null ? `${money(b.margin100bpsAnnualEbitImpact)}` : "n/a";
    const role = b.investmentRole ?? "n/a";
    const mom = b.momentumSignal ? `${b.momentumSignal}${b.momentumLabel ? ` (${b.momentumLabel})` : ""}` : "n/a";
    const out = b.outlookSignal ? `${b.outlookSignal}${b.outlookHeadline ? `: ${b.outlookHeadline}` : b.outlookLabel ? ` (${b.outlookLabel})` : ""}` : "n/a";
    lines.push(`- ${b.businessId} | ${b.title} | ${rev} | ${growth} | ${ebit} | +100bps=${sens} | role=${role} | momentum=${mom} | outlook=${out}`);
    lines.push(`  summary: ${b.summary}${b.bookmarks.length ? ` | sections: ${b.bookmarks.map(m => `${m.anchor} (${m.title})`).join(", ")}` : ""}`);
  }
  return lines.join("\n").slice(0, 9000);
}

function collectNodeHrefs(node: HtmlNode, out: Set<string>): void {
  if (node.type !== "element") return;
  if (node.tag === "a") {
    const href = node.attrs.find(([k]) => k === "href")?.[1];
    if (href) out.add(href);
  }
  for (const child of node.children) collectNodeHrefs(child, out);
}

function guideSourceKind(source: BusinessMapDocument["sources"][number] | undefined): { kind: "sec" | "web"; form: string } {
  if (!source) return { kind: "web", form: "business_guide" };
  if (source.category === "sec") return { kind: "sec", form: "filing" };
  if (source.category === "transcript") return { kind: "sec", form: "transcript" };
  if (!source.category && /\b(?:10-[KQ]|20-F|40-F|8-K|6-K)\b/i.test(`${source.title} ${source.locator}`)) {
    return { kind: "sec", form: "filing" };
  }
  return { kind: "web", form: source.category ?? "web" };
}

function extractBusinessGuideSections(
  doc: BusinessMapDocument,
  bookmarks: ReadonlyArray<{ anchor: string; title: string }>,
): Array<{ anchor: string; title: string; text: string; source: BusinessMapDocument["sources"][number] | undefined }> {
  const parsed = parseHtml(doc.html);
  const byId = new Map<string, HtmlNode>();
  const sectionNodes: Array<{ id: string; node: HtmlNode }> = [];
  const visit = (node: HtmlNode) => {
    if (node.type !== "element") return;
    const id = node.attrs.find(([k]) => k === "id")?.[1];
    if (id && id !== "sources") {
      byId.set(id, node);
      if (node.tag === "section") sectionNodes.push({ id, node });
    }
    for (const child of node.children) visit(child);
  };
  parsed.nodes.forEach(visit);

  const sourceByUrl = new Map(doc.sources.map(s => [s.url, s]));
  const pickSource = (node: HtmlNode) => {
    const hrefs = new Set<string>();
    collectNodeHrefs(node, hrefs);
    const matched = [...hrefs].map(url => sourceByUrl.get(url)).filter((s): s is BusinessMapDocument["sources"][number] => !!s);
    return matched.find(s => guideSourceKind(s).kind === "sec") ?? matched[0] ?? doc.sources[0];
  };

  const ordered = bookmarks.length
    ? bookmarks.flatMap(b => {
      const node = byId.get(b.anchor);
      return node ? [{ anchor: b.anchor, title: b.title, node }] : [];
    })
    : sectionNodes.map(s => ({ anchor: s.id, title: s.id, node: s.node }));

  const passages: Array<{ anchor: string; title: string; text: string; source: BusinessMapDocument["sources"][number] | undefined }> = [];
  for (const item of ordered) {
    const text = nodeText([item.node]).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (text.length < 20) continue;
    passages.push({ anchor: item.anchor, title: item.title, text: text.slice(0, READ_CHARS), source: pickSource(item.node) });
  }
  if (!passages.length) {
    const fallback = blockText(doc.html).slice(0, READ_CHARS);
    if (fallback.length >= 20) passages.push({ anchor: "full", title: doc.documentId, text: fallback, source: doc.sources[0] });
  }
  return passages;
}

export function valuationTools(env: AnalysisEnv): AnyTool<ValuationState>[] {
  const db = env.DB!;
  const search = researchSearchConfigured(env) ? researchSearch(env) : null;
  return [
    tool({ name: "list_snapshot_sources", description: "The only original documents available at this historical cutoff. Read them with read_snapshot_source; find offsets with find_snapshot_passages.", parameters: z.object({}), concurrencySafe: true,
      execute: (_args, ctx) => (ctx.state.frozenSources ?? []).map(s => `${s.sourceId} | ${s.title} | published ${s.publishedAt} | ${s.text.length} characters`).join("\n"), observe: (_a, v) => v }),
    tool({ name: "find_snapshot_passages", description: "Find original text in the frozen documents; returns offsets for read_snapshot_source.", parameters: z.object({ terms: z.array(z.string().min(2).max(80)).min(1).max(6) }), concurrencySafe: true,
      execute: ({ terms }, ctx) => {
        if (ctx.state.used.finds >= RESEARCH_BUDGET.finds) throw new Error("No finds left; read the frozen sources.");
        ctx.state.used.finds++;
        return (ctx.state.frozenSources ?? []).flatMap(s => terms.flatMap(term => {
          const offset = s.text.toLowerCase().indexOf(term.toLowerCase());
          return offset < 0 ? [] : [`${s.sourceId} offset ${Math.max(0, offset - 200)}: ${s.text.slice(Math.max(0, offset - 100), offset + 300)}`];
        })).slice(0, 12).join("\n") || "No matching passage in the frozen sources.";
      }, observe: (_a, v) => v }),
    tool({ name: "read_snapshot_source", description: "Read original text from one frozen source and register evidence. Only evidence actually read may support a judgement.", parameters: z.object({ sourceId: z.string(), offset: z.number().int().min(0), length: z.number().int().min(100).max(READ_CHARS) }),
      execute: async ({ sourceId, offset, length }, ctx) => {
        if (ctx.state.used.reads >= RESEARCH_BUDGET.reads) throw new Error("No original-text reads left.");
        const source = ctx.state.frozenSources?.find(s => s.sourceId === sourceId);
        if (!source || offset >= source.text.length) throw new Error("Unknown frozen source or offset.");
        ctx.state.used.reads++;
        const text = source.text.slice(offset, offset + length);
        const id = await registerEvidence(ctx.state, { documentId: source.sourceId, passageId: `${source.sourceId}:${offset}`, title: source.title, form: source.form, filedAt: source.publishedAt, url: source.url, path: ["Frozen original", `offset ${offset}`], text, table: null }, source.kind, source.publishedAt);
        return `[${id}] ${source.title}\n${text}`;
      }, observe: (_a, v) => v }),
    tool({ name: "read_valuation_evidence", description: "Re-read full registered evidence excerpts by e... IDs. read_financials takes financial fact IDs, not evidence IDs.", parameters: z.object({ evidenceIds: ids(8, 1) }), concurrencySafe: true,
      execute: ({ evidenceIds }, ctx) => evidenceIds.map(id => {
        const source = ctx.state.evidence.get(id);
        return source ? `[${id}] ${source.title} (${source.publishedAt ?? "undated"})\n${source.excerpt}` : `Unknown registered evidence ${id}.`;
      }).join("\n\n"), observe: (_a, v) => v }),
    tool({ name: "read_financials", description: "The validated financial facts (ids, values, periods). Pass ids to read some, none to read all.", parameters: z.object({ ids: z.array(z.string()).max(40).optional() }), concurrencySafe: true,
      execute: ({ ids }, ctx) => { const facts = ctx.state.input.facts.filter(f => !ids?.length || ids.includes(f.id)); return facts.length ? facts.map(factLine).join("\n") : "No such facts."; }, observe: (_a, v) => v }),
    tool({ name: "list_filings", description: "The filing accessions this run may read, newest first. Read only their fixed prepared materials.", parameters: z.object({}), concurrencySafe: true,
      execute: (_a, ctx) => JSON.stringify(ctx.state.input.documents.map(d => ({ accession: d.accession, form: d.form, filedAt: d.filedAt, reportDate: d.reportDate }))), observe: (_a, value) => value }),
    ...materialTools<ValuationState>({ env, ticker: state => state.input.ticker, pins: state => state.materialRefs ??= {}, register: (state, passage) => registerEvidence(state, passage, "sec", null) })
      .filter(material => material.name !== "list_filings")
      .map(material => ({ ...material, execute: async (args: Record<string, unknown>, ctx: ToolContext<ValuationState>) => {
        const accession = typeof args.accession === "string" ? args.accession : ctx.state.input.documents[0]?.accession;
        if (!accession || !ctx.state.input.documents.some(d => d.accession === accession)) throw new Error("Choose an accession from this run's list_filings.");
        const budget = material.name === "find_filing_tables" || material.name === "search_filing_markdown" ? "finds" : "reads";
        if (ctx.state.used[budget] >= RESEARCH_BUDGET[budget]) throw new Error(`No filing ${budget} left; use the evidence already read.`);
        ctx.state.used[budget]++;
        return material.execute({ ...args, accession }, ctx);
      } })),
    tool({ name: "read_transcript", description: "Read an earnings call around focus terms. The excerpt becomes evidence.", parameters: z.object({ transcriptId: z.string().max(80), focus: z.array(z.string().max(60)).min(1).max(8) }),
      execute: async (args, ctx) => {
        if (ctx.state.used.transcripts >= RESEARCH_BUDGET.transcripts) throw new Error("no transcript reads left");
        const meta = ctx.state.input.transcripts.find(t => t.id === args.transcriptId);
        if (!meta) throw new Error("that transcriptId is not among this run's calls");
        ctx.state.used.transcripts++;
        const text = await ctx.stage("transcript", async () => {
          const rows = await readyTranscripts(db, ctx.state.input.ticker, "1900-01-01");
          const row = rows.find(r => r.id === args.transcriptId);
          if (!row) return null;
          const lower = row.content.toLowerCase(), terms = args.focus.map(f => f.toLowerCase());
          const spots = terms.flatMap(t => { const i = lower.indexOf(t); return i >= 0 ? [i] : []; }).sort((a, b) => a - b).slice(0, 4);
          const pieces = (spots.length ? spots : [0]).map(i => row.content.slice(Math.max(0, i - 400), i + 1100));
          return pieces.join("\n…\n").slice(0, READ_CHARS);
        });
        if (!text) throw new Error("the call could not be read");
        const id = await registerEvidence(ctx.state, { passageId: `transcript:${meta.id}`, documentId: `transcript:${meta.id}`, title: meta.title, form: "transcript", filedAt: meta.filedAt, url: meta.sourceUrl, path: ["earnings call", `FY${meta.fiscalYear} Q${meta.fiscalQuarter}`], text, table: null }, "sec", meta.filedAt);
        return `[${id}] ${meta.title}\n${text}`;
      }, observe: (_a, v) => v }),
    // The layers below (docs/spontra-architecture-upgrade.md, U4): cross-agent business guide, analytical memory,
    // living earnings stream, published filing reports, and business breakdown.
    tool({ name: "read_business_guide", description: "Read Spontra's published Business Guide. Without businessId: returns companyOutlook plus the full segment P&L, margin, +100bps EBIT sensitivity, role, and momentum table and registers an overview evidence passage. With businessId: loads the segment's BusinessMapDocument and registers anchored passages as [e...] evidence. Always verify key figures, accounting notes, leases, debt, and share counts against primary SEC filings.", parameters: z.object({ businessId: z.string().max(128).optional() }),
      execute: async ({ businessId }, ctx) => {
        const guide = ctx.state.input.businessGuide;
        if (!guide?.businesses?.length) return "No published business guide is available for this company.";
        if (!businessId) {
          const text = formatBusinessGuideOverview(guide);
          const id = await registerEvidence(ctx.state, {
            passageId: `guide:${guide.ticker}:${guide.publicationVersion}:overview`,
            documentId: `guide:${guide.ticker}:${guide.publicationVersion}`,
            title: `Business Guide Overview (${guide.periodEnd})`,
            form: "business_guide",
            filedAt: guide.periodEnd,
            url: "",
            path: ["business guide", "overview"],
            text,
            table: null,
          }, "web", guide.periodEnd, text);
          return `[${id}] ${text}\n\nCall read_business_guide({ businessId }) for segment deep-dive passages, and verify primary financial figures, commitments, leases, and share counts in SEC filings.`;
        }
        const entry = guide.businesses.find(b => b.businessId === businessId)
          ?? guide.businesses.find(b => b.businessId.toLowerCase() === businessId.toLowerCase() || b.title.toLowerCase() === businessId.toLowerCase());
        if (!entry) {
          return `Unknown businessId "${businessId}". Available businessIds: ${guide.businesses.map(b => `${b.businessId} (${b.title})`).join(", ")}.`;
        }
        const doc = await ctx.stage("business-guide", () => readBusinessMapDocument(db, ctx.state.input.ticker, guide.publicationVersion, entry.documentId));
        if (!doc) return `Business guide document for ${entry.businessId} (${entry.title}) is unavailable.`;
        const sections = extractBusinessGuideSections(doc, entry.bookmarks);
        if (!sections.length) return `Business guide document for ${entry.businessId} (${entry.title}) had no readable passages.`;
        const out: string[] = [`Business Guide — ${entry.title} (${entry.businessId}, period ${guide.periodEnd})`];
        for (const section of sections.slice(0, 8)) {
          const { kind, form } = guideSourceKind(section.source);
          const id = await registerEvidence(ctx.state, {
            passageId: `guide:${doc.documentId}:${section.anchor}`,
            documentId: `guide:${guide.ticker}:${guide.publicationVersion}:${doc.documentId}`,
            title: section.source ? `${entry.title}: ${section.title} (${section.source.title})` : `${entry.title}: ${section.title}`,
            form,
            filedAt: section.source?.date ?? guide.periodEnd,
            url: section.source?.url ?? "",
            path: ["business guide", entry.title, section.title],
            text: section.text,
            table: null,
          }, kind, section.source?.date ?? guide.periodEnd, section.text);
          out.push(`[${id}] (${kind}${section.source?.locator ? ` · ${section.source.locator}` : ""}) ${section.title}\n${section.text}`);
        }
        out.push("Note: verify material quantitative assumptions and footnote disclosures directly in primary SEC filings when needed.");
        return out.join("\n\n").slice(0, 12_000);
      }, observe: (_a, v) => v }),
    tool({ name: "read_company_memory", description: "Read active and provisional cross-filing analytical memory items for this issuer together with prior valuation postmortem calibration takeaways.", parameters: z.object({}), concurrencySafe: true,
      execute: (_args, ctx) => {
        const items = ctx.state.input.memoryItems ?? [];
        const postmortem = ctx.state.input.postmortem ?? [];
        if (!items.length && !postmortem.length) return "No active company memory items or prior valuation postmortem entries are recorded.";
        const out: string[] = [];
        if (items.length) {
          out.push(`Active & provisional analytical memory (${items.length}):`);
          for (const item of items) {
            const meta = [item.memoryType, item.horizon ? `horizon: ${item.horizon}` : null, `updated ${item.updatedAt.slice(0, 10)}`].filter(Boolean).join(" · ");
            const checks = [item.nextTest ? `next test: ${item.nextTest}` : null, item.falsifier ? `falsifier: ${item.falsifier}` : null].filter(Boolean).join(" | ");
            out.push(`- [${item.topicKey}] (${meta}) ${item.statement}${checks ? `\n  ${checks}` : ""}`);
          }
        }
        if (postmortem.length) {
          out.push(`Prior valuation postmortem calibration (${postmortem.length}):`);
          for (const entry of postmortem) {
            const errStr = entry.metric === "operating_margin"
              ? `${entry.error >= 0 ? "+" : ""}${(entry.error * 100).toFixed(1)}pp`
              : `${entry.error >= 0 ? "+" : ""}${(entry.error * 100).toFixed(1)}%`;
            const predStr = entry.metric === "operating_margin" ? pct(entry.predicted) : money(entry.predicted);
            const actStr = entry.metric === "operating_margin" ? pct(entry.actual) : money(entry.actual);
            out.push(`- ${entry.metric} (${entry.priorPeriodEnd} → ${entry.realizedPeriodEnd}): predicted ${predStr} vs actual ${actStr} (${errStr}) — ${entry.takeaway}`);
          }
        }
        out.push("Note: memory items and postmortem lessons guide what to test and calibrate, not standalone SEC citations; verify factual claims in primary filings.");
        return out.join("\n").slice(0, 10_000);
      }, observe: (_a, v) => v }),
    tool({ name: "read_earnings_stream", description: "Read the issuer's Living Topic merged earnings and corporate event stream summaries.", parameters: z.object({}), concurrencySafe: true,
      execute: (_args, ctx) => {
        const stream = ctx.state.input.earningsStream ?? [];
        if (!stream.length) return "No merged earnings or event stream entries are available.";
        const lines = [`Living Topic earnings & event stream (${stream.length} recent items):`];
        for (const item of stream) {
          lines.push(`- [${item.isEarnings ? "Earnings" : "Event"}] ${item.accession} | filed ${item.filingDate}${item.reportDate ? ` (period ${item.reportDate})` : ""}: ${item.headline || "(no headline)"}`);
          for (const h of item.highlights) lines.push(`  • ${h}`);
        }
        lines.push("Read full published articles with read_published_filing_report and verify primary disclosures with read_filing_markdown / read_filing_table.");
        return lines.join("\n").slice(0, 9000);
      }, observe: (_a, v) => v }),
    tool({ name: "read_published_filing_report", description: "Read the published filing article for an accession listed in your input. It includes the analyst's investment and valuation implications. Verify any assumption you adopt against the underlying disclosure.", parameters: z.object({ accession: z.string() }),
      execute: async ({ accession }, ctx) => {
        const edition = ctx.state.input.filingReports?.find(report => report.accession === accession);
        if (!edition) throw new Error("Choose an accession from the published filing reports in your input.");
        return ctx.stage("published-filing-report", async () => {
          const stored = await readArtifactVersion(env, edition.id, edition.version);
          if (!stored) throw new Error("The published filing report is unavailable.");
          const impact = await readFilingImpact(env, edition.id, edition.version, stored.hash);
          const article = stored.document.blocks.map(block => blockText(block.html)).join("\n\n");
          return JSON.stringify({ accession, version: edition.version, article, investmentChains: impact?.chains });
        });
      }, observe: (_a, value) => value }),
    tool({ name: "read_business_tree", description: "The company's business breakdown: each disclosed business, its lines and products and how they earn money, each anchored by a passage from a researched page or filing. A business's anchors become evidence [e…].", parameters: z.object({ business: z.string().max(120).optional() }),
      execute: async (args, ctx) => {
        const tree = await ctx.stage("tree", async () => (await new D1CacheStore(db).getCache<BusinessTree>(businessTreeCacheKey(ctx.state.input.ticker)).catch(() => null))?.payload ?? null);
        if (!tree?.branches?.length) return "No business breakdown is published.";
        const branches = args.business ? tree.branches.filter(b => b.name.toLowerCase().includes(args.business!.toLowerCase())) : tree.branches;
        if (!args.business) return tree.branches.map(b => `${b.name}: ${b.children.map(c => c.name).join(", ") || "no lines"}${b.summary ? ` — ${b.summary.text}` : ""}`).join("\n");
        const out: string[] = [];
        const walk = async (node: BusinessTree["branches"][number]["children"][number], depth: number): Promise<void> => {
          const source = tree.sources.find(x => node.anchor?.sourceIds.includes(x.id));
          const id = node.anchor && source ? await registerEvidence(ctx.state, { passageId: `tree:${tree.ticker}:${node.id}`, documentId: `tree:${tree.ticker}`, title: source.title, form: source.kind === "sec" ? "filing" : "web", filedAt: source.publishedAt ?? tree.generatedAt.slice(0, 10), url: source.url, path: ["business breakdown", node.name], text: node.anchor.text, table: null }, source.kind, source.publishedAt, node.anchor.text) : null;
          out.push(`${"  ".repeat(depth)}${node.name}${node.gloss ? ` (${node.gloss})` : ""}${node.revenue.length ? ` · ${node.revenue.map(r => r.label).join(", ")}` : ""}${id ? ` [${id}]` : ""}${node.summary ? ` — ${node.summary.text}` : ""}`);
          for (const child of node.children) await walk(child, depth + 1);
        };
        for (const b of branches.slice(0, 3)) { out.push(`${b.name}${b.summary ? ` — ${b.summary.text}` : ""}`); for (const n of b.children) await walk(n, 1); }
        return out.join("\n").slice(0, 9000) || "No such business.";
      }, observe: (_a, v) => v }),
    tool({ name: "search_evidence", description: "Register native search results as source IDs for page reads.", parameters: nativeSearchSchema,
      nativeSearch: { remaining: state => RESEARCH_BUDGET.searches - state.used.searches, excluded: EXCLUDED_HOSTS },
      execute: async ({ query, hits, error }, ctx) => {
        ctx.state.used.searches++;
        if (error) return error;
        const endDate = ctx.state.researchAsOf.slice(0, 10), startDate = `${Number(endDate.slice(0, 4)) - 1}${endDate.slice(4)}`;
        const found = datedHits(hits, startDate, endDate).slice(0, 6);
        for (const h of found) if (!ctx.state.hits.some(x => x.url === h.url)) ctx.state.hits.push(h);
        return found.map(h => `[h${ctx.state.hits.findIndex(x => x.url === h.url) + 1}] ${h.title.slice(0, 160)} (${hostOf(h.url)} · ${h.publishedAt?.slice(0, 10) ?? "undated"})\n${untrusted(hostOf(h.url), h.snippet.replace(/\s+/g, " ").slice(0, 240))}`).join("\n") || `Search "${query}" returned nothing; a snippet is never evidence, only a read page is.`;
      }, observe: (_a, v) => v }),
    tool({ name: "read_web_evidence", description: "Read one page from this run's search hits by hit id (h2). The excerpt becomes evidence.", parameters: z.object({ hit: z.string().regex(/^h\d{1,2}$/), focus: z.array(z.string().max(60)).max(8).optional() }),
      execute: async ({ hit, focus }, ctx) => {
        if (!search) throw new Error("web reading is not configured");
        if (ctx.state.used.webReads >= RESEARCH_BUDGET.webReads) throw new Error("no web reads left");
        const target = ctx.state.hits[Number(hit.slice(1)) - 1];
        if (!target) throw new Error("read_web_evidence needs a hit id from this run's searches");
        ctx.state.used.webReads++;
        const read = await ctx.stage("web", () => readWebPage(env, ctx.state.input.ticker, target, (focus ?? []).map(f => f.toLowerCase()), ctx.state.now, url => search.fetchContent({ url, depth: "advanced" }, { scope: `spontra:valuation:${ctx.state.input.ticker}`, maxAgeMs: PAGE_CACHE_MS }).then(r => ({ text: r.data.text }))));
        if (!read) throw new Error(`${hostOf(target.url)} could not be read (unreadable_source)`);
        const id = await registerEvidence(ctx.state, read.passage, "web", read.record.publishedAt);
        return `[${id}] ${read.record.title} (${hostOf(target.url)} · ${read.record.publishedAt ?? "undated"})\n${untrusted(hostOf(target.url), read.passage.text.slice(0, 3000))}`;
      }, observe: (_a, v) => v }),
    tool({ name: "submit_dimension", description: "Record one dimension's score (0–10 in 0.5 steps, or null with a gap), confidence, rationale and evidence ids. For financialResilience, include goingConcern: unresolved for current substantial doubt not alleviated by completed mitigation, resolved only when disclosure explicitly establishes alleviation, unknown when evidence is insufficient. Explain the classification and quote registered evidence verbatim; also cite those ids in the dimension. Unresolved risk caps the score at 7.5.", parameters: dimensionSchema,
      execute: (value, ctx) => submitDimension(ctx.state, value, ctx.state.researchDone ? ["valuationSafety"] : ["businessQuality", "growthExecution", "financialResilience", "mispricingCatalysts"]), observe: (_a, v) => v }),
    tool({ name: "finish_research", description: "End the research phase once businessQuality, growthExecution, financialResilience and mispricingCatalysts are each submitted.", parameters: z.object({}),
      execute: (_a, ctx) => {
        const missing = (["businessQuality", "growthExecution", "financialResilience", "mispricingCatalysts"] as const).filter(k => !ctx.state.dimensions.has(k));
        if (missing.length) throw new Error(`submit ${missing.join(", ")} first (score null with a gap is allowed)`);
        ctx.state.researchDone = true; return "Research recorded.";
      }, observe: (_a, v) => v }),
    tool({ name: "configure_valuation", description: "Record the shared model, sourced discount-rate components, shares, bridge, method weights, scenario probabilities, management comparison, consensus and fair-value availability. Do not send scenarios or normal-case paths here; submit each case with its set_*_case tool. Every common field is required. Editing configuration invalidates the prior calculation, safety score, review, report and forecast; a changed model type clears all cases.", parameters: commonValuationSchema, strict: false,
      execute: (args, ctx) => configureValuation(ctx.state, args), observe: (_a, v) => v }),
    ...VALUATION_CASE_KEYS.map(key => tool({ name: VALUATION_CASE_TOOLS[key], description: `Record only the ${key} case's narrative, drivers (for multi-segment fcff, optionally include segments, unallocatedEbit, sotpAdjustments, sharePath and interestPath), evidence, triggers, invalidation and revenue/margin/capex assumptions. Use the configured model and submit the complete case; do not include common parameters or other cases. Editing this case invalidates the previous calculation and all dependent judgements.`, parameters: scenarioSchema, strict: false,
      execute: (args, ctx) => setValuationCase(ctx.state, key, args), observe: (_a, v) => v })),
    tool({ name: "calculate_prepared_valuation", description: "Calculate the recorded common configuration and cases without repeating their arguments. Every per-share value it returns is 12 months forward: the present value rolled at the discount rate. Requires bear/base/bull, and lower/upper only when the normal fair-value basis is available. Uses the original calculator and evidence checks unchanged; missing or invalid inputs must be corrected with configure_valuation or the individual set_*_case tool.", parameters: z.object({}), timeoutMs: 20_000,
      execute: (_args, ctx) => calculatePreparedValuation(ctx.state), observe: (_a, v) => v }),
    tool({ name: "calculate_valuation", description: `Run the calculator: one model, three coherent scenarios sharing one discount rate built from sourced components, a ${MIN_FORECAST_YEARS}–${MAX_FORECAST_YEARS} year path (fcff uses either salesToCapital with optional buildCapex, or capitalPlan with explicit capex, depreciation and workingCapitalChange arrays of the same length; never both. With capitalPlan, net reinvestment is capex minus depreciation plus workingCapitalChange; EBITDA uses that year's depreciation. terminalOperatingMargin is optional), the judged method weights (sum 1) and scenario probabilities for bear/base/management/bull (sum 1), the management-target comparison and the consensus (or why none). bridge.leaseTreatment is operating_expense: operating rent stays in EBIT/FCFF; deduct finance_leases only, plus debt and other evidenced senior claims. Missing lease classification means the normal fair-value range is unavailable, never an assumed zero. Every field is required; a missing one is a schema error. Returns each scenario's DCF and method-weighted value, the management scenario, the expected value, the cross-check, gates, the market-implied path and gaps; a failed gate is not recorded.`, parameters: calcSchema, strict: false, timeoutMs: 20_000,
      execute: (args, ctx) => runCalculation(ctx.state, args), observe: (_a, v) => v }),
    tool({ name: "declare_model_insufficient", description: "State that no model can be computed from the registered facts and say which inputs are missing.", parameters: z.object({ reason: z.string().min(20).max(600), missingFactIds: z.array(z.string().max(60)).min(1).max(10) }),
      execute: ({ reason, missingFactIds }, ctx) => { ctx.state.insufficient = reason; ctx.state.modelGaps = [{ code: "missing_inputs", message: reason, evidenceIds: [], field: missingFactIds.join(",") || undefined }]; ctx.state.calc = null; return "Recorded as insufficient; submit valuationSafety as null with the gap, then finish_assumptions."; }, observe: (_a, v) => v }),
    tool({ name: "submit_next_quarter_forecast", description: "Historical evaluation only: record independently researched next-quarter GAAP revenue/operating income/capex/CFO forecasts, or explicitly say the materials cannot support them. Do not divide an annual forecast by four. The period is fixed by the financial base, and no outcomes are available.", parameters: z.discriminatedUnion("status", [
      z.object({ status: z.literal("unavailable"), reason: z.string().min(20).max(800) }),
      z.object({ status: z.literal("available"), forecasts: z.array(z.object({ metric: z.enum(["revenue", "operating_income", "capex", "cfo"]), value: z.number().finite(), rationale: z.string().min(40).max(1200), evidenceIds: ids(10, 1) })).min(1).max(4) }),
    ]), execute: (args, ctx) => {
      if (!ctx.state.frozenSources) throw new Error("This tool belongs only to a frozen historical evaluation.");
      if (args.status === "unavailable") { ctx.state.nearTermForecast = args; return "The next-quarter forecast is explicitly unavailable."; }
      if (new Set(args.forecasts.map(f => f.metric)).size !== args.forecasts.length) throw new Error("Each forecast metric must be unique.");
      const errors = args.forecasts.flatMap(f => checkIds(ctx.state, f.evidenceIds, `forecast ${f.metric}`));
      if (errors.length) return `Not accepted: ${errors.join("; ")}`;
      const end = new Date(ctx.state.input.financialPeriodEnd + "T00:00:00Z");
      const periodStart = new Date(end.getTime() + 86_400_000).toISOString().slice(0, 10);
      const periodEnd = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 4, 0)).toISOString().slice(0, 10);
      ctx.state.nearTermForecast = { status: "available", forecasts: args.forecasts.map(f => ({ ...f, periodStart, periodEnd, unit: "USD", basis: "gaap" })) };
      return `Next-quarter forecasts recorded for ${periodStart} to ${periodEnd}.`;
    }, observe: (_a, v) => v }),
    tool({ name: "finish_assumptions", description: "End the assumptions phase: a calculation (or a declared insufficiency) and the valuationSafety dimension are recorded.", parameters: z.object({}),
      execute: (_a, ctx) => {
        if (!ctx.state.calc && !ctx.state.insufficient) throw new Error(`call ${ctx.state.valuationDraft ? "calculate_prepared_valuation" : "calculate_valuation"} or declare_model_insufficient first`);
        if (!ctx.state.dimensions.has("valuationSafety")) throw new Error("submit valuationSafety first");
        if (ctx.state.frozenSources && !ctx.state.nearTermForecast) throw new Error("submit_next_quarter_forecast first, or explicitly declare its unavailability");
        ctx.state.assumptionsDone = true; return "Assumptions recorded.";
      }, observe: (_a, v) => v }),
    tool({ name: "confirm_redteam_resolution", description: "Conclude the IC adversarial red-team revision loop after either revising the model (plus recalculating and re-submitting valuationSafety) or confirming with registered evidence why the model stands.", parameters: z.object({ revised: z.boolean(), resolutionSummary: z.string().min(20).max(1200) }),
      execute: ({ revised, resolutionSummary }, ctx) => {
        if (!ctx.state.calc && !ctx.state.insufficient) return "Not accepted: your edits invalidated the calculation; run calculate_prepared_valuation (or calculate_valuation) first.";
        if (!ctx.state.dimensions.has("valuationSafety")) return "Not accepted: valuationSafety must be re-submitted with submit_dimension after recalculation before confirming red-team resolution.";
        if (ctx.state.frozenSources && !ctx.state.nearTermForecast) return "Not accepted: submit_next_quarter_forecast before confirming red-team resolution.";
        const cited = [...resolutionSummary.matchAll(CITATION)].map(m => m[0]);
        const unknown = cited.filter(id => !ctx.state.evidence.has(id));
        if (unknown.length) return `Not accepted: resolutionSummary cites unknown evidence ids ${[...new Set(unknown)].join(", ")}.`;
        ctx.state.redTeamResolution = { revised, resolutionSummary };
        ctx.state.assumptionsDone = true;
        return `Red-team resolution recorded (revised=${revised}).`;
      }, observe: (_a, v) => v }),
    tool({ name: "compose_valuation", description: "The written report and optional single-page Valuation Stage layout (stageLayout, schemaVersion \"valuation-stage-layout.v1\"): every figure must be one the calculator or a fact produced; cite evidence ids like [e1a2b3c4d5]. The page shows the model's figures and their recorded rationales; the report says what they cannot and states each fact once. Every section is required: at least one catalyst, one counter-evidence item and one next check. Limits: summary 700, thesis 4000, expectations gap 1600 and model notes 1000 characters; list items 400 characters, at most 4 each. Optional stageLayout directs module selection, top-to-bottom order, expanded vs collapsed presentation, emphasis, and concise company-tailored headline (2–80 chars) & lead (4–220 chars).", parameters: z.object({
        summary: z.string().min(60).max(700), thesis: z.string().min(80).max(4000), expectationsGap: z.string().min(40).max(1600), catalysts: z.array(z.string().max(400)).min(1).max(4), counterEvidence: z.array(z.string().max(400)).min(1).max(4), nextChecks: z.array(z.string().max(400)).min(1).max(4), modelNotes: z.string().min(60).max(1000),
        stageLayout: z.object({
          schemaVersion: z.literal("valuation-stage-layout.v1"),
          modules: z.array(z.object({
            id: z.enum(VALUATION_STAGE_MODULES),
            headline: z.string().min(2).max(80).optional(),
            lead: z.string().min(4).max(220).optional(),
            presentation: z.enum(["expanded", "collapsed"]),
            emphasis: z.enum(["primary", "standard", "supporting"]).optional(),
          })).min(1).max(10).refine(
            ms => new Set(ms.map(m => m.id)).size === ms.length,
            "stageLayout modules must have unique ids",
          ),
        }).optional(),
        coreLogicFailed: z.boolean(), decisiveCounterEvidence: z.boolean(),
      }),
      execute: (args, ctx) => {
        const proseCited = [...`${args.summary} ${args.thesis} ${args.expectationsGap} ${args.catalysts.join(" ")} ${args.counterEvidence.join(" ")}`.matchAll(CITATION)].map(m => m[0]);
        const layoutCited = [...(args.stageLayout?.modules ?? []).flatMap(m => [m.headline ?? "", m.lead ?? ""]).join(" ").matchAll(CITATION)].map(m => m[0]);
        const unknown = [...proseCited, ...layoutCited].filter(id => !ctx.state.evidence.has(id));
        if (unknown.length) return `Not accepted: unknown evidence ids ${[...new Set(unknown)].join(", ")}`;
        if (!proseCited.length) return "Not accepted: cite at least one registered evidence id, e.g. [e1a2b3c4d5].";
        ctx.state.composed = {
          sections: { summary: args.summary, thesis: args.thesis, expectationsGap: args.expectationsGap, catalysts: args.catalysts, counterEvidence: args.counterEvidence, nextChecks: args.nextChecks, modelNotes: args.modelNotes },
          ...(args.stageLayout ? { stageLayout: args.stageLayout } : {}),
          coreLogicFailed: args.coreLogicFailed,
          decisiveCounterEvidence: args.decisiveCounterEvidence,
        };
        return "Composed. Call finish_valuation to publish.";
      }, observe: (_a, v) => v }),
    tool({ name: "finish_valuation", description: "Publish the composed report.", parameters: z.object({}),
      execute: (_a, ctx) => { if (!ctx.state.composed) throw new Error("compose_valuation first"); return "Published."; }, observe: (_a, v) => v }),
  ];
}

/** Management's cited targets as evidence the model may cite: one passage per source, listing the targets it supports. */
export async function registerManagementEvidence(state: ValuationState): Promise<string[]> {
  const set = state.input.management;
  if (!set) return [];
  const amount = (t: ManagementTarget) => t.unit === "ratio" ? pct(t.value) : t.unit === "per_share" ? t.value.toFixed(2) : money(t.value);
  const ids: string[] = [];
  for (const source of set.sources) {
    const targets = set.targets.filter(t => t.sourceIds.includes(source.id));
    if (!targets.length) continue;
    const text = `Management targets (${source.date}): ${targets.map(t => `${t.metric === "segment_revenue" ? `${t.segment} revenue` : t.metric.replace("_", " ")} FY${t.fiscalYear} ${t.kind === "floor" ? "at least " : t.kind === "ceiling" ? "at most " : ""}${amount(t)}${t.basis === "non_gaap" ? " (non-GAAP)" : ""}${t.kind === "derived" ? " (derived)" : ""}${t.note ? ` — ${t.note}` : ""}`).join("; ")}.`;
    ids.push(await registerEvidence(state, { passageId: `management:${source.id}`, documentId: `management:${state.input.ticker}`, title: source.title, form: "management", filedAt: source.date, url: source.url, path: ["management targets", source.date], text, table: null }, "web", source.date));
  }
  return ids;
}

export async function registerMacroAnchorEvidence(state: ValuationState): Promise<string[]> {
  const pack = state.macroPack;
  if (!pack) return [];
  const d = pack.discountAnchors;
  const g = pack.growthAnchors;
  const text = [
    `Frozen MacroValuationPack ${pack.snapshotId} (${pack.asOf}, regime=${pack.regime}, confidence=${pack.regimeConfidence}):`,
    `Risk-Free 10Y=${d.riskFree10y != null ? pct(d.riskFree10y) : "n/a"}, Real 10Y=${d.realRate10y != null ? pct(d.realRate10y) : "n/a"},`,
    `10Y Breakeven=${d.breakeven10y != null ? pct(d.breakeven10y) : "n/a"}, Implied ERP=${pct(d.impliedErp)} (${d.erpSource}),`,
    `IG OAS=${d.igOasBps ?? "n/a"}bps, BBB OAS=${d.bbbOasBps ?? "n/a"}bps, HY OAS=${d.hyOasBps ?? "n/a"}bps,`,
    `Effective Cost-of-Debt Anchor=${d.effectiveCostOfDebtAnchor != null ? pct(d.effectiveCostOfDebtAnchor) : "n/a"},`,
    `Long-run Nominal Growth=${pct(g.longRunNominalGrowth)}, Terminal Growth Ceiling=${pct(g.terminalGrowthCeiling)}, Profit Share=${g.corporateProfitShareRegime}.`,
  ].join(" ");
  const id = await registerEvidence(state, {
    passageId: `macro:${pack.snapshotId}`,
    documentId: `macro:${pack.materialAnchorHash}`,
    title: `Spontra Macro Valuation Pack (${pack.asOf}, ${pack.regime})`,
    form: "macro_pack",
    filedAt: pack.asOf,
    url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates",
    path: ["market.macro", pack.snapshotId],
    text,
    table: null,
  }, "web", pack.asOf);
  state.macroEvidenceIds = [id];
  return [id];
}

/** Market rate and ERP benchmarks frozen for the run, registered as citable [e...] evidence before assumptions. */
export async function registerMarketEvidence(state: ValuationState): Promise<NonNullable<ValuationState["marketEvidenceIds"]>> {
  const registered: NonNullable<ValuationState["marketEvidenceIds"]> = {};
  if (state.riskFree) {
    const rf = state.riskFree;
    registered.riskFree = await registerEvidence(state, {
      passageId: `market:rf:${state.input.currency}:${rf.date}`,
      documentId: `market:${state.input.ticker}`,
      title: `${rf.label} (${rf.date})`,
      form: "market_rate",
      filedAt: rf.date,
      url: rf.sourceUrl,
      path: ["market rates", "risk-free"],
      text: `${rf.label} as of ${rf.date}: ${(rf.value * 100).toFixed(2)}% (${rf.value.toFixed(4)} decimal).`,
      table: null,
    }, "web", rf.date);
  }
  if (state.beta) {
    const b = state.beta;
    const raw = b.rawBeta ?? b.beta;
    const blume = b.blumeBeta ?? (0.67 * raw + 0.33);
    registered.beta = await registerEvidence(state, {
      passageId: `market:beta:${state.input.ticker}:${b.to}`,
      documentId: `market:${state.input.ticker}`,
      title: `2Y Weekly Regression Beta vs ${b.index} (${b.from} to ${b.to})`,
      form: "market_rate",
      filedAt: b.to,
      url: b.sourceUrl,
      path: ["market rates", "beta"],
      text: `${state.input.ticker} weekly log-return regression beta against ${b.index} (${b.observations} overlapping weekly observations, ${b.from} to ${b.to}): raw beta ${raw.toFixed(3)}, Blume-adjusted beta ${blume.toFixed(3)} (0.67 × raw + 0.33).`,
      table: null,
    }, "web", b.to);
  }
  if (state.equityRiskPremium) {
    const erp = state.equityRiskPremium;
    registered.equityRiskPremium = await registerEvidence(state, {
      passageId: `market:erp:${state.input.currency}:${erp.date}`,
      documentId: `market:${state.input.ticker}`,
      title: `${erp.label} (${erp.date})`,
      form: "market_benchmark",
      filedAt: erp.date,
      url: erp.sourceUrl,
      path: ["market rates", "equity risk premium"],
      text: `${erp.label} as of ${erp.date}: ${(erp.value * 100).toFixed(2)}% (${erp.value.toFixed(4)} decimal). Source excerpt: ${erp.excerpt}`,
      table: null,
    }, "web", erp.date);
  }
  state.marketEvidenceIds = registered;
  return registered;
}

// Synthesize Spontra's cross-agent research layers first, then verify primary SEC filings, calls and selective web evidence.
export const RESEARCH_TOOLS = ["read_financials", "read_business_guide", "read_company_memory", "read_earnings_stream", "read_published_filing_report", "read_business_tree", "list_filings", "search_filing_markdown", "read_filing_markdown", "find_filing_tables", "read_filing_table", "read_transcript", "search_evidence", "read_web_evidence", "submit_dimension", "finish_research"];
export const ASSUMPTION_TOOLS = ["read_financials", "read_valuation_evidence", "configure_valuation", ...Object.values(VALUATION_CASE_TOOLS), "calculate_prepared_valuation", "declare_model_insufficient", "submit_dimension", "finish_assumptions"];
export const COMPOSE_TOOLS = ["compose_valuation", "finish_valuation"];

export const excerptOf = (e: ValuationEvidence) => e.excerpt.replace(/\s+/g, " ").slice(0, EXCERPT_CHARS);
