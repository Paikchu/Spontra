import { AiRunStore, quietly } from "../../../ai/runs/store.ts";
import { runPiSession } from "../../../ai/pi/runs.ts";
import { packState } from "../../../ai/pi/state.ts";
import { requireDb } from "../../../core.ts";
import { featureTickersFor } from "../../../foundation/financials/data/company-policy.ts";
import { rpoBuckets, rpoBucketSpan } from "../../../lib/findings-runtime.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { WorkflowStepLike } from "../../../lib/workflow-core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { readLatestMacroValuationPack } from "../../market/macro/index.ts";
import { freezeCompanyResearch } from "../../market/shared/index.ts";
import {
  CONFIDENCES,
  EXTENDED_SCENARIO_KEYS,
  SCORE_ANCHOR_LEVELS,
  VALUATION_DIMENSIONS,
  VALUATION_METHODS,
  type ModelDrivers,
  type RedTeamReview,
  type ValuationAttempt,
  type ValuationDimension,
  type ValuationEvidence,
  type ValuationGap,
  type ValuationPublication,
} from "./contract.ts";
import { buildValuationInput, type ValuationInput } from "./input.ts";
import {
  blumeAdjustBeta,
  fetchBeta,
  fetchEquityRiskPremium,
  fetchPeerQuotes,
  fetchReferenceQuote,
  fetchRiskFreeRate,
  fetchWeeklyCloses,
} from "./market.ts";
import { valuationPiLoader, type ValuationSpec } from "./pi-pipeline.ts";
import {
  CALCULATOR_VERSION,
  calculateValuation,
  dimensionCeilings,
  multipleHistoryOf,
  overallConfidence,
  peerMultiplesOf,
  verdictOf,
  weightedScore,
  type CalcRequest,
} from "./runtime/calculator.ts";
import { managementCapexShape, managementFactsOf } from "./runtime/management.ts";
import { horizonFor, priorRequest as priorOf } from "./runtime/prior.ts";
import { readValuationPublication } from "./runtime/read.ts";
import {
  CITATION,
  factLine,
  goingConcernOf,
  impliedThreshold,
  registerMacroAnchorEvidence,
  registerManagementEvidence,
  registerMarketEvidence,
  valuationPublicDependencies,
  valuationPublicResearchGate,
  type FrozenResearchSource,
  type ValuationState,
} from "./state.ts";
import { ValuationStore } from "./store.ts";

/** Changing the prompts, the calculator, or the publication contract reassesses every switched-on company once. */
export const VALUATION_VERSION = "valuation.pi.v17";
export type ValuationWorkflowParams = { ticker: string; fingerprint: string };
export { valuationPiLoader };

type TraceTurn = { turn: number; action: string; input: string; observation: string };

export function valuationTickersFor(env: Parameters<typeof featureTickersFor>[0]): string[] {
  return featureTickersFor(env, "valuation");
}

export const runFingerprint = (inputFingerprint: string) =>
  sha256(JSON.stringify({ method: VALUATION_VERSION, calculator: CALCULATOR_VERSION, input: inputFingerprint }));

export async function valuationFingerprint(env: AnalysisEnv, ticker: string): Promise<string | null> {
  const input = await buildValuationInput(env, ticker, new Date().toISOString());
  return input ? runFingerprint(input.fingerprint) : null;
}

const pct = (v: number | null | undefined) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

function trimCompleteText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const minSentence = Math.floor(maxChars * 0.6);
  const window = clean.slice(0, maxChars);
  const sentenceEnd = Math.max(
    window.lastIndexOf(". "),
    window.lastIndexOf("; "),
    window.lastIndexOf("。"),
    window.lastIndexOf("；"),
  );
  if (sentenceEnd >= minSentence) return clean.slice(0, sentenceEnd + 1).trim();
  const spaceIdx = clean.lastIndexOf(" ", maxChars - 1);
  if (spaceIdx > Math.floor(maxChars * 0.4)) return `${clean.slice(0, spaceIdx).trim()}…`;
  return `${clean.slice(0, maxChars - 1).trim()}…`;
}

