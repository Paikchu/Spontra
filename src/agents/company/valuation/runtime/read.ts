import { z } from "zod";
import { CONFIDENCES, DIAGNOSTIC_UNITS, DISCOUNT_RATE_BASES, DISCOUNT_RATE_COMPONENTS, EVIDENCE_KINDS, EXTENDED_SCENARIO_KEYS, FACT_BASES, GAP_CODES, GATE_STATUSES, MANAGEMENT_TARGET_METRICS, PEER_SELECTION_BASES, PERIOD_TYPES, POSTMORTEM_METRICS, REPORT_STATUSES, VALUATION_BRIDGE_STEP_KEYS, VALUATION_DIMENSIONS, VALUATION_METHODS, VALUATION_MODEL_TYPES, VALUATION_STAGE_MODULES, VERDICTS, type ModelDrivers, type ValuationPublication } from "../contract.ts";

/** The stored publication as the read API and the page accept it; anything else reads as absent rather than half-drawn. */
const finite = z.number().finite();
const nullableFinite = finite.nullable();
const confidence = z.enum(CONFIDENCES);
const strings = z.array(z.string());
const gap = z.object({ code: z.enum(GAP_CODES), field: z.string().optional(), period: z.string().optional(), message: z.string(), evidenceIds: strings });
const dimension = z.object({ key: z.enum(VALUATION_DIMENSIONS), score: nullableFinite, confidence, rationale: z.string(), supportingEvidenceIds: strings, counterEvidenceIds: strings, gaps: strings, nextCheck: z.string() });
const fact = z.object({ id: z.string(), label: z.string(), value: finite, unit: z.string(), currency: z.string().nullable(), periodType: z.enum(PERIOD_TYPES), periodStart: z.string().nullable(), periodEnd: z.string().nullable(), basis: z.enum(FACT_BASES), formula: z.string().nullable(), sourceRefs: strings, rationale: z.string().nullable() });
const evidence = z.object({ evidenceId: z.string(), kind: z.enum(EVIDENCE_KINDS), title: z.string(), url: z.string().nullable(), documentId: z.string().nullable(), passageId: z.string().nullable(), form: z.string().nullable(), publishedAt: z.string().nullable(), fetchedAt: z.string().nullable(), excerpt: z.string(), contentSha256: z.string(), path: z.string().nullable() });
const numbers = z.array(finite);
const commonPath = { revenueGrowth: numbers, operatingMargin: numbers, taxRate: numbers, normalization: numbers.optional() };
const capitalPlan = z.object({ capex: z.array(finite.nonnegative()), depreciation: z.array(finite.nonnegative()), workingCapitalChange: numbers });
const driverPath = z.union([
  z.object({ ...commonPath, salesToCapital: numbers, buildCapex: numbers.optional(), capitalPlan: z.null().optional() }),
  z.object({ ...commonPath, capitalPlan, salesToCapital: z.never().optional(), buildCapex: z.never().optional() }),
]);
const segmentDriverPath = z.object({ id: z.string(), name: z.string(), revenue0: finite, revenueGrowth: numbers, operatingMargin: numbers, rationale: z.string().optional(), evidenceIds: strings.optional() });
const sotpAdjustment = z.object({ name: z.string(), basis: z.string(), equityValue: finite, rationale: z.string(), evidenceIds: strings });
const sharePath = z.object({ annualNetChange: numbers, rationale: z.string(), evidenceIds: strings });
const drivers = z.discriminatedUnion("modelType", [
  z.object({
    modelType: z.literal("fcff"), revenue0: finite, path: driverPath, terminalGrowth: finite, terminalRoic: finite, terminalOperatingMargin: finite.optional(),
    segments: z.array(segmentDriverPath).optional(), unallocatedEbit: numbers.optional(), sotpAdjustments: z.array(sotpAdjustment).optional(),
    sharePath: sharePath.optional(), interestPath: numbers.optional(),
  }),
  z.object({ modelType: z.literal("fcfe"), cfo: finite, capex: finite, sbc: finite, normalization: finite, netBorrowing: finite, growth: numbers, terminalGrowth: finite }),
  z.object({ modelType: z.literal("revenue_fcfe"), revenue0: finite, growth: numbers, afterSbcEquityCashMargin: numbers, terminalGrowth: finite }),
  z.object({ modelType: z.literal("residual_income"), bookEquity0: finite, roe: numbers, payout: numbers, terminalRoe: finite, terminalGrowth: finite }),
  z.object({ modelType: z.literal("earnings_multiple"), epsLow: finite, epsHigh: finite, weight: finite, multiple: finite, horizonYears: finite }),
  z.object({ modelType: z.literal("reported_earnings_multiple"), commonEarnings: finite, earningsScale: finite, multiple: finite, horizonYears: finite }),
  z.object({ modelType: z.literal("proforma_earnings_multiple"), commonEarnings: finite, earningsScale: finite, multiple: finite, horizonYears: finite }),
  z.object({ modelType: z.literal("asset_nav"), assets: z.array(z.object({ units: finite, price: finite, costBasis: finite, taxRate: finite })), otherNetAssets: finite, debtClaims: finite, preferredClaims: finite, operatingReserve: finite }),
  z.object({ modelType: z.literal("affo_multiple"), affoLow: finite, affoHigh: finite, weight: finite, recurringCostPerShare: finite, multiple: finite, horizonYears: finite }),
  z.object({ modelType: z.literal("affo_dcf"), annualAffo: finite, recurringCost: finite, growth: numbers, terminalGrowth: finite }),
]) satisfies z.ZodType<ModelDrivers>;
const yearRow = z.object({ year: z.number(), revenue: nullableFinite, nopat: nullableFinite, reinvestment: nullableFinite, cashFlow: finite, discountFactor: finite, presentValue: finite, buildCapex: nullableFinite.optional(), capex: finite.nonnegative().optional(), depreciation: finite.nonnegative().optional(), workingCapitalChange: finite.optional() });
// valuation.calc.v2 additions, all optional so a v1 payload still reads.
const gateStatus = z.enum(GATE_STATUSES);
const quartiles = z.object({ p25: finite, median: finite, p75: finite, count: z.number() });
const method = z.object({ method: z.enum(VALUATION_METHODS), label: z.string(), low: nullableFinite, base: nullableFinite, high: nullableFinite, weight: finite, basis: z.string(), notes: strings });
const triangulation = z.object({ low: finite, high: finite, base: finite, dispersion: nullableFinite, weights: z.record(z.enum(VALUATION_METHODS), finite) });
const gateRow = z.object({ key: z.string(), status: gateStatus, detail: z.string(), value: nullableFinite, limit: nullableFinite });
const anchor = z.object({ source: z.literal("rpo"), asOf: z.string(), total: finite, floor: z.array(finite), floorToRevenue0: z.array(finite), notes: strings });
const verification = z.object({ checks: z.array(z.object({ field: z.string(), cited: finite, expected: nullableFinite, factIds: strings, tolerance: finite, status: gateStatus, detail: z.string() })), ok: z.boolean() });
const peerQualityRow = z.object({ ticker: z.string(), revenueGrowthTtm: nullableFinite, operatingMarginTtm: nullableFinite, capexToEbitdaTtm: nullableFinite.optional(), evToEbitda: nullableFinite, peRatio: nullableFinite });
const qualitySpread = z.object({ subjectGrowth: nullableFinite, peerMedianGrowth: nullableFinite, subjectMargin: nullableFinite, peerMedianMargin: nullableFinite, subjectCapexToEbitda: nullableFinite.optional(), peerMedianCapexToEbitda: nullableFinite.optional() });
const peers = z.object({
  peers: strings, asOf: z.string(), evToEbitda: quartiles.nullable(), peRatio: quartiles.nullable(), notes: strings,
  basis: z.enum(PEER_SELECTION_BASES).optional(), weights: z.record(z.string(), finite).optional(),
  peerQuality: z.array(peerQualityRow).optional(), qualitySpread: qualitySpread.optional(),
});
const managementSource = z.object({ id: z.string(), title: z.string(), url: z.string(), date: z.string() });
const reference = z.object({
  key: z.literal("management"), label: z.string(), drivers, result: z.lazy(() => scenarioResult), triangulation: z.lazy(() => triangulation).nullable(), methods: z.array(z.lazy(() => method)),
  anchors: z.array(z.object({ metric: z.enum(MANAGEMENT_TARGET_METRICS), fiscalYear: z.number(), year: z.number(), target: finite, path: nullableFinite })), sources: z.array(managementSource), notes: strings,
});
const consensus = z.object({ mean: finite, low: nullableFinite, high: nullableFinite, count: z.number().nullable(), asOf: z.string().nullable(), evidenceId: z.string().nullable() });
const segmentYearRow = z.object({ year: z.number(), revenue: finite, operatingIncome: finite, operatingMargin: finite });
const segmentResult = z.object({ id: z.string(), name: z.string(), revenue0: finite, yearly: z.array(segmentYearRow), revenueShareEnd: finite, ebitShareEnd: finite });
const scenarioResult = z.object({
  perShare: finite, equityValue: finite, enterpriseValue: nullableFinite, pvExplicit: nullableFinite, pvTerminal: nullableFinite, terminalShare: nullableFinite,
  yearly: z.array(yearRow), notes: strings,
  segments: z.array(segmentResult).optional(), sotpPerShare: nullableFinite.optional(), terminalEconomicShares: nullableFinite.optional(),
});
// valuation.calc.v4 additions, all optional.
const judgement = z.object({ rationale: z.string(), evidenceIds: strings });
const pathAssumptions = z.object({ revenue: judgement, margin: judgement, capex: judgement });
const methodRecord = <T extends z.ZodType>(value: T) => z.object(Object.fromEntries(VALUATION_METHODS.map(k => [k, value])) as Record<typeof VALUATION_METHODS[number], T>);
const scenarioValuation = z.object({ methods: methodRecord(nullableFinite), weights: methodRecord(finite), perShare: finite });
const methodWeights = methodRecord(judgement.extend({ weight: finite }));
const scenarioProbabilities = z.object(Object.fromEntries(EXTENDED_SCENARIO_KEYS.map(k => [k, judgement.extend({ probability: finite })])) as Record<typeof EXTENDED_SCENARIO_KEYS[number], ReturnType<typeof judgement.extend<{ probability: typeof finite }>>>);
const discountRateSources = z.object(Object.fromEntries(DISCOUNT_RATE_COMPONENTS.map(k => [k, z.object({ source: z.string(), evidenceIds: strings })])) as Record<typeof DISCOUNT_RATE_COMPONENTS[number], z.ZodObject<{ source: z.ZodString; evidenceIds: typeof strings }>>);
const managementComparison = z.object({ rows: z.array(z.object({ metric: z.enum(MANAGEMENT_TARGET_METRICS), fiscalYear: z.number(), year: z.number(), target: finite, base: finite, gap: finite })), explanation: z.string(), evidenceIds: strings });
const consensusNote = z.object({ status: z.enum(["cited", "unavailable"]), source: z.string().nullable(), reason: z.string().nullable() });
const scenario = z.object({ narrative: z.string(), probability: nullableFinite, triggers: strings, invalidation: strings, evidenceIds: strings, drivers, result: scenarioResult, assumptions: pathAssumptions.optional(), valuation: scenarioValuation.optional() });
const managementScenario = scenario.extend({
  label: z.string(), triangulation: z.lazy(() => triangulation).nullable(), methods: z.array(z.lazy(() => method)),
  anchors: z.array(z.object({ metric: z.enum(MANAGEMENT_TARGET_METRICS), fiscalYear: z.number(), year: z.number(), target: finite, path: nullableFinite })), sources: z.array(managementSource), notes: strings,
});
const normalCase = scenario.omit({ probability: true }).extend({ assumptions: pathAssumptions, valuation: scenarioValuation, gates: z.array(gateRow), verification: verification.nullable() });
const fairValueRange = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available"), kind: z.literal("normal_cases"), low: finite, base: finite, high: finite, lower: normalCase, upper: normalCase, rationale: z.string(), evidenceIds: strings })
    .refine(v => v.low <= v.base && v.base <= v.high && v.low === v.lower.valuation.perShare && v.high === v.upper.valuation.perShare, "normal range must match its ordered calculated bounds"),
  z.object({ status: z.literal("unavailable"), reason: z.string(), evidenceIds: strings }),
]);
const impliedFrontierPoint = z.object({ operatingMargin: finite, marginDeltaPp: finite, impliedRevenueGrowth: finite, gapToBase: finite, converged: z.boolean() });
const sensitivityGrid = z.object({ rowFactor: z.string(), colFactor: z.string(), rowLabels: strings, colLabels: strings, values: z.array(z.array(nullableFinite)) });
const valuationBridgeStep = z.object({ key: z.enum(VALUATION_BRIDGE_STEP_KEYS), label: z.string(), deltaPerShare: finite, detail: z.string() });
const valuationBridge = z.object({
  priorVersionId: z.string(), priorPeriodEnd: z.string(), priorResearchAsOf: z.string(),
  priorBase: finite, currentBase: finite, totalDelta: finite, steps: z.array(valuationBridgeStep), notes: strings,
});
const model = z.object({
  calculatorVersion: z.string(), modelType: z.enum(VALUATION_MODEL_TYPES), currency: z.string(),
  discountRate: z.object({ value: finite, basis: z.enum(DISCOUNT_RATE_BASES), components: z.object({ riskFree: nullableFinite, beta: nullableFinite, equityRiskPremium: nullableFinite, costOfEquity: nullableFinite, costOfDebt: nullableFinite, taxRate: nullableFinite, equityWeight: nullableFinite }), rationale: z.string(), sourceRefs: strings, sources: discountRateSources.optional() }),
  shares: z.object({ base: finite, dilutionReserve: finite, economic: finite, basis: z.string() }),
  bridge: z.object({ leaseTreatment: z.literal("operating_expense").optional(), nonOperatingAssets: finite, debtAndClaims: finite, nonOperatingEquityAdjustment: finite, notes: strings }),
  scenarios: z.object({ bear: scenario, base: scenario, bull: scenario }),
  range: z.object({ low: finite, high: finite, base: finite, expected: nullableFinite, price: nullableFinite, marginOfSafety: nullableFinite, downsideCoverage: nullableFinite, expectedUpside: nullableFinite, baseUpside: nullableFinite }),
  sensitivities: z.array(z.object({ factor: z.string(), step: z.string(), perShare: finite, changePercent: finite })),
  implied: z.object({ factor: z.literal("revenueGrowth"), implied: finite, baseAverage: finite, gap: finite, converged: z.boolean() }).nullable(),
  limitations: strings,
  horizonYears: z.number().optional(), midYear: z.boolean().optional(),
  methods: z.array(method).optional(), triangulation: triangulation.nullable().optional(), gates: z.array(gateRow).optional(),
  anchors: z.object({ revenue: anchor.nullable() }).optional(), verification: verification.nullable().optional(), peers: peers.nullable().optional(), consensus: consensus.nullable().optional(),
  references: z.array(reference).optional(),
  methodWeights: methodWeights.optional(), scenarioProbabilities: scenarioProbabilities.optional(), managementScenario: managementScenario.nullable().optional(),
  managementComparison: managementComparison.nullable().optional(), consensusNote: consensusNote.nullable().optional(),
  fairValueRange: fairValueRange.optional(),
  forward: z.object({ months: z.number().int().positive(), factor: finite.positive(), basis: z.literal("discount_rate") }).optional(),
  impliedFrontier: z.array(impliedFrontierPoint).optional(),
  sensitivityGrid: sensitivityGrid.nullable().optional(),
  valuationBridge: valuationBridge.nullable().optional(),
  macroAnchors: z.object({
    snapshotId: z.string(),
    asOf: z.string(),
    regime: z.string(),
    materialAnchorHash: z.string(),
    riskFree10y: nullableFinite,
    realRate10y: nullableFinite,
    breakeven10y: nullableFinite,
    impliedErp: finite,
    erpSource: z.enum(["deterministic_macro", "researched_override", "fallback"]),
    igOasBps: nullableFinite,
    bbbOasBps: nullableFinite,
    hyOasBps: nullableFinite,
    longRunNominalGrowth: finite,
    terminalGrowthCeiling: finite,
    effectiveCostOfDebtAnchor: nullableFinite,
    waccSpreadSignal: z.enum(["tightening", "neutral", "widening"]),
    curveSlope10y2yBps: nullableFinite.optional(),
    curveSlope10y3mBps: nullableFinite.optional(),
    yieldCurveStatus: z.string().nullable().optional(),
    yieldCurveInverted: z.boolean().optional(),
    curveInversionDays: nullableFinite.optional(),
    yieldCurveSummaryZh: z.string().nullable().optional(),
    yieldCurveValuationImpactZh: z.string().nullable().optional(),
    activeMacroSignals: z.array(z.object({
      signalId: z.string(),
      category: z.string(),
      severity: z.string(),
      titleZh: z.string(),
      valuationImpactZh: z.string(),
    })).optional(),
  }).optional(),
  macroStressTests: z.array(z.object({
    id: z.string(),
    labelEn: z.string(),
    labelZh: z.string(),
    rfDeltaBps: finite,
    erpDeltaBps: finite,
    growthDeltaBps: finite,
    stressedWacc: finite,
    stressedPerShare: finite,
    changePercent: finite,
  })).optional(),
}).refine(v => v.fairValueRange?.status !== "available" || v.fairValueRange.base === v.range.base, "normal central value must be the researched base");
const sections = z.object({ summary: z.string(), thesis: z.string(), expectationsGap: z.string(), catalysts: strings, counterEvidence: strings, nextChecks: strings, modelNotes: z.string() });
const redTeamReview = z.object({
  weakestAssumptions: z.array(z.object({ factor: z.string(), why: z.string(), evidenceIds: strings })),
  revisedAfterReview: z.boolean(),
  resolutionSummary: z.string().nullable(),
  decisiveCounterEvidence: z.boolean(),
  counterEvidenceIds: strings,
});
const postmortemEntry = z.object({
  priorVersionId: z.string(),
  priorPeriodEnd: z.string(),
  realizedPeriodEnd: z.string(),
  metric: z.enum(POSTMORTEM_METRICS),
  predicted: finite,
  actual: finite,
  error: finite,
  takeaway: z.string(),
});
const stageModule = z.object({
  id: z.enum(VALUATION_STAGE_MODULES),
  headline: z.string().optional(),
  lead: z.string().optional(),
  presentation: z.enum(["expanded", "collapsed"]),
  emphasis: z.enum(["primary", "standard", "supporting"]).optional(),
}).strict();
const stageLayout = z.object({
  schemaVersion: z.literal("valuation-stage-layout.v1"),
  modules: z.array(stageModule).min(1).max(10).refine(
    ms => new Set(ms.map(m => m.id)).size === ms.length,
    "stageLayout modules must have unique ids",
  ),
}).strict();
const publication = z.object({
  schemaVersion: z.literal("valuation.v1"), ticker: z.string(), cik: z.string().nullable(), companyName: z.string(), currency: z.string(),
  researchAsOf: z.string(), financialPeriodEnd: z.string(), generatedAt: z.string(), methodVersion: z.string(), calculatorVersion: z.string(),
  baseInputFingerprint: z.string(), evidenceSetHash: z.string(), reportStatus: z.enum(REPORT_STATUSES), verdict: z.enum(VERDICTS),
  weightedScore: nullableFinite, confidence, dimensions: z.array(dimension),
  quote: z.object({ price: finite, currency: z.string(), priceDate: z.string(), source: z.string(), sourceUrl: z.string(), fetchedAt: z.string(), usable: z.boolean(), limitations: strings }).nullable(),
  model: model.nullable(), facts: z.array(fact),
  diagnostics: z.array(z.object({ key: z.string(), label: z.string(), value: nullableFinite, unit: z.enum(DIAGNOSTIC_UNITS), periodEnd: z.string().nullable(), note: z.string().nullable() })),
  distributions: z.array(z.object({ factor: z.string(), periods: z.array(z.object({ periodEnd: z.string(), value: finite })), min: finite, p25: finite, median: finite, p75: finite, max: finite })),
  /* legacy persisted researchContext retains "capital-flow" for older published valuations */
  researchContext: z.object({asOf:z.string(),mappingVersions:strings,reports:z.array(z.object({reportId:z.string(),version:z.string(),title:z.string(),asOf:z.string(),type:z.enum(["macro","industry","capital-flow"]),scope:z.string()})),uses:z.array(z.object({reportId:z.string(),version:z.string(),claimId:z.string(),decision:z.enum(["adopted","rejected","not_applicable"]),reason:z.string(),companySources:strings,financialVariable:z.string()})),gaps:z.array(z.object({kind:z.enum(["macro","industry","capital-flow"]),industryId:z.string().nullable(),reason:z.string()}))}).optional(),
  researchDependencies: z.array(z.object({ reportId: z.string(), version: z.string(), claimId: z.string(), shockId: z.string().min(1), financialVariable: z.string().min(1), companyEvidenceIds: z.array(z.string()).min(1), reason: z.string().min(1) })).optional(),
  redTeamReview: redTeamReview.nullable().optional(),
  postmortem: z.array(postmortemEntry).optional(),
  stageLayout: stageLayout.optional(),
  sections, evidence: z.array(evidence), gaps: z.array(gap), versionId: z.string(),
}) satisfies z.ZodType<ValuationPublication>;

/** A stored report for the ticker, or null when it does not match the contract. */
export function readValuationPublication(value: unknown, ticker: string): ValuationPublication | null {
  const parsed = publication.safeParse(value);
  if (!parsed.success || parsed.data.ticker !== ticker.trim().toUpperCase()) return null;
  if (parsed.data.dimensions.length !== VALUATION_DIMENSIONS.length || new Set(parsed.data.dimensions.map(d => d.key)).size !== VALUATION_DIMENSIONS.length) return null;
  return parsed.data;
}