function rpoTimingText(input: Pick<ValuationInput, "rpo" | "facts">): string {
  const rpo = input.rpo;
  if (!rpo) return "RPO recognition timing is not available in the prepared data.";
  const annual = input.facts.find((fact) => fact.id === "rpo_next_12m_share");
  const windows = rpoBuckets(rpo)
    .map((bucket) => `${bucket.share == null ? "share unknown" : `${bucket.share}%`} ${rpoBucketSpan(bucket)}${bucket.to == null ? "; end unknown" : ""}`)
    .join("; ");
  return `RPO recognition windows as of ${rpo.asOf}, total ${rpo.total} ${rpo.currency}: ${windows}. ${
    annual ? `The disclosed twelve-month share is ${pct(annual.value)}.` : "No twelve-month share is disclosed."
  }`;
}

function singleAgentOpening(state: ValuationState, prior: CalcRequest | null): string {
  const { input } = state;
  const diag = input.diagnostics
    .map(
      (m) =>
        `${m.key}: ${
          m.value == null
            ? `n/a${m.note ? ` (${m.note})` : ""}`
            : m.unit === "percent"
              ? pct(m.value)
              : m.unit === "x"
                ? `${m.value.toFixed(2)}x`
                : m.unit === "years"
                  ? `${m.value.toFixed(1)} years`
                  : m.value.toFixed(2)
        } — ${m.label}`,
    )
    .join("\n");
  const anchorList = VALUATION_DIMENSIONS.map((k) => `- ${k}: ${SCORE_ANCHOR_LEVELS.join(" / ")}`).join("\n");
  const confidenceList = CONFIDENCES.join(", ");
  const rawBeta = state.beta ? (state.beta.rawBeta ?? state.beta.beta) : null;
  const blumeBeta = state.beta ? (state.beta.blumeBeta ?? blumeAdjustBeta(rawBeta!)) : null;

  return [
    `Read /workspace/CONTRACT.md and /workspace/in/* first, perform end-to-end single-agent valuation for ${input.companyName} (${input.ticker}), run codemode:valuation.calculate(...) and codemode:spontra.verify() in exec, and complete all deliverables in /workspace/out/.`,
    `Statements in ${input.currency} to ${input.financialPeriodEnd}; lifecycle=${input.lifecycle}; incomeModel=${input.incomeModel}; researchDate=${state.researchAsOf.slice(0, 10)}.`,
    state.quote
      ? `Reference close: ${state.quote.price} ${state.quote.currency} on ${state.quote.priceDate}${state.quote.usable ? "" : ` (unusable: ${state.quote.limitations.join("; ")})`}.`
      : "No reference quote.",
    `Pre-registered evidence IDs in /workspace/in/evidence.json: ${[...state.evidence.keys()].join(", ") || "none"}`,
    state.riskFree || state.beta
      ? `Risk-free: ${state.riskFree ? pct(state.riskFree.value) : "n/a"} [${state.marketEvidenceIds?.riskFree ?? "n/a"}]; Beta: ${
          rawBeta != null && blumeBeta != null ? `raw ${rawBeta.toFixed(2)} / Blume ${blumeBeta.toFixed(2)}` : "n/a"
        } [${state.marketEvidenceIds?.beta ?? "n/a"}]`
      : "Market benchmark evidence summarized in /workspace/in/market.json.",
    `Key facts:\n${input.facts.slice(0, 18).map(factLine).join("\n")}`,
    rpoTimingText(input),
    `Diagnostics:\n${diag}`,
    `Dimension anchors:\n${anchorList}\nConfidences: ${confidenceList}`,
    prior ? "Baseline prior request is mounted at /workspace/in/prior-request.json — inspect and revise from evidence, never copy blindly." : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A first pass from the company's own history, RPO and capex cycle. */
export function priorRequest(state: ValuationState): CalcRequest | null {
  const { input } = state;
  const rpo = input.rpo
    ? {
        asOf: input.rpo.asOf,
        total: Number(input.rpo.total),
        buckets: input.rpo.buckets.map((b) => ({ start: b.start, months: b.months, share: b.share == null ? null : Number(b.share) })),
      }
    : null;
  const fact = (id: string) => input.facts.find((f) => f.id === id)?.value ?? null;
  const build = (capexShape: number[] | null): CalcRequest | null => {
    const prior = priorOf({
      currency: input.currency,
      facts: input.facts.map((f) => ({ id: f.id, value: f.value, unit: f.unit })),
      distributions: input.distributions,
      diagnostics: input.diagnostics,
      rpo,
      riskFree: state.riskFree?.value ?? state.macroPack?.discountAnchors.riskFree10y ?? null,
      beta: state.beta?.beta ?? null,
      price: state.quote?.usable ? state.quote.price : null,
      capexShape,
      macroPack: state.macroPack ?? null,
    });
    return prior
      ? {
          ...prior,
          context: {
            ...prior.context,
            peers: state.peerMultiples,
            multipleHistory: state.multipleHistory,
            trailing: {
              ebitda: fact("ebitda_ttm"),
              da: fact("da_ttm"),
              interestExpense: fact("interest_expense_ttm"),
            },
            management: input.management,
            periodEnd: input.financialPeriodEnd,
          },
        }
      : null;
  };
  const capexShape =
    input.management && fact("revenue_ttm")
      ? managementCapexShape(input.management, input.financialPeriodEnd, horizonFor(input.lifecycle), managementFactsOf(input.facts, fact("revenue_ttm")!))
      : null;
  const shaped = capexShape ? build(capexShape) : null;
  if (shaped) {
    try {
      if (calculateValuation(shaped).gates?.every((g) => g.status !== "fail")) return shaped;
    } catch {
      /* fallback below */
    }
  }
  return build(null);
}

function driverEvidenceIds(d: ModelDrivers): string[] {
  if (d.modelType !== "fcff") return [];
  return [
    ...(d.segments ?? []).flatMap((s) => s.evidenceIds ?? []),
    ...(d.sotpAdjustments ?? []).flatMap((a) => a.evidenceIds),
    ...(d.sharePath ? d.sharePath.evidenceIds : []),
  ];
}

async function assemblePublication(
  state: ValuationState,
  now: string,
  methodVersion: string,
): Promise<{ publication: ValuationPublication; evidence: ValuationEvidence[] }> {
  const calc = state.calc?.result ?? null;
  const gaps: ValuationGap[] = [...state.modelGaps];
  for (const gap of state.publicResearch?.gaps ?? []) {
    gaps.push({
      code: "missing_inputs",
      field: `public_${gap.kind}`,
      message: `${gap.kind === "macro" ? "Macro" : "Industry"} research coverage: ${gap.reason}`,
      evidenceIds: [],
    });
  }
  const publicIssue = valuationPublicResearchGate(state);
  if (publicIssue) {
    gaps.push({
      code: "review_incomplete",
      message: "The company-specific applicability of public research has not been completed.",
      evidenceIds: [],
    });
  }
  if (!state.quote) {
    gaps.push({ code: "missing_quote", message: "No reference close could be read, so no price comparison is made.", evidenceIds: [] });
  } else if (!state.quote.usable) {
    gaps.push({ code: "stale_quote", message: state.quote.limitations.join(" "), evidenceIds: [] });
  }
  for (const id of state.input.missing) {
    gaps.push({ code: "missing_inputs", field: id, message: `${id} could not be resolved from the validated statements.`, evidenceIds: [] });
  }

  const ceilings = dimensionCeilings({
    marginOfSafety: calc?.range.marginOfSafety ?? null,
    downsideCoverage: calc?.range.downsideCoverage ?? null,
    bearProbability: calc?.scenarios.bear.probability ?? null,
    terminalShare: calc?.scenarios.base.result.terminalShare ?? null,
    hasIndependentConsensus: Boolean(calc?.consensus),
    impliedGap: calc?.implied?.converged ? calc.implied.gap : null,
    impliedGapThreshold: impliedThreshold(state),
    goingConcernUnresolved: goingConcernOf(state) === "unresolved",
  });

  const dimensions: ValuationDimension[] = VALUATION_DIMENSIONS.map((key) => {
    const d =
      state.dimensions.get(key) ?? {
        key,
        score: null,
        confidence: "low" as const,
        rationale: "This part of the assessment is not yet complete.",
        supportingEvidenceIds: [],
        counterEvidenceIds: [],
        gaps: ["A supported conclusion is not yet available."],
        nextCheck: "Complete the evidence review before relying on this assessment.",
      };
    const ceiling = ceilings[key];
    const score = d.score != null && ceiling != null && d.score > ceiling ? ceiling : d.score;
    const red = state.redTeam?.counterEvidenceIds.filter((id) => !d.counterEvidenceIds.includes(id)) ?? [];
    return {
      ...d,
      score,
      counterEvidenceIds: key === "mispricingCatalysts" ? [...d.counterEvidenceIds, ...red] : d.counterEvidenceIds,
      gaps:
        score !== d.score
          ? [...d.gaps, `score capped at ${ceiling} by ${key === "financialResilience" ? "unresolved going-concern evidence" : "the calculated figures"}`]
          : d.gaps,
    };
  });

  if (!calc && !dimensions.find((d) => d.key === "valuationSafety")!.gaps.length) {
    gaps.push({ code: "unsupported_model", message: state.insufficient ?? "No model was computed.", evidenceIds: [] });
  }
  if (calc?.fairValueRange) {
    if (!state.redTeam) {
      gaps.push({
        code: "review_incomplete",
        message: "The counter-evidence review was not completed; the price assessment remains unavailable.",
        evidenceIds: [],
      });
    }
    if (state.redTeam?.decisiveCounterEvidence || state.composed?.decisiveCounterEvidence) {
      gaps.push({
        code: "unresolved_counter_evidence",
        message: "Decisive counter-evidence remains unanswered; the normal valuation assumptions need review.",
        evidenceIds: [
          ...new Set([
            ...(state.redTeam?.counterEvidenceIds ?? []),
            ...[...(state.composed?.sections.counterEvidence.join(" ") ?? "").matchAll(CITATION)].map((m) => m[0]),
          ]),
        ],
      });
    }
  }

  const score = weightedScore(dimensions);
  const confidence = overallConfidence(dimensions);
  const verdict = verdictOf({
    dimensions,
    marginOfSafety: calc?.range.marginOfSafety ?? null,
    hasModel: Boolean(calc && calc.range.price != null),
    decisiveCounterEvidence: Boolean(state.composed?.decisiveCounterEvidence || state.redTeam?.decisiveCounterEvidence),
    coreLogicFailed: Boolean(state.composed?.coreLogicFailed),
  });
  if (!state.composed && state.verificationGaps) {
    gaps.push({
      code: "review_incomplete",
      field: state.verificationGaps.join(", ") || "valuation_outputs",
      message: "The valuation did not pass final validation. Check the listed deliverables before relying on a price assessment.",
      evidenceIds: [],
    });
  } else if (!state.composed) {
    gaps.push({
      code: "research_budget_exhausted",
      message: "The assessment is incomplete; the available evidence does not yet establish a current price assessment.",
      evidenceIds: [],
    });
  }
  const reviewIncomplete = gaps.some((g) => g.code === "review_incomplete" || g.code === "unresolved_counter_evidence");
  const reportStatus = score != null && calc && state.quote?.usable && state.composed && !reviewIncomplete ? "ready" : "insufficient";
  const sections = state.composed?.sections ?? {
    summary: "",
    thesis: "",
    expectationsGap: "",
    catalysts: [],
    counterEvidence: [],
    nextChecks: [],
    modelNotes: "",
  };

  const judgementIds = calc
    ? [
        ...VALUATION_METHODS.flatMap((k) => calc.methodWeights?.[k].evidenceIds ?? []),
        ...EXTENDED_SCENARIO_KEYS.flatMap((k) => calc.scenarioProbabilities?.[k].evidenceIds ?? []),
        ...(calc.managementComparison?.evidenceIds ?? []),
        ...(calc.managementScenario?.evidenceIds ?? []),
        ...(["bear", "base", "bull"] as const).flatMap((k) => [
          ...driverEvidenceIds(calc.scenarios[k].drivers),
          ...(calc.scenarios[k].assumptions
            ? [
                ...calc.scenarios[k].assumptions!.revenue.evidenceIds,
                ...calc.scenarios[k].assumptions!.margin.evidenceIds,
                ...calc.scenarios[k].assumptions!.capex.evidenceIds,
              ]
            : []),
        ]),
        ...Object.values(calc.discountRate.sources ?? {}).flatMap((s) => s.evidenceIds),
        ...(calc.consensus?.evidenceId ? [calc.consensus.evidenceId] : []),
      ]
    : [];

  const fair = calc?.fairValueRange;
  const fairIds = fair
    ? [
        ...fair.evidenceIds,
        ...(fair.status === "available"
          ? [fair.lower, fair.upper].flatMap((c) => [
              ...c.evidenceIds,
              ...driverEvidenceIds(c.drivers),
              ...Object.values(c.assumptions).flatMap((a) => a.evidenceIds),
            ])
          : []),
      ]
    : [];

  const redTeamReview: RedTeamReview | null = state.redTeam
    ? {
        weakestAssumptions: state.redTeam.weakestAssumptions.map((w) => ({
          factor: trimCompleteText(w.factor, 160),
          why: trimCompleteText(w.why, 900),
          evidenceIds: w.evidenceIds,
        })),
        revisedAfterReview: state.revisedAfterReview ?? Boolean(state.redTeamResolution?.revised),
        resolutionSummary: state.redTeamResolution?.resolutionSummary ?? null,
        decisiveCounterEvidence: state.redTeam.decisiveCounterEvidence,
        counterEvidenceIds: state.redTeam.counterEvidenceIds,
      }
    : null;

  const redTeamIds = redTeamReview
    ? [
        ...redTeamReview.weakestAssumptions.flatMap((w) => w.evidenceIds),
        ...redTeamReview.counterEvidenceIds,
        ...[...(redTeamReview.resolutionSummary ?? "").matchAll(CITATION)].map((m) => m[0]),
      ]
    : [];
  const stageLayoutText = (state.composed?.stageLayout?.modules ?? []).flatMap((m) => [m.headline ?? "", m.lead ?? ""]).join(" ");

  const cited = new Set<string>([
    ...dimensions.flatMap((d) => [...d.supportingEvidenceIds, ...d.counterEvidenceIds]),
    ...(calc ? (["bear", "base", "bull"] as const).flatMap((k) => calc.scenarios[k].evidenceIds) : []),
    ...(calc?.macroAnchors ? (state.macroEvidenceIds ?? []) : []),
    ...judgementIds,
    ...fairIds,
    ...redTeamIds,
    ...[
      ...`${sections.summary} ${sections.thesis} ${sections.expectationsGap} ${sections.catalysts.join(" ")} ${sections.counterEvidence.join(" ")} ${sections.modelNotes} ${stageLayoutText}`.matchAll(
        CITATION,
      ),
    ].map((m) => m[0]),
  ]);

  const researchDependencies = valuationPublicDependencies(state);
  for (const dependency of researchDependencies) {
    for (const id of dependency.companyEvidenceIds) cited.add(id);
  }
  const evidence = [...state.evidence.values()]
    .filter((e) => cited.has(e.evidenceId))
    .sort((a, b) => a.evidenceId.localeCompare(b.evidenceId));
  const evidenceSetHash = await sha256(JSON.stringify(evidence.map((e) => [e.evidenceId, e.contentSha256])));

  const body: Omit<ValuationPublication, "versionId" | "generatedAt"> = {
    schemaVersion: "valuation.v1",
    ticker: state.input.ticker,
    cik: state.input.cik,
    companyName: state.input.companyName,
    currency: state.input.currency,
    researchAsOf: state.researchAsOf,
    financialPeriodEnd: state.input.financialPeriodEnd,
    methodVersion,
    calculatorVersion: CALCULATOR_VERSION,
    baseInputFingerprint: state.input.fingerprint,
    evidenceSetHash,
    reportStatus,
    verdict,
    weightedScore: score,
    confidence,
    dimensions,
    quote: state.quote,
    model: calc,
    facts: state.input.facts,
    diagnostics: state.input.diagnostics,
    distributions: state.input.distributions,
    sections,
    evidence,
    gaps,
    ...(redTeamReview !== null ? { redTeamReview } : {}),
    ...(state.input.postmortem ? { postmortem: state.input.postmortem } : {}),
    ...(state.composed?.stageLayout ? { stageLayout: state.composed.stageLayout } : {}),
    ...(state.publicResearch
      ? {
          researchDependencies,
          researchContext: state.publicContextState?.composer.researchContext ?? {
            asOf: state.publicResearch.asOf,
            mappingVersions: state.publicResearch.mappingVersions,
            reports: state.publicResearch.reports.map(({ report }) => ({
              reportId: report.reportId,
              version: report.version,
              title: report.title,
              asOf: report.asOf,
              type: report.type,
              scope: report.scope.description,
            })),
            uses: [],
            gaps: state.publicResearch.gaps,
          },
        }
      : {}),
  };
  const versionId = (await sha256(JSON.stringify(body))).slice(0, 32);
  return { publication: { ...body, generatedAt: now, versionId }, evidence };
}

export async function researchValuation({
  input,
  market,
  now,
  step,
  env,
  mode,
  generatedAt = now,
  runId,
}: {
  input: ValuationInput;
  market: Pick<ValuationState, "quote" | "riskFree" | "beta" | "peerMultiples" | "multipleHistory"> & {
    macroPack?: ValuationState["macroPack"];
    equityRiskPremium?: ValuationState["equityRiskPremium"];
  };
  now: string;
  generatedAt?: string;
  step: WorkflowStepLike;
  env: AnalysisEnv;
  fetcher?: typeof fetch;
  runId?: string;
  mode: { kind: "live"; generation: number } | { kind: "snapshot"; sources: FrozenResearchSource[] };
}) {
  const generation = mode.kind === "live" ? mode.generation : null;
  const publicResearch = await step.do("valuation-public-context", () => freezeCompanyResearch(env, input.ticker, now));

  const state: ValuationState = {
    publicResearch,
    ...(mode.kind === "snapshot" ? { frozenSources: mode.sources } : {}),
    input,
    researchAsOf: now,
    now: generatedAt,
    quote: market.quote,
    riskFree: market.riskFree,
    beta: market.beta,
    macroPack: market.macroPack ?? null,
    equityRiskPremium: market.equityRiskPremium ?? null,
    peerMultiples: market.peerMultiples,
    multipleHistory: market.multipleHistory,
    evidence: new Map(),
    hits: [],
    used: { finds: 0, reads: 0, searches: 0, webReads: 0, transcripts: 0 },
    dimensions: new Map(),
    researchDone: false,
    calc: null,
    modelGaps: [],
    insufficient: null,
    assumptionsDone: false,
    redTeam: null,
    redTeamResolution: null,
    revisedAfterReview: false,
    composed: null,
    cancelled: false,
  };

  await registerManagementEvidence(state);
  await registerMacroAnchorEvidence(state);
  await registerMarketEvidence(state);

  const prior = await step.do("valuation-prior", async () => {
    const request = priorRequest(state);
    if (!request) return null;
    try {
      return { request, result: calculateValuation(request) };
    } catch {
      return null;
    }
  });

  const spec: ValuationSpec = {
    state: packState(state),
    generation,
    runId: runId ?? null,
  };

  const outcome = await runPiSession<ValuationState, ValuationState>(
    env,
    step,
    "valuation",
    spec,
    singleAgentOpening(state, prior?.request ?? null),
    `${runId ?? "valuation"}:single`,
  );

  if (outcome.state) Object.assign(state, outcome.state);
  if (state.cancelled || outcome.reason === "cancelled") return null;
  if ((outcome.reason === "failed" || outcome.reason === "budget") && !state.composed) {
    throw new Error(
      `Valuation Pi session ended (${outcome.reason}, turns=${outcome.turns}, capped=${outcome.capped}) without verified deliverables`,
    );
  }

  const phaseStatus = outcome.reason === "finished" ? "finished" : outcome.reason;
  const turns: TraceTurn[] = (outcome.turnTraces ?? []).map((t) => ({
    turn: t.step,
    action: t.tools.map((c) => c.name).join(",") || t.phase,
    input: t.thinking || t.text || t.phase,
    observation: t.tools.map((c) => c.observation ?? "").filter(Boolean).join("\n") || t.text,
  }));

  const { publication, evidence } = await assemblePublication(state, generatedAt, VALUATION_VERSION);
  return {
    phases: { research: phaseStatus, assumptions: phaseStatus, composition: phaseStatus },
    researchProgress: { collection: phaseStatus, finalization: phaseStatus },
    assumptionProgress: { configuration: phaseStatus, cases: {}, calculation: phaseStatus, revision: phaseStatus },
    publication,
    evidence,
    registeredEvidence: [...state.evidence.values()],
    turns,
    request: state.calc?.request ?? null,
    nearTermForecast: state.nearTermForecast ?? null,
    publicResearch: state.publicResearch,
    researchUses: state.publicContextState?.researchUses ?? [],
    promptSha256: await sha256(JSON.stringify({ method: VALUATION_VERSION, mode: mode.kind })),
  };
}

export async function executeValuationWorkflow(
  params: ValuationWorkflowParams,
  step: WorkflowStepLike,
  env: AnalysisEnv,
  fetcher: typeof fetch = fetch,
  runId?: string,
) {
  if (!valuationTickersFor(env).includes(params.ticker) || env.VALUATION_ENABLED === "false") {
    return { status: "superseded" as const };
  }
  const db = requireDb(env);
  const store = new ValuationStore(db, env);
  const now = await step.do("valuation-time", async () => new Date().toISOString());
  const generation = await step.do("valuation-start", async () => {
    const g = await store.advance(params.ticker, now);
    await store.noteAttempt(
      params.ticker,
      { runId: runId ?? "", status: "running", stage: "input", updatedAt: now, reportStatus: null, gaps: [], errorCode: null },
      now,
    );
    return g;
  });
  const noteTerminalAttempt = (status: "superseded" | "failed", stage: string, errorCode: string | null) => {
    const completedAt = new Date().toISOString();
    return quietly(() =>
      store.noteAttempt(
        params.ticker,
        { runId: runId ?? "", status, stage, updatedAt: completedAt, reportStatus: null, gaps: [], errorCode },
        completedAt,
        generation,
      ),
    );
  };

  try {
    const input = await step.do("valuation-input", () => buildValuationInput(env, params.ticker, now));
    if (!input || (await runFingerprint(input.fingerprint)) !== params.fingerprint) {
      await step.do("valuation-abort-input", () =>
        noteTerminalAttempt("superseded", "input", input ? "input_changed" : "missing_input"),
      );
      return { status: "superseded" as const };
    }
    const missing = input.releaseMissing;
    if (missing?.length) {
      await step.do("valuation-release-gaps", async () => {
        const at = new Date().toISOString();
        await store.noteAttempt(params.ticker, {
          runId: runId ?? "", status: "empty", stage: "input", updatedAt: at, reportStatus: "insufficient", errorCode: null,
          gaps: missing.map(field => ({ code: "missing_inputs", field, period: input.financialPeriodEnd,
            message: `${field} is unavailable for the earnings release ending ${input.financialPeriodEnd}.`, evidenceIds: [] })),
        }, at, generation, params.fingerprint);
      });
      return { status: "empty" as const, reportStatus: "insufficient" as const, reason: "Incomplete earnings release", missing };
    }

    const market = await step.do("valuation-quote", async () => {
      const at = new Date(now);
      const [quote, riskFree, beta, equityRiskPremium, closes, peerQuotes, macroPack] = await Promise.all([
        fetchReferenceQuote(params.ticker, input.currency, fetcher, at),
        fetchRiskFreeRate(input.currency, fetcher, at),
        fetchBeta(params.ticker, input.currency, fetcher, at),
        fetchEquityRiskPremium(input.currency, fetcher, at).catch(() => null),
        fetchWeeklyCloses(params.ticker, fetcher, at),
        fetchPeerQuotes(input.peers.map((p) => p.ticker), input.currency, fetcher, at),
        readLatestMacroValuationPack(db).catch(() => null),
      ]);
      const capexTtm = input.facts.find((f) => f.id === "capex_ttm")?.value ?? null;
      const ebitdaTtm = input.facts.find((f) => f.id === "ebitda_ttm")?.value ?? null;
      const subjectQuality = {
        revenueGrowthTtm: input.diagnostics.find((d) => d.key === "revenueGrowthTtm")?.value ?? null,
        operatingMarginTtm: input.facts.find((f) => f.id === "operating_margin_ttm")?.value ?? null,
        capexToEbitdaTtm: capexTtm != null && ebitdaTtm != null && ebitdaTtm > 0 ? Math.abs(capexTtm) / ebitdaTtm : null,
      };
      const peerMultiples = peerMultiplesOf(
        input.peers.map((p) => ({ ...p, price: peerQuotes[p.ticker]?.usable ? peerQuotes[p.ticker]!.price : null })),
        now.slice(0, 10),
        input.peerBasis,
        subjectQuality,
      );
      if (peerMultiples) peerMultiples.notes.push(...input.peerNotes);
      const shares =
        input.facts.find((f) => f.id === "shares_outstanding")?.value ??
        input.facts.find((f) => f.id === "shares_diluted_weighted")?.value ??
        null;
      const multipleHistory = closes && shares ? multipleHistoryOf(closes, shares, input.trailingQuarters) : null;
      return { quote, riskFree, beta, equityRiskPremium, peerMultiples, multipleHistory, macroPack };
    });

    const researched = await researchValuation({ input, market, now, step, env, mode: { kind: "live", generation }, fetcher, runId });
    if (!researched) {
      await step.do("valuation-abort-research", () => noteTerminalAttempt("superseded", "research", "superseded"));
      return { status: "superseded" as const };
    }

    const { publication, evidence, turns } = researched;
    if (!readValuationPublication(publication, params.ticker)) throw new Error("The valuation failed its public contract.");

    const published = await step.do("valuation-publish", async () => {
      const currentGen = (await store.current(params.ticker))?.request_generation ?? generation;
      if (currentGen !== generation) {
        await noteTerminalAttempt("superseded", "publish", "generation_changed");
        return { current: false, stored: false, reason: "generation moved on" };
      }
      const outcome = await store.publish(params.ticker, publication, evidence, generation, params.fingerprint, publication.generatedAt);
      const completedAt = new Date().toISOString();
      const attempt: ValuationAttempt = {
        runId: runId ?? "",
        status: publication.reportStatus === "insufficient" ? "empty" : outcome.current ? "succeeded" : "superseded",
        stage: "publish",
        updatedAt: completedAt,
        reportStatus: publication.reportStatus,
        gaps: publication.gaps,
        errorCode: null,
      };
      await store.noteAttempt(params.ticker, attempt, completedAt, generation);
      if (outcome.current) {
        await quietly(() =>
          new AiRunStore(db).saveVersion("valuation", params.ticker, { ...publication, trace: turns.slice(-80) }, publication.generatedAt),
        );
      }
      return {
        ...outcome,
        reason: outcome.current
          ? "published"
          : publication.reportStatus === "insufficient"
            ? "research incomplete; previous report retained"
            : "generation moved on",
      };
    });

    if (!published.current) {
      return {
        status: publication.reportStatus === "insufficient" ? ("empty" as const) : ("superseded" as const),
        reason: published.reason,
        trace: turns.slice(-24).map((t) => ({
          turn: t.turn,
          action: t.action,
          input: t.input.slice(0, 400),
          observation: t.observation.slice(0, 600),
        })),
      };
    }

    return {
      status: publication.reportStatus === "ready" ? ("ready" as const) : ("empty" as const),
      reportStatus: publication.reportStatus,
      verdict: publication.verdict,
      score: publication.weightedScore,
      evidence: evidence.length,
      turns: turns.length,
      versionId: publication.versionId,
    };
  } catch (error) {
    await noteTerminalAttempt("failed", "workflow", "workflow_failed");
    throw error;
  }
}
