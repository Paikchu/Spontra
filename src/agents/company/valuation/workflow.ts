import { createDoSandboxExecutor, type SandboxRpcStub } from "../../../ai/sandbox/index.ts";
import { valuationBashRecipe, type ValuationBashStage } from "./bash-recipe.ts";
import { handPolicy } from "../../../ai/pi/hand-tools.ts";
import { freezeCompanyResearch } from "../../market/shared/index.ts";
import { PUBLIC_RESEARCH_GUIDE } from "../../market/shared/index.ts";
import { readLatestMacroValuationPack } from "../../market/macro/index.ts";
import { valuationPublicResearchTools, valuationPublicResearchGate, valuationPublicDependencies } from "./public-research.ts";
import { z } from "zod";
import { effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import type { Recipe, TurnRecord } from "../../../lib/recipe.ts";
import type { PiLoaded } from "../../../ai/pi/host.ts";
import { runRecipeSession } from "../../../ai/pi/runs.ts";
import { packState, unpackState } from "../../../ai/pi/state.ts";
import { AiRunStore, quietly } from "../../../ai/runs/store.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { requireDb } from "../../../core.ts";
import { featureTickersFor } from "../../../foundation/financials/data/company-policy.ts";
import { SecModelOutputError } from "../../../ai/model-stream.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../operations.ts";
import type { WorkflowStepLike } from "../../../lib/workflow-core.ts";
import { CONFIDENCES, CONFIDENCE_RULES, DIMENSION_TEMPLATE, EXTENDED_SCENARIO_KEYS, SCORE_ANCHOR_LEVELS, VALUATION_DIMENSIONS, VALUATION_METHODS, VALUATION_STAGE_MODULES, type ModelDrivers, type RedTeamReview, type ValuationAttempt, type ValuationDimension, type ValuationDimensionKey, type ValuationEvidence, type ValuationGap, type ValuationModelResult, type ValuationPublication } from "./contract.ts";
import { CALCULATOR_VERSION, calculateValuation, dimensionCeilings, multipleHistoryOf, overallConfidence, peerMultiplesOf, verdictOf, weightedScore, type CalcRequest } from "./runtime/calculator.ts";
import { horizonFor, priorRequest as priorOf } from "./runtime/prior.ts";
import { managementCapexShape, managementFactsOf } from "./runtime/management.ts";
import { readValuationPublication } from "./runtime/read.ts";
import { rpoBuckets, rpoBucketSpan } from "../../../lib/findings-runtime.ts";
import { buildValuationInput, type ValuationInput } from "./input.ts";
import { blumeAdjustBeta, fetchBeta, fetchEquityRiskPremium, fetchPeerQuotes, fetchReferenceQuote, fetchRiskFreeRate, fetchWeeklyCloses } from "./market.ts";
import { ValuationStore } from "./store.ts";
import { ASSUMPTION_TOOLS, CITATION, COMPOSE_TOOLS, RESEARCH_BUDGET, RESEARCH_TOOLS, VALUATION_CASE_TOOLS, excerptOf, factLine, goingConcernOf, impliedThreshold, registerMacroAnchorEvidence, registerManagementEvidence, registerMarketEvidence, valuationTools, type RedTeam, type ValuationState, type FrozenResearchSource, type ValuationCaseKey } from "./tools.ts";

/** Changing the prompts, the tools, the calculator or the publication contract reassesses every switched-on company once. */
export const VALUATION_VERSION = "valuation.v16";
export type ValuationWorkflowParams = { ticker: string; fingerprint: string };
const BUDGET = { research: { turns: 24, wallMs: 40 * 60_000 }, researchFinalize: { turns: 8, wallMs: 12 * 60_000 }, configure: { turns: 4, wallMs: 10 * 60_000 }, valuationCase: { turns: 8, wallMs: 15 * 60_000 }, assume: { turns: 12, wallMs: 20 * 60_000 }, revise: { turns: 6, wallMs: 10 * 60_000 }, compose: { turns: 6, wallMs: 12 * 60_000 } };
const MODEL_BUDGET_MS = 5 * 60_000;

export function valuationTickersFor(env: Parameters<typeof featureTickersFor>[0]): string[] {
  return featureTickersFor(env, "valuation");
}

/** What a run would write from: the material pack's fingerprint under this method version, so a method change reassesses too. */
export const runFingerprint = (inputFingerprint: string) => sha256(JSON.stringify({ method: VALUATION_VERSION, calculator: CALCULATOR_VERSION, input: inputFingerprint }));

/** The state a run would write from now; null while the company has no complete statement. */
export async function valuationFingerprint(env: AnalysisEnv, ticker: string): Promise<string | null> {
  const input = await buildValuationInput(env, ticker, new Date().toISOString());
  return input ? runFingerprint(input.fingerprint) : null;
}

const pct = (v: number | null | undefined) => v == null ? "n/a" : `${(v * 100).toFixed(1)}%`;
const anchorLine = (key: ValuationDimensionKey) => `${key}${DIMENSION_TEMPLATE[key].phase === "assumptions" ? " (assumptions phase)" : ""}: ${DIMENSION_TEMPLATE[key].anchors.join(" / ")}`;
/** The fixed template from the contract, so the rubric the researcher scores against is the one the page shows. */
const READER_LANGUAGE = `All rationales, gaps, next checks and report sections are read by investors. Use plain financial names, never JSON identifiers (for example debtDueCoverage or cashRunwayYears), internal snake_case fact keys (for example revenue_ttm, revenue_quarter, ebitda_ttm, da_ttm, nopat_ttm, invested_capital, rpo_total, shares_diluted_weighted, net_debt), internal fact/validation sets, tool budgets or workflow stages. Only registered evidence passage ids ([e1a2b3c4d5]) may appear in brackets in prose; keep fact ids inside structured tool id arrays only. Explain which financial information is missing or not applicable and how that limits the conclusion. If the assessment itself is unfinished, say so without implying the company failed to disclose data. Do not invent a financial reason for a technical interruption. Preserve qualifications, units, dates and citations. Use the prepared net-debt and leverage figures and state beside their first appearance that operating lease liabilities are excluded because rent remains an operating expense. Keep debt due within twelve months separate from later maturity buckets. Debt coverage here is cash divided by debt due within twelve months; any measure adding trailing free cash flow needs its own name and formula. Preserve the disclosed RPO recognition windows: a 24-month share is not a 12-month share. Annual amounts obtained by uniform allocation are modelling assumptions, not disclosed annual recognition, cash collection or guaranteed revenue. An unknown annual split stays unknown.`;

const SCORING = `${READER_LANGUAGE}
Score each dimension 0–10 in 0.5 steps against these anchors (${SCORE_ANCHOR_LEVELS.join(" / ")}):
${VALUATION_DIMENSIONS.map(key => `- ${anchorLine(key)}`).join("\n")}
Confidence: ${CONFIDENCES.map(c => `${c} = ${CONFIDENCE_RULES[c]}`).join("; ")}.
Do not give 5 for uncertainty: say what is known, what is not, and score null with a gap when the material is missing.`;

const RESEARCH_SYSTEM = `You research one listed company for a valuation assessment. Everything you conclude must rest on evidence you read in this run: filing passages (a filing analysis's quoted passages included), call excerpts, or anchored business-guide / business-breakdown passages, registered with an id like [e1a2b3c4d5], or the validated facts listed by id (pass fact ids in the tool's evidence id arrays, and cite only [e1a2b3c4d5] evidence passage ids in bracketed prose citations). A finding or an analysis's conclusion is not evidence; only a registered passage is. Assumptions are never disclosures.
Work the four research dimensions: businessQuality, growthExecution, financialResilience, mispricingCatalysts.
Synthesize Spontra's internal cross-agent intelligence layers FIRST before diving into raw filings:
1. Call read_business_guide (overview, then targeted businessId calls for key segments) to absorb segment P&L, margin trajectory, +100bps EBIT sensitivities, investment roles, momentum, and variant perception.
2. Call read_company_memory to review active/provisional analytical memory items (next tests, falsifiers) and prior valuation postmortem calibration lessons so you test open hypotheses and avoid repeating past forecast biases.
3. Call read_earnings_stream for the merged Living Topic earnings and event timeline, read_published_filing_report for the most recently published filing reports and their investment chains, and read_business_tree for revenue-line structure.
4. Then verify material numbers, segment footnotes, RPO/commitments, debt maturities, debt coupons/interest expense (in the debt or other-income footnote whenever trailing interest expense is missing from the prepared facts), lease classification, share counts/dilution, going-concern language, and management guidance directly in primary SEC filings (search_filing_markdown, read_filing_markdown, find_filing_tables, read_filing_table) and earnings call transcripts (read_transcript). If newer filings supersede an older analysis or memory item, trust the newer primary disclosure and explain any unresolved gap. Treat counter-evidence first. A company scenario value is not the incremental effect of a filing.
The diagnostics listed in the opening message were computed by code from the facts; each dimension's rationale must answer the ones that bear on it (ROIC, accruals, cash conversion, dilution, leverage, coverage) by name.
A rationale is at most 1000 characters: the judgement first, then the two or three facts that decide it with their [e1a2b3c4d5] evidence ids. Each dimension is read standalone in the five-dimension radar inspector when selected, so make each dimension's rationale self-contained and state the relevant diagnostic figures directly in plain language.
When submitting financialResilience, assess goingConcern from the current disclosures: unresolved means substantial doubt remains; resolved requires explicit evidence that completed mitigation alleviates it; unknown means the evidence does not establish either. Quote the registered passage and explain the assessment in the dimension rationale. Planned refinancing alone does not resolve risk; a generic risk-factor mention or a missing document alone does not establish it. Reconcile older warnings with newer disclosures. An unresolved assessment limits financialResilience to 7.5.
${SCORING}
Selective web search (search_evidence, then read_web_evidence) is only for what Spontra's internal layers and SEC filings do not carry: a market event after the newest filing, an untracked peer's own disclosure, sell-side consensus verification, or industry context; internal layers and primary filings always come first, and a search snippet is never evidence. Call submit_dimension for each of the four, then finish_research. Budget: ${RESEARCH_BUDGET.reads} filing reads, ${RESEARCH_BUDGET.finds} finds, ${RESEARCH_BUDGET.transcripts} call reads, ${RESEARCH_BUDGET.searches} searches, ${RESEARCH_BUDGET.webReads} web reads. Keep tool arguments small; never ask for a whole filing.`;

const FINALIZE_RESEARCH_SYSTEM = `Finish the recorded research conclusions using only the validated financial facts and evidence excerpts already registered in this run. Evidence collection is closed: no new sources, network reads or later information are available. Complete the missing businessQuality, growthExecution, financialResilience and mispricingCatalysts dimensions, then call finish_research. Retain the already accepted dimensions unless a registered passage requires a correction. A missing basis requires a null score and a concrete gap; do not invent evidence or assign a default score to finish.
Use read_valuation_evidence to reread exact passages before quoting them. financialResilience requires goingConcern: unresolved for current substantial doubt not alleviated by completed mitigation, resolved only with explicit evidence of completed mitigation, unknown when the available evidence does not establish either. Cite its evidence IDs in the dimension, copy quotes verbatim and keep the goingConcern rationale within 800 characters. Unresolved risk caps financialResilience at 7.5. Answer the supplied financial diagnostics in the relevant rationales.
${SCORING}`;

function openingResearchFinalization(state: ValuationState): string {
  const keys = VALUATION_DIMENSIONS.filter(key => key !== "valuationSafety");
  return [
    `Company ${state.input.ticker}; information cutoff ${state.researchAsOf}. Evidence collection reached its budget; only recording conclusions remains.`,
    `Missing dimensions: ${keys.filter(key => !state.dimensions.has(key)).join(", ") || "none; finish_research is still required"}.`,
    `Accepted dimensions: ${JSON.stringify([...state.dimensions.values()])}`,
    `Recorded going-concern assessment: ${JSON.stringify(state.goingConcern ?? null)}`,
    `Financial diagnostics: ${JSON.stringify(state.input.diagnostics)}`,
    `Registered evidence directory (read_valuation_evidence returns full excerpts):\n${[...state.evidence.values()].map(e => `[${e.evidenceId}] ${e.title}: ${excerptOf(e)}`).join("\n")}`,
    "Submit the missing dimensions, explicitly recording null and the evidence gap where necessary, then finish_research. Do not set valuationSafety in this phase.",
  ].join("\n\n");
}

export const ASSUME_SYSTEM = `${READER_LANGUAGE}
Reflect verified changes from the latest filing in the relevant scenario assumptions. Explain the financial driver that changed and cite the evidence recorded in research. Keep a material but unquantified change as a risk or scenario condition until it has a supported model input.
Sensitivity changePercent is the percentage change from the standalone base model value; perShare is the resulting stressed value. Describe the percentage as a change, and keep it separate from both the resulting per-share amount and the method-weighted base value.
You set the valuation model's assumptions for one listed company. Submit common parameters with configure_valuation, then submit each complete operating path through its own set_*_case tool. calculate_prepared_valuation takes no arguments and computes the assembled model using fixed code. Every required field still needs a value and its rationale; nothing is defaulted or copied into a missing case. Submit only the part requested in this stage, with concise one- or two-sentence rationales; do not try to emit all five paths in a single reply or mentally calculate their values. One discount rate for all scenarios, each component (risk-free, beta, equity risk premium; cost of debt, tax rate, equity weight for WACC) with its value, its named source and evidence or fact ids. Risk goes into the scenarios' cash flows, not into separate rates.
All money and share-count inputs use full base units, never billions or millions: copy the exact values shown by read_financials (for example 64076000000 USD, not 64.076). Rates are decimals. Use read_valuation_evidence to reread registered e... excerpts; read_financials accepts fact ids only.
Use the same capital-cost components across all scenarios. Cite the registered market-input evidence ids supplied in the opening message for discountRate.riskFree, discountRate.beta, and discountRate.equityRiskPremium (and explain any deviation from the sourced ERP benchmark). When both raw historical beta and Blume-adjusted beta (0.67×raw + 0.33×1.0) are supplied, evaluate whether mean-reversion toward market beta is appropriate for the business's maturity and leverage, and cite your choice in discountRate.beta.source. The fixed calculator discounts FCFF and enterprise-value references at WACC, and a forward P/E equity-price reference at the cost of equity derived from those same components; these value different capital claims. Do not invent a separate rate for a more optimistic scenario.
Model: asset-holding entity asset_nav, REIT affo, bank or insurer residual_income, any other operating company fcff with a driver path (revenue growth, operating margin including stock compensation, tax rate, sales-to-capital) over 5–10 years and a value-driver terminal (terminal growth at most 3% and below the risk-free rate; terminal ROIC at or above the discount rate unless you say why). Never choose a model for a higher value.
Multi-segment FCFF & structural drivers:
- When a company discloses distinct operating segments with divergent growth or margin profiles (see the Business Guide segment digest and SEC segment footnote), model segment-driven FCFF via drivers.segments (each with id, name, trailing revenue0, yearly revenueGrowth and operatingMargin matching the horizon, rationale, and evidenceIds) plus drivers.unallocatedEbit when corporate/unallocated costs exist. The sum of segments[].revenue0 must match revenue0 within 1%, and keep path.revenueGrowth and path.operatingMargin aligned with the implied consolidated blend.
- Use drivers.sotpAdjustments ONLY for evidenced non-operating or incubated options excluded from operating FCFF (such as standalone minority stakes, unconsolidated ventures, or ring-fenced options with verifiable third-party valuation or disclosure basis). Never double-count assets already reflected in operating cash flows or bridge.nonOperatingAssets; every adjustment must carry name, basis, equityValue, rationale, and evidenceIds.
- Use drivers.sharePath (annualNetChange array, positive for net dilution and negative for net share buybacks, with rationale and evidenceIds) when net share issuance (SBC dilution, ATM programs, convertibles) or net repurchases materially change the diluted share count across the forecast. This models economic share evolution without double-counting SBC inside operating margin.
- Use drivers.interestPath (yearly interest expense array in full base units across all modeled cases) when a heavy capex build, debt issuance, refinancing, or deleveraging materially shifts future interest expense relative to trailing interest for forward P/E. Supplying an evidenced interestPath unlocks pe_forward even when trailing interest expense is absent from structured XBRL facts, and pe_forward captures capex depreciation through EBIT better than unadjusted EV/EBITDA during heavy build phases.
Build phase (capex far above depreciation, cash flow negative): use 7–10 years and prefer explicit capitalPlan arrays so construction, depreciation and working-capital needs need not coincide with revenue growth. In explicit mode omit salesToCapital/buildCapex: FCFF is NOPAT + depreciation − capex − workingCapitalChange; maintenance capex does not vanish in the final year. If only an implicit plan is supported, use salesToCapital with buildCapex for investments ahead of revenue (that extra build must end within the horizon). Explain the transition into terminal growth/ROIC and give terminalOperatingMargin only with a normalization basis. Compare the base path with the disclosed RPO schedule and explain departures; a schedule is not guaranteed cash, and a stress case may include delayed or cancelled conversion. Never lift a forecast solely to match an anchor. Copy revenue0, shares and the bridge from the facts (debt + finance leases + preferred + minority as claims under operating_expense treatment); the calculator checks them and rejects a mismatch.
Three researched scenarios (bear, base, bull): one coherent story each with narrative, triggers, invalidation, evidence ids and, under assumptions, why the revenue, margin and capex paths run as they do, each with evidence; a faster bull case reinvests at least as much; margins above history need a reason. Review any prior postmortem calibration takeaways so recurring optimism or pessimism biases are corrected.
Normal fair-value bounds: fairValueBasis is required in configure_valuation. When the evidence supports a normal operating range, give {status: "available", kind: "normal_cases", rationale, evidenceIds}; submit the full lower and upper paths separately with set_lower_case and set_upper_case. Lower and upper are complete independently researched operating paths with the same fields as a scenario, and the existing base is their central case. Explain what ordinary demand, execution, margin and capital-spending uncertainty sets each bound. They share the base model, horizon, discount rate, bridge, shares and method weights; do not include probabilities. Do not rename bear/bull, copy their endpoints, take a fixed percentage around the base or price, or use management's plan or a 12-month analyst target as an automatic bound. Price is compared only after the values are calculated. If the evidence cannot establish normal bounds, use {status: "unavailable", reason, evidenceIds} and name the missing basis. A positive-weight method must apply on all normal paths; revise shared weights with evidence or declare the normal range unavailable.
Methods and weights. The calculator values each scenario three ways and weighs them as you judge: dcf discounts the company's own projected cash flows and is sensitive to the terminal value and to build capex; ev_ebitda_forward and pe_forward apply the peers' trailing multiples to the path's year-N EBITDA and core EPS, so they carry how the market prices comparable growth and returns after the forecast and check the terminal value. Account for the peer quality spread (subject TTM growth, operating margin, and CapEx/EBITDA intensity vs peer medians) when judging methodWeights from the business, its life-cycle stage, a capex or build phase, backlog and RPO, the margin path and the industry outlook, with a rationale citing evidence for each; when post-year-N CapEx/EBITDA materially exceeds peers or stays elevated in a heavy build phase, unadjusted ev_ebitda_forward omits ongoing capital intensity beyond year N and can inflate fair value relative to dcf — give dcf primary weight (typically 70–85%, or balance with pe_forward when unlocked) and cap ev_ebitda_forward modestly (typically ≤20–25%), explicitly explaining the CapEx-intensity spread; the three must sum to 1; there are no bounds and no default, and a method you leave at 0 while it is usable is flagged for its rationale. A method the calculator cannot apply (no peers, EBITDA or EPS not positive, an equity-level model) still needs a weight (0) with the reason.
Scenario probabilities. Give scenarioProbabilities for bear, base, management and bull, each with a rationale and evidence, summing to 1. When the opening lists management targets, the calculator builds the management scenario from them by code (the cited revenue, margin, capex and cash-flow targets on your rate, shares, bridge, horizon, tax and sales-to-capital) and its probability must cite those target evidence ids: judge from delivery to date, backlog cover and the capital needed how likely management's own plan is. Without a target set, management is 0 with the rationale "no target set". The expected value is the probability-weighted value over the four; the central case stays your researched base.
Management comparison: when targets exist, managementComparison explains the gap between your base path and them (the figures are computed; a discount to management is normal, the explanation says why); otherwise null. Consensus: a sell-side consensus target you read on a registered page goes in as consensus {status: "cited", …, source}; otherwise {status: "unavailable", reason} says why none could be cited. It is compared and flagged, never copied. Dilution reserve: a treasury-stock estimate if the equity note was read, else 0 with the reason. midYear and forwardYears (the year the multiples apply to, usually 3) are yours to set.
After calculate_prepared_valuation read each scenario's DCF and weighted value, the expected value, the cross-check, the gates and the market-implied growth (every per-share value is twelve months forward: the present value rolled at the discount rate, which the normal bounds and the management scenario share); a failed gate means revise only the affected part and calculate again. Any accepted change invalidates the previous calculation, valuationSafety and next-quarter forecast, so confirm them again after the final calculation. Then submit valuationSafety (anchors: ${DIMENSION_TEMPLATE.valuationSafety.anchors.join(" / ")}) and finish_assumptions. If the facts cannot support any model, declare_model_insufficient.`;

export const REVISE_SYSTEM = `${READER_LANGUAGE}
You are in the bounded Investment Committee Red-Team revision pass. An independent counter-evidence reviewer has audited your model and identified its weakest assumptions and any decisive counter-evidence.
Inspect the cited passages (read_valuation_evidence, read_financials, and where available read_business_guide / read_company_memory) and judge rigorously:
1. If the Red Team exposed an unaddressed factual contradiction, optimistic bias, segment/capex inconsistency, dilution/interest omission, or improperly constructed normal bounds: revise ONLY the affected parameters via configure_valuation or the specific set_*_case tool(s), run calculate_prepared_valuation({}), re-submit valuationSafety via submit_dimension (and submit_next_quarter_forecast if required in historical mode), then call confirm_redteam_resolution({ revised: true, resolutionSummary }).
2. If the existing model already incorporates the risk appropriately in its operating paths, normal bounds, or scenario probabilities: do NOT make cosmetic changes. Call confirm_redteam_resolution({ revised: false, resolutionSummary }) citing the specific [e1a2b3c4d5] evidence IDs explaining why the model stands.
Keep resolutionSummary concise (20–1200 characters), plain financial language, citing only registered evidence IDs.`;

export const COMPOSE_SYSTEM = `${READER_LANGUAGE}
You write the valuation report from the recorded research, the calculated model (including segment breakdowns, SOTP adjustments, dynamic share paths, 2D market-implied growth/margin frontier, 5×5 sensitivity grid, peer quality spread, and prior-version valuation bridge when present), its cross-check and gates, prior postmortem calibration, and the adversarial red-team review & resolution. Use only figures from the facts or the calculation, exactly as given; negative modelled equity is a shortfall after senior claims, not a tradable negative share price, and a non-positive normal band cannot support a price-position conclusion; cite evidence ids in brackets.
The fundamental valuation stage is a single-page Agent-directed memo (no tabs). Share Price, Verdict, Margin of Safety / Expected Upside / Downside Coverage KPIs, and the 12-Month Normal Fair-Value Band (with your concise summary) remain anchored at the top. Below that anchor, you direct the page by authoring stageLayout (schemaVersion: "valuation-stage-layout.v1"): choose which modules from [${VALUATION_STAGE_MODULES.join(", ")}] appear (each id at most once), set their exact top-to-bottom reading order for this specific issuer, mark the 3–5 highest-signal modules carrying the investment debate as presentation: "expanded" (emphasis: "primary" for the 1–2 headline decision modules, "standard" for the rest) and keep secondary supporting modules compact as presentation: "collapsed" (emphasis: "supporting"), and optionally provide a concise company-tailored headline (2–80 characters, plain financial language) and one-line lead (4–220 characters) summarizing the takeaway of that module. Omit any module whose underlying data is empty or unavailable (for example valuation_bridge without a prior-version bridge, postmortem without calibration entries, sensitivity without a grid or sensitivities, or triangulation without multi-method values). Your prose must synthesize judgment cleanly without dumping raw tables already shown by the charts. State each fact cleanly once where it matters most.
summary (at most 700 characters): three or four sentences. The position of the reference close against the normal band with its date; the one reason the value is where it is; the one thing that would break it. No list of scenarios, gates or assumptions. If fairValueRange is unavailable, say the price position cannot be established and name the gap; never substitute the bear/bull range or the football field. Every value in the model is the equity's value twelve months after the research date (the present-value model rolled forward at its discount rate), so the reference close is compared with where the value is expected to stand in twelve months; say so once. It is not a price prediction, a confidence interval or a judgement derived from the research score.
thesis (at most 4000 characters): four parts, each with its run-in heading: PUBLIC FACTS (the statements, stated once), MANAGEMENT GUIDANCE (the company's targets, not your forecast), RESEARCH ASSUMPTIONS (yours — including segment growth/margin mix, capex/reinvestment, SOTP options, and dynamic share or interest paths where modelled — and how they differ from guidance) and WHERE THE VALUE COMES FROM, the longest part: a complete account of how the value is built, from segment operating drivers through each method to the normal band and the expected value, which segment, method or scenario carries the value and why, where the methods disagree and what that disagreement means, what moved the base value relative to the prior publication if a valuation bridge exists, and what the sensitivity grid and weakest assumption show if key drivers fail. Argue from the recorded weight and probability reasons without repeating them. Separate public facts, management guidance and research assumptions.
expectationsGap (at most 1600 characters): what the price is paying for, integrating the 2D market-implied growth/margin frontier (how much margin expansion vs revenue growth the price demands) and the peer quality spread (whether subject growth and operating margins justify a premium or discount to peer multiples); a base more than 50% from the consensus or the price is decomposed. Say plainly when the market-implied path already matches the base case.
catalysts (at most four): dated events with their window and the figure they settle. nextChecks (at most four): the observable that would confirm or break each key assumption, none already named as a catalyst. counterEvidence (at most four): the strongest arguments against the case — incorporating the Red-Team audit's findings and resolution — with the evidence.
modelNotes (at most 1000 characters): only what the recorded rationales do not say: what each flagged gate means for the value, key sensitivity-grid inflection risks, valuation-bridge methodology notes, postmortem calibration adjustments, red-team revision outcome, and any judgement the figures hide. Never repeat the method, probability, management or consensus rationales.
Set coreLogicFailed only when the evidence shows the long-term thesis has failed; decisiveCounterEvidence when a counter-argument remains unanswered even after any red-team revision pass. Call compose_valuation (including stageLayout), then finish_valuation.`;

const NUDGE = "Reply with a tool call; prose alone is not recorded.";

function rpoTimingText(input: Pick<ValuationInput, "rpo" | "facts">): string {
  const rpo = input.rpo;
  if (!rpo) return "RPO recognition timing is not available in the prepared data.";
  const annual = input.facts.find(fact => fact.id === "rpo_next_12m_share");
  const windows = rpoBuckets(rpo).map(bucket => `${bucket.share == null ? "share unknown" : `${bucket.share}%`} ${rpoBucketSpan(bucket)}${bucket.to == null ? "; end unknown" : ""}`).join("; ");
  return `RPO recognition windows as of ${rpo.asOf}, total ${rpo.total} ${rpo.currency}: ${windows}. ${annual ? `The disclosed twelve-month share is ${pct(annual.value)}.` : "No twelve-month share is disclosed in these windows; do not invent one by halving a multi-year share."} Annual allocations inside these windows are assumptions; read the original revenue note for any timing not structured here.`;
}

const compactMoney = (v: number | null | undefined) => v == null ? "n/a" : Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v.toFixed(2);

function businessGuideDigest(input: ValuationInput): string {
  const guide = input.businessGuide;
  if (!guide?.businesses?.length) return "";
  const outlook = guide.companyOutlook
    ? `Outlook (${guide.companyOutlook.signal} / ${guide.companyOutlook.signalLabel}): ${guide.companyOutlook.verdict}${guide.companyOutlook.variantPerception ? ` | Variant: ${guide.companyOutlook.variantPerception}` : ""}`
    : "";
  const segments = guide.businesses.map(b =>
    `  - ${b.businessId} (${b.title}): rev ${compactMoney(b.revenue)}${b.revenueSharePct != null ? ` (${b.revenueSharePct.toFixed(1)}%)` : ""}${b.yoyGrowthPct != null ? `, YoY ${b.yoyGrowthPct >= 0 ? "+" : ""}${b.yoyGrowthPct.toFixed(1)}%` : ""}, OPM ${b.operatingMarginPct != null ? `${b.operatingMarginPct.toFixed(1)}%` : "n/a"}${b.margin100bpsAnnualEbitImpact != null ? `, +100bps=${compactMoney(b.margin100bpsAnnualEbitImpact)}` : ""}${b.investmentRole ? `, role=${b.investmentRole}` : ""}${b.momentumSignal ? `, ${b.momentumSignal}` : ""}`,
  ).join("\n");
  return [
    `Business Guide available (period ${guide.periodEnd}, version ${guide.publicationVersion}; inspect with read_business_guide):`,
    outlook,
    segments,
  ].filter(Boolean).join("\n");
}

function memoryAndPostmortemDigest(input: ValuationInput): string {
  const items = input.memoryItems ?? [];
  const postmortem = input.postmortem ?? [];
  if (!items.length && !postmortem.length) return "";
  const lines: string[] = [];
  if (items.length) {
    lines.push(`Analytical memory (${items.length} active/provisional items; call read_company_memory for full tests & falsifiers):`);
    for (const item of items.slice(0, 4)) {
      lines.push(`  - [${item.topicKey}] (${item.memoryType}) ${item.statement.slice(0, 180)}`);
    }
  }
  if (postmortem.length) {
    lines.push(`Prior valuation postmortem calibration (${postmortem.length} metrics):`);
    for (const entry of postmortem) {
      const errStr = entry.metric === "operating_margin"
        ? `${entry.error >= 0 ? "+" : ""}${(entry.error * 100).toFixed(1)}pp`
        : `${entry.error >= 0 ? "+" : ""}${(entry.error * 100).toFixed(1)}%`;
      lines.push(`  - ${entry.metric} (${entry.priorPeriodEnd} → ${entry.realizedPeriodEnd}): error ${errStr} — ${entry.takeaway}`);
    }
  }
  return lines.join("\n");
}

function earningsStreamDigest(input: ValuationInput): string {
  const stream = input.earningsStream ?? [];
  if (!stream.length) return "";
  const head = stream.slice(0, 2).map(item => `${item.isEarnings ? "Earnings" : "Event"} ${item.filingDate}: ${item.headline.slice(0, 140)}`).join("; ");
  return `Living Topic earnings & event stream: ${stream.length} recent items (call read_earnings_stream). Latest: ${head}.`;
}

function peerQualityDigest(peers: ValuationState["peerMultiples"]): string {
  if (!peers) return "";
  const parts: string[] = [];
  if (peers.qualitySpread) {
    const q = peers.qualitySpread;
    parts.push(`Peer quality spread: subject TTM growth ${pct(q.subjectGrowth)} vs peer median ${pct(q.peerMedianGrowth)}; subject TTM operating margin ${pct(q.subjectMargin)} vs peer median ${pct(q.peerMedianMargin)}; subject CapEx/EBITDA ${pct(q.subjectCapexToEbitda)} vs peer median ${pct(q.peerMedianCapexToEbitda)}.`);
  }
  if (peers.peerQuality?.length) {
    parts.push(`Peer quality detail: ${peers.peerQuality.map(p => `${p.ticker} (growth ${pct(p.revenueGrowthTtm)}, OPM ${pct(p.operatingMarginTtm)}, CapEx/EBITDA ${pct(p.capexToEbitdaTtm)}, EV/EBITDA ${p.evToEbitda != null ? `${p.evToEbitda.toFixed(1)}x` : "n/a"}, P/E ${p.peRatio != null ? `${p.peRatio.toFixed(1)}x` : "n/a"})`).join("; ")}.`);
  }
  return parts.join("\n");
}

function sensitivityGridDigest(grid: ValuationModelResult["sensitivityGrid"]): string {
  if (!grid) return "";
  const cells: Array<{ row: string; col: string; value: number }> = [];
  grid.values.forEach((row, rIdx) => row.forEach((val, cIdx) => {
    if (val != null && Number.isFinite(val)) cells.push({ row: grid.rowLabels[rIdx] ?? `r${rIdx}`, col: grid.colLabels[cIdx] ?? `c${cIdx}`, value: val });
  }));
  if (!cells.length) return "";
  const sorted = [...cells].sort((a, b) => a.value - b.value);
  const low = sorted[0]!, high = sorted[sorted.length - 1]!;
  const midR = Math.floor(grid.rowLabels.length / 2), midC = Math.floor(grid.colLabels.length / 2);
  const center = grid.values[midR]?.[midC];
  return `Sensitivity grid (${grid.rowFactor} × ${grid.colFactor}): min ${low.value.toFixed(2)} at (${low.row}, ${low.col}), center ${center != null ? center.toFixed(2) : "n/a"}, max ${high.value.toFixed(2)} at (${high.row}, ${high.col}).`;
}

export function openingResearch(state: ValuationState): string {
  const { input } = state;
  const dist = input.distributions.map(d => `${d.factor}: min ${pct(d.min)} · p25 ${pct(d.p25)} · median ${pct(d.median)} · p75 ${pct(d.p75)} · max ${pct(d.max)} (${d.periods.length} years, latest ${d.periods.at(-1)?.periodEnd})`).join("\n");
  const diag = input.diagnostics.map(m => `${m.key}: ${m.value == null ? `n/a${m.note ? ` (${m.note})` : ""}` : m.unit === "percent" ? pct(m.value) : m.unit === "x" ? `${m.value.toFixed(2)}x` : m.unit === "years" ? `${m.value.toFixed(1)} years` : m.value.toFixed(2)} — ${m.label}`).join("\n");
  return [
    `Company: ${input.companyName} (${input.ticker}${input.cik ? `, CIK ${input.cik}` : ""}). Statements in ${input.currency}; newest complete quarter ${input.financialPeriodEnd}; income model ${input.incomeModel}. Research date ${state.researchAsOf.slice(0, 10)}.`,
    state.quote ? `Reference close ${state.quote.price} ${state.quote.currency} on ${state.quote.priceDate}${state.quote.usable ? "" : ` (not usable: ${state.quote.limitations.join("; ")})`}.` : "No reference quote.",
    `Facts (id | label | value | period | basis):\n${input.facts.map(factLine).join("\n")}`,
    rpoTimingText(input),
    input.missing.length ? `Missing required facts: ${input.missing.join(", ")}.` : "",
    `Company history by factor:\n${dist || "none"}`,
    `Diagnostics computed from the facts:\n${diag}`,
    !state.frozenSources ? businessGuideDigest(input) : "",
    !state.frozenSources ? memoryAndPostmortemDigest(input) : "",
    !state.frozenSources ? earningsStreamDigest(input) : "",
    state.frozenSources ? `Frozen original documents: ${state.frozenSources.length}; use list_snapshot_sources to choose the documents and read_snapshot_source to register evidence.` : `Readable filings: ${input.documents.length} (list_filings). Calls: ${input.transcripts.length ? input.transcripts.map(t => `${t.id} (${t.title}, FY${t.fiscalYear} Q${t.fiscalQuarter})`).join("; ") : "none"}.`,
    !state.frozenSources && input.filingReports?.length ? `Published filing reports (most recently published first): ${input.filingReports.map(report => `${report.accession} v${report.version}`).join(", ")}. Read with read_published_filing_report.` : "",
    managementText(state),
    state.frozenSources ? "Start with list_snapshot_sources or find_snapshot_passages." : "Start by synthesizing Spontra's internal layers (read_business_guide, read_company_memory, read_earnings_stream, read_published_filing_report, read_business_tree), then verify primary disclosures with list_filings, read_filing_markdown, find_filing_tables/read_filing_table, and read_transcript.",
  ].filter(Boolean).join("\n\n");
}

/** The facts the models read, one line each; the research opening already carried the rest. */
const MODEL_FACTS = ["revenue_ttm", "operating_income_ttm", "net_income_ttm", "cfo_ttm", "capex_ttm", "da_ttm", "sbc_ttm", "interest_expense_ttm", "ebitda_ttm", "cash", "investments", "debt", "leases", "finance_leases", "operating_leases", "other_senior_claims", "finance_lease_debt_overlap", "preferred_stock", "minority_interest", "equity", "net_debt", "invested_capital", "shares_diluted_weighted", "shares_outstanding", "operating_margin_ttm", "effective_tax_rate_ttm", "fcf_ttm", "rpo_total", "rpo_next_12m_share"];

/** Management's cited targets with the evidence ids that carry them, one line per target; empty without a target set. */
export function managementText(state: ValuationState): string {
  const set = state.input.management;
  if (!set) return state.input.managementNotes?.length ? `Management targets: none used (${state.input.managementNotes.join("; ")}).` : "";
  const ids = [...state.evidence.values()].filter(e => e.documentId === `management:${state.input.ticker}`).map(e => `${e.evidenceId} (${e.publishedAt})`);
  const amount = (t: typeof set.targets[number]) => t.unit === "ratio" ? pct(t.value) : t.unit === "per_share" ? t.value.toFixed(2) : `${(t.value / 1e9).toFixed(1)}B`;
  const lines = set.targets.map(t => `FY${t.fiscalYear} ${t.metric === "segment_revenue" ? `${t.segment} revenue` : t.metric.replace("_", " ")} ${t.kind === "floor" ? "≥ " : t.kind === "ceiling" ? "≤ " : ""}${amount(t)}${t.basis === "non_gaap" ? " non-GAAP" : ""}${t.kind === "derived" ? " (derived)" : ""}`);
  return `Management targets (cited, fiscal year ends month ${set.fiscalYearEndMonth}, as of ${set.asOf}; evidence ${ids.join(", ") || "registered at the start of the run"}):\n${lines.join("\n")}`;
}

function openingAssume(state: ValuationState, prior: CalcRequest | null): string {
  const { input } = state;
  const dims = [...state.dimensions.values()].map(d => `${d.key}: ${d.score ?? "null"} (${d.confidence}) — ${d.rationale.slice(0, 300)}`).join("\n");
  const evidence = [...state.evidence.values()].slice(0, 28).map(e => `[${e.evidenceId}] ${e.title} › ${e.path ?? ""}: ${excerptOf(e).slice(0, 120)}`).join("\n");
  const rawBeta = state.beta ? (state.beta.rawBeta ?? state.beta.beta) : null;
  const blumeBeta = state.beta ? (state.beta.blumeBeta ?? blumeAdjustBeta(rawBeta!)) : null;
  const macroAnchorLine = state.macroPack
    ? `Macro Valuation Pack (${state.macroPack.asOf}, regime=${state.macroPack.regime}, evidence=${state.macroEvidenceIds?.join(", ") || "registered"}): 10Y Rf=${state.macroPack.discountAnchors.riskFree10y != null ? pct(state.macroPack.discountAnchors.riskFree10y) : "n/a"}, Implied ERP=${pct(state.macroPack.discountAnchors.impliedErp)}, BBB OAS=${state.macroPack.discountAnchors.bbbOasBps ?? "n/a"}bps, HY OAS=${state.macroPack.discountAnchors.hyOasBps ?? "n/a"}bps, Long-Run Nominal Growth=${pct(state.macroPack.growthAnchors.longRunNominalGrowth)}, Terminal Ceiling=${pct(state.macroPack.growthAnchors.terminalGrowthCeiling)}.`
    : "";
  const rates = [
    state.riskFree ? `Risk-free (${state.riskFree.label}, ${state.riskFree.date}): ${pct(state.riskFree.value)}${state.marketEvidenceIds?.riskFree ? ` [evidence ${state.marketEvidenceIds.riskFree}]` : ""}` : "Risk-free rate: none sourced for this currency; give one with a source or treat the rate as an assumption.",
    state.beta ? `Beta: raw ${rawBeta!.toFixed(2)}, Blume-adjusted ${blumeBeta!.toFixed(2)} (0.67×raw + 0.33×1.0) from ${state.beta.observations} weekly returns ${state.beta.from} to ${state.beta.to} against ${state.beta.index}${state.marketEvidenceIds?.beta ? ` [evidence ${state.marketEvidenceIds.beta}]` : ""}` : "Beta: not estimated (insufficient price history); use a sector beta and say where it comes from.",
    state.equityRiskPremium ? `Equity risk premium (${state.equityRiskPremium.label}, ${state.equityRiskPremium.date}): ${(state.equityRiskPremium.value * 100).toFixed(2)}%${state.marketEvidenceIds?.equityRiskPremium ? ` [evidence ${state.marketEvidenceIds.equityRiskPremium}]` : ""}` : "Equity risk premium: no external benchmark preloaded; cite a registered benchmark or state and justify your assumption.",
    macroAnchorLine,
  ].filter(Boolean).join("\n");
  const facts = input.facts.filter(f => MODEL_FACTS.includes(f.id)).map(factLine).join("\n");
  const dist = input.distributions.filter(d => ["revenueGrowth", "operatingMargin", "capexToRevenue", "fcfMargin"].includes(d.factor)).map(d => `${d.factor}: p25 ${pct(d.p25)} · median ${pct(d.median)} · p75 ${pct(d.p75)} (${d.periods.length} years)`).join("\n");
  const anchor = prior?.context?.anchor;
  const peers = state.peerMultiples ? [
    `Peers (${input.peerBasis}: ${state.peerMultiples.peers.map(p => `${p}${state.peerMultiples!.weights?.[p] != null && input.peerBasis === "unit" ? ` ${(state.peerMultiples!.weights[p]! * 100).toFixed(0)}%` : ""}`).join(", ")}) trailing EV/EBITDA p25/median/p75 ${state.peerMultiples.evToEbitda ? `${state.peerMultiples.evToEbitda.p25.toFixed(1)}/${state.peerMultiples.evToEbitda.median.toFixed(1)}/${state.peerMultiples.evToEbitda.p75.toFixed(1)}` : "n/a"}; core P/E ${state.peerMultiples.peRatio ? `${state.peerMultiples.peRatio.p25.toFixed(1)}/${state.peerMultiples.peRatio.median.toFixed(1)}/${state.peerMultiples.peRatio.p75.toFixed(1)}` : "n/a"}.`,
    peerQualityDigest(state.peerMultiples),
  ].filter(Boolean).join("\n") : "Peers: no multiples available; the DCF stands alone.";
  const priorPubNote = input.priorPublication?.model
    ? `Prior published valuation (${input.priorPublication.financialPeriodEnd}, as of ${input.priorPublication.researchAsOf.slice(0, 10)}): base ${input.priorPublication.model.range.base.toFixed(2)} ${input.priorPublication.currency} (WACC ${pct(input.priorPublication.model.discountRate.value)}). A sequential valuation bridge will attribute changes against this baseline.`
    : "";
  const priorText = prior ? `Prior (${input.lifecycle} life cycle, ${prior.scenarios.base.drivers.modelType === "fcff" ? prior.scenarios.base.drivers.path.revenueGrowth.length : 5} years; revise, do not copy): ${JSON.stringify({ discountRate: Number(prior.discountRate.value.toFixed(4)), shares: prior.shares.base, bridge: { nonOperatingAssets: prior.bridge.nonOperatingAssets, debtAndClaims: prior.bridge.debtAndClaims }, base: prior.scenarios.base.drivers })}${anchor ? `\nUniform RPO annual allocation reference (${anchor.asOf}; assumed timing, not disclosed annual revenue): ${anchor.floor.map(f => (f / 1e9).toFixed(1)).join(", ")}B = ${anchor.floorToRevenue0.map(v => pct(v)).join(", ")} of trailing revenue.${anchor.notes.length ? ` ${anchor.notes.join("; ")}` : ""}` : ""}` : "No prior could be computed from history.";
  const hasInterestFact = input.facts.some(f => f.id === "interest_expense_ttm");
  const methodsAvailable = state.peerMultiples ? `Methods available: dcf; ev_ebitda_forward ${state.peerMultiples.evToEbitda ? "yes" : "no (no peer EV/EBITDA)"}; pe_forward ${state.peerMultiples.peRatio ? (hasInterestFact ? "yes" : "yes if you supply an evidenced drivers.interestPath across all modeled cases from the debt/other-income filing footnote (trailing interest expense is absent from XBRL facts); otherwise no (weight 0)") : "no (no peer P/E)"}. Weigh them as you judge (sum 1); an unavailable one gets 0 with the reason.` : "Methods available: dcf only (no peer multiples); ev_ebitda_forward and pe_forward get weight 0 with the reason.";
  const managementNote = input.management ? "Management scenario: computed by code from the targets above; give scenarioProbabilities.management with a rationale citing the management evidence ids, and managementComparison explaining the gap of your base path to the targets." : "Management scenario: none (no cited target set); scenarioProbabilities.management is 0 with the rationale \"no target set\" and managementComparison is null.";
  return [
    `Company: ${input.companyName} (${input.ticker}); statements in ${input.currency} to ${input.financialPeriodEnd}; ${input.lifecycle} life cycle. ${state.quote ? `Reference close ${state.quote.price} ${state.quote.currency} on ${state.quote.priceDate}${state.quote.usable ? "" : " (not usable)"}.` : "No reference quote."}`,
    `Model facts (id | label | value | period | basis):\n${facts}`, rpoTimingText(input), `History:\n${dist || "none"}`, rates, peers, methodsAvailable,
    !state.frozenSources ? businessGuideDigest(input) : "",
    !state.frozenSources ? memoryAndPostmortemDigest(input) : "",
    !state.frozenSources ? earningsStreamDigest(input) : "",
    priorPubNote,
    managementText(state), managementNote, `Recorded dimensions:\n${dims}`, `Registered evidence:\n${evidence || "none"}`, priorText,
  ].filter(Boolean).join("\n\n");
}

function openingRevise(state: ValuationState, critique: RedTeam): string {
  const calc = state.calc?.result;
  const weakLines = critique.weakestAssumptions.map((w, i) => `${i + 1}. ${w.factor}: ${w.why} [evidence: ${w.evidenceIds.join(", ") || "none"}]`).join("\n");
  const modelSummary = calc ? [
    `Current calculated model (${calc.modelType}, r=${pct(calc.discountRate.value)}):`,
    calc.fairValueRange?.status === "available"
      ? `Normal range: ${calc.fairValueRange.low.toFixed(2)} – ${calc.fairValueRange.base.toFixed(2)} – ${calc.fairValueRange.high.toFixed(2)} (price ${calc.range.price ?? "n/a"}).`
      : `Normal range unavailable: ${calc.fairValueRange?.status === "unavailable" ? calc.fairValueRange.reason : "not assessed"}.`,
    `Method-weighted scenarios: bear ${calc.range.low.toFixed(2)}, base ${calc.range.base.toFixed(2)}, bull ${calc.range.high.toFixed(2)}, expected ${calc.range.expected?.toFixed(2) ?? "n/a"}.`,
    calc.implied ? `Market-implied revenue growth ${pct(calc.implied.implied)} vs base average ${pct(calc.implied.baseAverage)} (gap ${pct(calc.implied.gap)}).` : "",
    calc.valuationBridge ? `Valuation bridge vs prior (${calc.valuationBridge.priorPeriodEnd}): ${calc.valuationBridge.priorBase.toFixed(2)} → ${calc.valuationBridge.currentBase.toFixed(2)} (${calc.valuationBridge.totalDelta >= 0 ? "+" : ""}${calc.valuationBridge.totalDelta.toFixed(2)}).` : "",
  ].filter(Boolean).join("\n") : "No current calculation.";
  return [
    `IC Red-Team Audit for ${state.input.companyName} (${state.input.ticker}, statements to ${state.input.financialPeriodEnd}).`,
    `Decisive counter-evidence flagged: ${critique.decisiveCounterEvidence}${critique.counterEvidenceIds.length ? ` (evidence: ${critique.counterEvidenceIds.join(", ")})` : ""}.`,
    `Weakest assumptions identified:\n${weakLines}`,
    modelSummary,
    `Current valuationSafety dimension: ${JSON.stringify(state.dimensions.get("valuationSafety") ?? null)}`,
    `Current draft: ${JSON.stringify(state.valuationDraft ?? null)}`,
    "Inspect the cited passages with read_valuation_evidence (and read_business_guide / read_company_memory if available). Either revise the affected configuration/case(s), run calculate_prepared_valuation({}), re-submit valuationSafety, and call confirm_redteam_resolution({ revised: true, resolutionSummary }), OR call confirm_redteam_resolution({ revised: false, resolutionSummary }) explaining with registered evidence why the existing model stands.",
  ].join("\n\n");
}

/** The judgements behind the model, one line each, for the composer's opening. */
function judgementLines(calc: ValuationModelResult): string[] {
  const out: string[] = [];
  const fair = calc.fairValueRange;
  if (fair?.status === "unavailable") out.push(`Normal fair-value range unavailable: ${fair.reason}${fair.evidenceIds.length ? ` [${fair.evidenceIds.join("][")}]` : ""}.`);
  if (fair?.status === "available") {
    out.push(`Normal fair-value range ${fair.low.toFixed(2)}–${fair.high.toFixed(2)}, central ${fair.base.toFixed(2)}: ${fair.rationale} [${fair.evidenceIds.join("][")}]`);
    for (const key of ["lower", "upper"] as const) {
      const normal = fair[key];
      out.push(`Normal ${key}: ${normal.narrative} [${normal.evidenceIds.join("][")}] ${(["revenue", "margin", "capex"] as const).map(k => `${k}: ${normal.assumptions[k].rationale} [${normal.assumptions[k].evidenceIds.join("][")}]`).join(" ")}`);
    }
  }
  if (calc.methodWeights) out.push(`Method weights: ${VALUATION_METHODS.map(k => `${k} ${(calc.methodWeights![k].weight * 100).toFixed(0)}% — ${calc.methodWeights![k].rationale}${calc.methodWeights![k].evidenceIds.length ? ` [${calc.methodWeights![k].evidenceIds.join("][")}]` : ""}`).join(" ")}`);
  if (calc.scenarioProbabilities) out.push(`Scenario probabilities: ${EXTENDED_SCENARIO_KEYS.map(k => `${k} ${(calc.scenarioProbabilities![k].probability * 100).toFixed(0)}% — ${calc.scenarioProbabilities![k].rationale}${calc.scenarioProbabilities![k].evidenceIds.length ? ` [${calc.scenarioProbabilities![k].evidenceIds.join("][")}]` : ""}`).join(" ")}`);
  if (calc.managementComparison) out.push(`Management comparison: ${calc.managementComparison.rows.map(r => `year ${r.year} (FY${r.fiscalYear}) base ${(r.base / 1e9).toFixed(1)}B vs target ${(r.target / 1e9).toFixed(1)}B (${r.gap >= 0 ? "+" : ""}${(r.gap * 100).toFixed(0)}%)`).join("; ")}. ${calc.managementComparison.explanation}${calc.managementComparison.evidenceIds.length ? ` [${calc.managementComparison.evidenceIds.join("][")}]` : ""}`);
  if (calc.consensusNote) out.push(calc.consensusNote.status === "cited" ? `Consensus: ${calc.consensus ? `mean ${calc.consensus.mean.toFixed(2)}${calc.consensus.low != null && calc.consensus.high != null ? ` (range ${calc.consensus.low}–${calc.consensus.high})` : ""}${calc.consensus.count ? `, ${calc.consensus.count} analysts` : ""}` : ""} from ${calc.consensusNote.source ?? "the cited page"}.` : `Consensus unavailable: ${calc.consensusNote.reason ?? "no sell-side target was cited"}.`);
  if (calc.discountRate.sources) out.push(`Discount rate sources: ${Object.entries(calc.discountRate.sources).map(([k, v]) => `${k} ${v.source}${v.evidenceIds.length ? ` [${v.evidenceIds.join("][")}]` : ""}`).join("; ")}.`);
  return out;
}

export function openingCompose(state: ValuationState): string {
  const calc = state.calc?.result;
  // Rationales are cut to their first 800 characters: the composer cites evidence ids, not the research prose.
  const dims = [...state.dimensions.values()].map(d => `${d.key}: ${d.score ?? "null"} (${d.confidence})\n  ${d.rationale.slice(0, 800)}\n  supporting ${d.supportingEvidenceIds.join(", ") || "none"}; counter ${d.counterEvidenceIds.join(", ") || "none"}; gaps ${d.gaps.join(" | ") || "none"}; next check ${d.nextCheck.slice(0, 200)}`).join("\n");
  const baseRes = calc?.scenarios.base.result;
  const baseSegments = baseRes?.segments?.length
    ? `Base segment drivers: ${baseRes.segments.map(seg => {
      const endRow = seg.yearly.at(-1);
      return `${seg.name} (${compactMoney(seg.revenue0)} → ${compactMoney(endRow?.revenue)}, end rev share ${pct(seg.revenueShareEnd)}, end EBIT share ${pct(seg.ebitShareEnd)}, end OPM ${pct(endRow?.operatingMargin)})`;
    }).join("; ")}.`
    : "";
  const structuralExtras = [
    baseRes?.sotpPerShare != null ? `SOTP non-operating equity adjustment: ${baseRes.sotpPerShare >= 0 ? "+" : ""}${baseRes.sotpPerShare.toFixed(2)} per share.` : "",
    baseRes?.terminalEconomicShares != null ? `Terminal diluted economic shares (under sharePath): ${compactMoney(baseRes.terminalEconomicShares)} vs opening ${compactMoney(calc?.shares.economic)}.` : "",
  ].filter(Boolean).join(" ");
  const frontierLine = calc?.impliedFrontier?.length
    ? `2D market-implied frontier (operating margin shift → implied revenue growth): ${calc.impliedFrontier.map(pt => `${pt.marginDeltaPp >= 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp (${pct(pt.operatingMargin)} OPM) → ${pct(pt.impliedRevenueGrowth)} (gap ${pt.gapToBase >= 0 ? "+" : ""}${pct(pt.gapToBase)}${pt.converged ? "" : ", NC"})`).join("; ")}.`
    : "";
  const bridgeLine = calc?.valuationBridge
    ? `Valuation bridge vs prior (${calc.valuationBridge.priorPeriodEnd}): ${calc.valuationBridge.priorBase.toFixed(2)} → ${calc.valuationBridge.currentBase.toFixed(2)} (${calc.valuationBridge.totalDelta >= 0 ? "+" : ""}${calc.valuationBridge.totalDelta.toFixed(2)}/sh); steps: ${calc.valuationBridge.steps.map(s => `${s.label} ${s.deltaPerShare >= 0 ? "+" : ""}${s.deltaPerShare.toFixed(2)} (${s.detail})`).join("; ")}.`
    : "";
  const model = calc ? [
    `Model ${calc.modelType}, r ${pct(calc.discountRate.value)} (${calc.discountRate.basis}), economic shares ${calc.shares.economic.toExponential(3)}.`,
    calc.fairValueRange?.status === "available" ? `Headline normal fair-value range ${calc.fairValueRange.low.toFixed(2)}–${calc.fairValueRange.high.toFixed(2)}, central ${calc.fairValueRange.base.toFixed(2)}. Reference close ${state.quote?.price ?? "unavailable"} on ${state.quote?.priceDate ?? "unknown"}.` : `Normal fair-value range unavailable: ${calc.fairValueRange?.status === "unavailable" ? calc.fairValueRange.reason : "not assessed"}.`,
    ...(["bear", "base", "bull"] as const).map(k => `${k}: DCF ${calc.scenarios[k].result.perShare.toFixed(2)}${calc.scenarios[k].valuation ? `, method-weighted ${calc.scenarios[k].valuation!.perShare.toFixed(2)}` : ""} per share; p=${calc.scenarios[k].probability ?? "n/a"}; ${calc.scenarios[k].narrative}${calc.scenarios[k].assumptions ? ` Revenue: ${calc.scenarios[k].assumptions!.revenue.rationale} Margin: ${calc.scenarios[k].assumptions!.margin.rationale} Capex: ${calc.scenarios[k].assumptions!.capex.rationale}` : ""}`),
    baseSegments,
    structuralExtras,
    calc.managementScenario ? `management: DCF ${calc.managementScenario.result.perShare.toFixed(2)}${calc.managementScenario.valuation ? `, method-weighted ${calc.managementScenario.valuation.perShare.toFixed(2)}` : ""} per share; p=${calc.managementScenario.probability ?? "n/a"}; ${calc.managementScenario.narrative}` : "",
    `Stress/opportunity scenarios (method-weighted) ${calc.range.low.toFixed(2)}–${calc.range.high.toFixed(2)}, base ${calc.range.base.toFixed(2)}, expected over bear/base/management/bull ${calc.range.expected?.toFixed(2) ?? "n/a"}, price ${calc.range.price ?? "n/a"}, margin of safety on the base ${pct(calc.range.marginOfSafety)}, downside coverage ${pct(calc.range.downsideCoverage)}, expected upside ${pct(calc.range.expectedUpside)}.`,
    calc.implied ? `Market-implied constant revenue growth ${pct(calc.implied.implied)} vs base average ${pct(calc.implied.baseAverage)} (gap ${pct(calc.implied.gap)}).` : "",
    frontierLine,
    calc.methods?.length ? `Methods on the base path: ${calc.methods.map(m => `${m.label} ${m.base != null ? `${m.low!.toFixed(2)} / ${m.base.toFixed(2)} / ${m.high!.toFixed(2)} (weight ${(m.weight * 100).toFixed(0)}%)` : `not applied (${m.notes[0] ?? ""})`}`).join("; ")}${calc.triangulation ? `; football field ${calc.triangulation.low.toFixed(2)}–${calc.triangulation.high.toFixed(2)}, base ${calc.triangulation.base.toFixed(2)}` : ""}.` : "",
    peerQualityDigest(calc.peers ?? state.peerMultiples),
    ...judgementLines(calc),
    bridgeLine,
    calc.gates?.length ? `Gates: ${calc.gates.map(g => `${g.key} ${g.status}${g.status === "pass" ? "" : ` (${g.detail})`}`).join("; ")}.` : "",
    `Sensitivities of the ${calc.modelType === "fcff" ? "base cash-flow" : "base primary-model"} value ${calc.scenarios.base.result.perShare.toFixed(2)} per share: ${calc.sensitivities.slice(0, 5).map(s => `${s.factor} ${s.step}: change ${s.changePercent >= 0 ? "+" : ""}${s.changePercent.toFixed(1)}%, resulting value ${s.perShare.toFixed(2)} per share`).join("; ")}. These percentages are changes from the base, not resulting value levels.`,
    sensitivityGridDigest(calc.sensitivityGrid),
    `Limitations: ${calc.limitations.join(" ")}`,
  ].filter(Boolean).join("\n") : `No model: ${state.insufficient ?? "not computed"}.`;
  const red = state.redTeam ? [
    `Counter-evidence review (revised after review: ${state.revisedAfterReview ?? Boolean(state.redTeamResolution?.revised)}):`,
    ...state.redTeam.weakestAssumptions.map(w => `- ${w.factor}: ${w.why} (${w.evidenceIds.join(", ") || "no evidence"})`),
    `decisive counter-evidence: ${state.redTeam.decisiveCounterEvidence}`,
    state.redTeamResolution ? `Resolution summary: ${state.redTeamResolution.resolutionSummary}` : "",
  ].filter(Boolean).join("\n") : "";
  const postmortemLine = state.input.postmortem?.length
    ? `Prior postmortem calibration:\n${state.input.postmortem.map(p => `- ${p.metric} (${p.priorPeriodEnd} → ${p.realizedPeriodEnd}): ${p.takeaway}`).join("\n")}`
    : "";
  const evidence = [...state.evidence.values()].map(e => `[${e.evidenceId}] ${e.title}${e.path ? ` › ${e.path}` : ""}`).join("\n");
  const gaps = [...state.modelGaps, ...[...state.dimensions.values()].flatMap(d => d.gaps.map(g => ({ code: "missing_inputs", message: `${d.key}: ${g}` })))].map(g => `${g.code}: ${g.message}`).join("\n");
  return [`Company: ${state.input.companyName} (${state.input.ticker}), research date ${state.researchAsOf.slice(0, 10)}, statements to ${state.input.financialPeriodEnd}.`, rpoTimingText(state.input), `Dimensions:\n${dims}`, model, red, postmortemLine, `Evidence ids:\n${evidence}`, gaps ? `Gaps:\n${gaps}` : "", "Call compose_valuation with both the report sections and a company-tailored stageLayout."].filter(Boolean).join("\n\n");
}

/** A first pass from the company's own history, RPO and capex cycle, with no model involved (shared/analysis-runtime/valuation/prior.ts). */
export function priorRequest(state: ValuationState): CalcRequest | null {
  const { input } = state;
  const rpo = input.rpo ? { asOf: input.rpo.asOf, total: Number(input.rpo.total), buckets: input.rpo.buckets.map(b => ({ start: b.start, months: b.months, share: b.share == null ? null : Number(b.share) })) } : null;
  const fact = (id: string) => input.facts.find(f => f.id === id)?.value ?? null;
  const build = (capexShape: number[] | null): CalcRequest | null => {
    const prior = priorOf({ currency: input.currency, facts: input.facts.map(f => ({ id: f.id, value: f.value, unit: f.unit })), distributions: input.distributions, diagnostics: input.diagnostics, rpo, riskFree: state.riskFree?.value ?? state.macroPack?.discountAnchors.riskFree10y ?? null, beta: state.beta?.beta ?? null, price: state.quote?.usable ? state.quote.price : null, capexShape, macroPack: state.macroPack ?? null });
    return prior ? { ...prior, context: { ...prior.context, peers: state.peerMultiples, multipleHistory: state.multipleHistory, trailing: { ebitda: fact("ebitda_ttm"), da: fact("da_ttm"), interestExpense: fact("interest_expense_ttm") }, management: input.management, periodEnd: input.financialPeriodEnd } } : null;
  };
  // The cited capex plan times the prior's build capex (peak in any year) as long as the prior still passes every gate; the taper stands otherwise, and without a plan.
  const capexShape = input.management && fact("revenue_ttm") ? managementCapexShape(input.management, input.financialPeriodEnd, horizonFor(input.lifecycle), managementFactsOf(input.facts, fact("revenue_ttm")!)) : null;
  const shaped = capexShape ? build(capexShape) : null;
  if (shaped) { try { if (calculateValuation(shaped).gates?.every(g => g.status !== "fail")) return shaped; } catch { /* the taper follows */ } }
  return build(null);
}

type Loop = { recipeId: string; bashStage?: ValuationBashStage; system: string; allow: string[]; budget: { turns: number; wallMs: number }; tool: "valuation-research" | "valuation" };
/** What one loop's Pi session is rebuilt from: the loop and the state it started from, packed with its Maps. */
type ValuationSpec = { loop: Loop; state: string; generation: number | null; runId: string | null };

/** When each loop is done, by its recipe id; a function cannot be stored with the session, so it is looked up. */
function loopSettled(recipeId: string): (s: ValuationState) => boolean {
  if (recipeId.startsWith("valuation-research")) return s => s.researchDone;
  if (recipeId === "valuation-configure") return s => !!s.valuationDraft || !!s.insufficient;
  if (recipeId.startsWith("valuation-case-")) { const key = recipeId.slice("valuation-case-".length) as ValuationCaseKey; return s => !!s.valuationDraft?.cases[key]; }
  if (recipeId === "valuation-assume") return s => s.assumptionsDone;
  if (recipeId === "valuation-revise") return s => !!s.redTeamResolution && (!!s.calc || !!s.insufficient) && s.dimensions.has("valuationSafety") && (!s.frozenSources || !!s.nearTermForecast);
  return s => !!s.composed;
}

/** Rebuilds one valuation loop's recipe; each call first checks that the run is still wanted. */
export async function valuationLoader(spec: ValuationSpec, env: AnalysisEnv): Promise<PiLoaded<ValuationState>> {
  const { loop } = spec;
  const start = unpackState<ValuationState>(spec.state);
  const store = new ValuationStore(requireDb(env), env);
  const reserveEligibility = async (state: ValuationState) => {
    if (spec.generation === null) return true;
    const ok = await stillEligible(env, state.input.ticker, store, spec.generation);
    if (!ok) state.cancelled = true;
    return ok;
  };
  if (loop.bashStage && env.SANDBOX) {
    const operationId = `${spec.runId ?? start.input.ticker}:${loop.recipeId}`;
    const sandboxName = `valuation:${operationId}`;
    const stub = env.SANDBOX.get(env.SANDBOX.idFromName(sandboxName)) as unknown as SandboxRpcStub;
    await stub.configureWebProxy(sandboxName, {
      operationId,
      ticker: start.input.ticker,
      mode: "company",
      asOf: start.researchAsOf.slice(0, 10),
      maxSearches: RESEARCH_BUDGET.searches,
      maxWebReads: RESEARCH_BUDGET.webReads,
    });
    const exec = createDoSandboxExecutor(stub);
    const recipe = valuationBashRecipe({
      env,
      startState: start,
      stage: loop.bashStage,
      budget: loop.budget,
      operationId,
      sandboxId: sandboxName,
      priorRequest: priorRequest(start),
      getExecutor: () => exec,
    });
    return {
      recipe: recipe as unknown as Recipe<string, ValuationState, ValuationState>,
      input: "",
      providerId: effectiveProviderFor(env, loop.tool),
      model: modelFor(env, loop.tool),
      effort: reasoningFor(env, loop.tool),
      ledger: { kind: loop.tool, ticker: start.input.ticker, ...(spec.runId ? { runId: spec.runId } : {}) },
      reserve: reserveEligibility,
    };
  }
  const contextTools = valuationPublicResearchTools(env,start.publicResearch);
  const tools = [...valuationTools(env).map(tool=>({ ...tool, execute: async (args:unknown,ctx:Parameters<typeof tool.execute>[1])=>{
    if(["finish_research","finish_assumptions","confirm_redteam_resolution","compose_valuation","finish_valuation"].includes(tool.name)){
      const issue=valuationPublicResearchGate(ctx.state);if(issue)throw new Error(issue);
    }
    return tool.execute(args,ctx);
  }})),...contextTools];
  const recipe: Recipe<string, ValuationState, ValuationState> = {
    id: loop.recipeId, budget: loop.budget, resultChars: 64_000, system: () => `${loop.system}\n\n${PUBLIC_RESEARCH_GUIDE}`, open: () => start, tools: () => tools, policy: { allow: [...loop.allow,...contextTools.map(tool=>tool.name)], post:handPolicy(contextTools).post }, settled: loopSettled(loop.recipeId), settle: s => s, nudge: NUDGE,
  };
  return {
    recipe, input: "", providerId: effectiveProviderFor(env, loop.tool), model: modelFor(env, loop.tool), effort: reasoningFor(env, loop.tool),
    ledger: { kind: loop.tool, ticker: start.input.ticker, ...(spec.runId ? { runId: spec.runId } : {}) },
    // Switched off or re-requested while the run was working: the loop ends after the round in flight.
    reserve: reserveEligibility,
  };
}

/** One loop as a Pi session of this run's Agent; the state it ends with replaces the run's, as the loop's journalled result. */
async function runLoop(env: AnalysisEnv, step: WorkflowStepLike, state: ValuationState, loop: Loop, opening: string, generation: number | null, _fetcher: typeof fetch, turns: TurnRecord[], runId?: string): Promise<"finished" | "budget" | "failed" | "cancelled"> {
  const spec: ValuationSpec = { loop, state: packState(state), generation, runId: runId ?? null };
  const outcome = await runRecipeSession<ValuationState, ValuationState>(env, step, "valuation", spec, opening, `${runId ?? "valuation"}:${loop.recipeId}`);
  Object.assign(state, outcome.state);
  turns.push(...outcome.trail);
  if (state.cancelled) return "cancelled";
  return outcome.reason === "interrupted" ? "failed" : outcome.reason;
}

async function stillEligible(env: AnalysisEnv, ticker: string, store: ValuationStore, generation: number): Promise<boolean> {
  const db = requireDb(env);
  const row = await db.prepare("SELECT generate FROM business_feature_settings WHERE ticker = ? AND feature = 'valuation'").bind(ticker).first<{ generate: number | null }>().catch(() => null);
  if (row && row.generate === 0) return false;
  const global = await db.prepare("SELECT generate FROM business_feature_settings WHERE ticker = '*' AND feature = 'valuation'").bind().first<{ generate: number | null }>().catch(() => null);
  if (global && global.generate === 0) return false;
  return (await store.current(ticker))?.request_generation === generation;
}

function trimCompleteText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const minSentence = Math.floor(maxChars * 0.6);
  const window = clean.slice(0, maxChars);
  const sentenceEnd = Math.max(window.lastIndexOf(". "), window.lastIndexOf("; "), window.lastIndexOf("。"), window.lastIndexOf("；"));
  if (sentenceEnd >= minSentence) return clean.slice(0, sentenceEnd + 1).trim();
  const spaceIdx = clean.lastIndexOf(" ", maxChars - 1);
  if (spaceIdx > Math.floor(maxChars * 0.4)) return `${clean.slice(0, spaceIdx).trim()}…`;
  return `${clean.slice(0, maxChars - 1).trim()}…`;
}

async function redTeam(env: AnalysisEnv, step: WorkflowStepLike, state: ValuationState, fetcher: typeof fetch, runId?: string, stepName = "valuation-redteam"): Promise<RedTeam | null> {
  const calc = state.calc;
  if (!calc) return null;
  const payload = {
    company: state.input.companyName,
    base: {
      narrative: calc.request.scenarios.base.narrative,
      drivers: calc.request.scenarios.base.drivers,
      perShare: calc.result.range.base,
      price: calc.result.range.price,
      segments: calc.result.scenarios.base.result.segments,
      sotpPerShare: calc.result.scenarios.base.result.sotpPerShare ?? null,
      terminalEconomicShares: calc.result.scenarios.base.result.terminalEconomicShares ?? null,
    },
    normal: calc.result.fairValueRange?.status === "available" ? { rationale: calc.result.fairValueRange.rationale, lower: { ...calc.result.fairValueRange.lower, gates: undefined, verification: undefined, result: undefined }, upper: { ...calc.result.fairValueRange.upper, gates: undefined, verification: undefined, result: undefined } } : null,
    implied: calc.result.implied,
    impliedFrontier: calc.result.impliedFrontier,
    peerQualitySpread: calc.result.peers?.qualitySpread ?? null,
    valuationBridge: calc.result.valuationBridge ?? null,
    sensitivities: calc.result.sensitivities.slice(0, 4),
    priorResolution: state.redTeamResolution ?? null,
    dimensions: [...state.dimensions.values()].map(d => ({ key: d.key, score: d.score, rationale: d.rationale.slice(0, 500) })),
    evidence: [...state.evidence.values()].map(e => ({ id: e.evidenceId, title: e.title, excerpt: excerptOf(e).slice(0, 250) })),
  };
  const system = `You are the counter-evidence reviewer of a valuation. From the base case (including segment paths, SOTP adjustments, and share/interest paths when present), the normal fair-value bounds (when supplied), the price-implied path/frontier, peer quality spread, and the registered evidence only, name the two assumptions most likely to be wrong and what in the evidence argues against them. Keep each factor a concise complete phrase under 120 characters, and each why complete grammatical sentences under 650 characters (no trailing fragments) citing registered evidence ids. Check that the normal bounds describe evidenced ordinary operations and are not renamed stress cases or an arbitrary percentage. Reply as JSON: {"weakestAssumptions":[{"factor":"...","why":"...","evidenceIds":["e..."]}],"decisiveCounterEvidence":false,"counterEvidenceIds":["e..."]}. decisiveCounterEvidence is true only when a registered passage contradicts the long-term thesis or the normal operating assumptions and nothing in the rationales or priorResolution answers it. Cite only ids from the evidence list.`;
  const reply = await step.do(stepName, async () => {
    try { return await callWorkerSecModel(env, fetcher, stepName, system, payload, modelFor(env, "valuation"), MODEL_BUDGET_MS, { providerId: effectiveProviderFor(env, "valuation"), reasoning: reasoningFor(env, "valuation"), ticker: state.input.ticker, runId, kind: "valuation" }); }
    catch (error) { if (error instanceof SecModelOutputError) return null; throw error; }
  });
  if (!reply) return null;
  // The reply has one shape; anything else is no review (the report says so), never a half-read one.
  const parsed = RED_TEAM_SCHEMA.safeParse(reply);
  if (!parsed.success) return null;
  const known = (ids: string[]) => ids.filter(id => state.evidence.has(id));
  const weakest = parsed.data.weakestAssumptions.map(w => ({ factor: trimCompleteText(w.factor, 160), why: trimCompleteText(w.why, 900), evidenceIds: known(w.evidenceIds) }));
  return { weakestAssumptions: weakest, decisiveCounterEvidence: parsed.data.decisiveCounterEvidence && known(parsed.data.counterEvidenceIds).length > 0, counterEvidenceIds: known(parsed.data.counterEvidenceIds) };
}
/** The counter-evidence reviewer's reply: every field required; the two weakest assumptions each with a reason and evidence. */
const RED_TEAM_SCHEMA = z.object({
  weakestAssumptions: z.array(z.object({ factor: z.string().min(1), why: z.string().min(1), evidenceIds: z.array(z.string()) })).min(1).max(3),
  decisiveCounterEvidence: z.boolean(),
  counterEvidenceIds: z.array(z.string()),
});

function driverEvidenceIds(d: ModelDrivers): string[] {
  if (d.modelType !== "fcff") return [];
  return [
    ...(d.segments ?? []).flatMap(s => s.evidenceIds ?? []),
    ...(d.sotpAdjustments ?? []).flatMap(a => a.evidenceIds),
    ...(d.sharePath ? d.sharePath.evidenceIds : []),
  ];
}

/** The publication from the run's state: ceilings applied, scores composed, the verdict decided, every figure the calculator's. */
async function assemblePublication(state: ValuationState, now: string, methodVersion: string): Promise<{ publication: ValuationPublication; evidence: ValuationEvidence[] }> {
  const calc = state.calc?.result ?? null;
  const gaps: ValuationGap[] = [...state.modelGaps];
  for(const gap of state.publicResearch?.gaps??[])gaps.push({code:"missing_inputs",field:`public_${gap.kind}`,message:`${gap.kind === "macro" ? "Macro" : "Industry"} research coverage: ${gap.reason}`,evidenceIds:[]});
  const publicIssue=valuationPublicResearchGate(state);
  if(publicIssue)gaps.push({code:"review_incomplete",message:"The company-specific applicability of public research has not been completed.",evidenceIds:[]});
  if (!state.quote) gaps.push({ code: "missing_quote", message: "No reference close could be read, so no price comparison is made.", evidenceIds: [] });
  else if (!state.quote.usable) gaps.push({ code: "stale_quote", message: state.quote.limitations.join(" "), evidenceIds: [] });
  for (const id of state.input.missing) gaps.push({ code: "missing_inputs", field: id, message: `${id} could not be resolved from the validated statements.`, evidenceIds: [] });
  const ceilings = dimensionCeilings({ marginOfSafety: calc?.range.marginOfSafety ?? null, downsideCoverage: calc?.range.downsideCoverage ?? null, bearProbability: calc?.scenarios.bear.probability ?? null, terminalShare: calc?.scenarios.base.result.terminalShare ?? null,
    hasIndependentConsensus: !!calc?.consensus, impliedGap: calc?.implied?.converged ? calc.implied.gap : null, impliedGapThreshold: impliedThreshold(state), goingConcernUnresolved: goingConcernOf(state) === "unresolved" });
  const dimensions: ValuationDimension[] = VALUATION_DIMENSIONS.map(key => {
    const d = state.dimensions.get(key) ?? { key, score: null, confidence: "low" as const, rationale: "This part of the assessment is not yet complete.", supportingEvidenceIds: [], counterEvidenceIds: [], gaps: ["A supported conclusion is not yet available."], nextCheck: "Complete the evidence review before relying on this assessment." };
    const ceiling = ceilings[key];
    const score = d.score != null && ceiling != null && d.score > ceiling ? ceiling : d.score;
    const red = state.redTeam?.counterEvidenceIds.filter(id => !d.counterEvidenceIds.includes(id)) ?? [];
    return { ...d, score, counterEvidenceIds: key === "mispricingCatalysts" ? [...d.counterEvidenceIds, ...red] : d.counterEvidenceIds, gaps: score !== d.score ? [...d.gaps, `score capped at ${ceiling} by ${key === "financialResilience" ? "unresolved going-concern evidence" : "the calculated figures"}`] : d.gaps };
  });
  if (!calc && !dimensions.find(d => d.key === "valuationSafety")!.gaps.length) gaps.push({ code: "unsupported_model", message: state.insufficient ?? "No model was computed.", evidenceIds: [] });
  if (calc?.fairValueRange) {
    if (!state.redTeam) gaps.push({ code: "review_incomplete", message: "The counter-evidence review was not completed; the price assessment remains unavailable.", evidenceIds: [] });
    if (state.redTeam?.decisiveCounterEvidence || state.composed?.decisiveCounterEvidence) gaps.push({ code: "unresolved_counter_evidence", message: "Decisive counter-evidence remains unanswered; the normal valuation assumptions need review.", evidenceIds: [...new Set([...(state.redTeam?.counterEvidenceIds ?? []), ...[...(state.composed?.sections.counterEvidence.join(" ") ?? "").matchAll(CITATION)].map(m => m[0])])] });
  }
  const score = weightedScore(dimensions), confidence = overallConfidence(dimensions);
  const verdict = verdictOf({ dimensions, marginOfSafety: calc?.range.marginOfSafety ?? null, hasModel: !!calc && calc.range.price != null, decisiveCounterEvidence: !!state.composed?.decisiveCounterEvidence || !!state.redTeam?.decisiveCounterEvidence, coreLogicFailed: !!state.composed?.coreLogicFailed });
  // A report is complete only once it has been written: scored dimensions and a model without the case stay insufficient.
  if (!state.composed) gaps.push({ code: "research_budget_exhausted", message: "The assessment is incomplete; the available evidence does not yet establish a current price assessment.", evidenceIds: [] });
  const reviewIncomplete = gaps.some(g => g.code === "review_incomplete" || g.code === "unresolved_counter_evidence");
  const reportStatus = score != null && calc && state.quote?.usable && state.composed && !reviewIncomplete ? "ready" : "insufficient";
  const composed = state.composed?.sections ?? { summary: "", thesis: "", expectationsGap: "", catalysts: [], counterEvidence: [], nextChecks: [], modelNotes: "" };
  // The judgements behind the model (weights, probabilities, the management comparison, the consensus, the rate sources) are published in the model payload with their rationales; the page shows each beside its figure, so the notes never repeat them.
  const sections = composed;
  const judgementIds = calc ? [...VALUATION_METHODS.flatMap(k => calc.methodWeights?.[k].evidenceIds ?? []), ...EXTENDED_SCENARIO_KEYS.flatMap(k => calc.scenarioProbabilities?.[k].evidenceIds ?? []), ...(calc.managementComparison?.evidenceIds ?? []), ...(calc.managementScenario?.evidenceIds ?? []),
    ...(["bear", "base", "bull"] as const).flatMap(k => [...driverEvidenceIds(calc.scenarios[k].drivers), ...(calc.scenarios[k].assumptions ? [...calc.scenarios[k].assumptions!.revenue.evidenceIds, ...calc.scenarios[k].assumptions!.margin.evidenceIds, ...calc.scenarios[k].assumptions!.capex.evidenceIds] : [])]), ...Object.values(calc.discountRate.sources ?? {}).flatMap(s => s.evidenceIds), ...(calc.consensus?.evidenceId ? [calc.consensus.evidenceId] : [])] : [];
  const fair = calc?.fairValueRange;
  const fairIds = fair ? [...fair.evidenceIds, ...(fair.status === "available" ? [fair.lower, fair.upper].flatMap(c => [...c.evidenceIds, ...driverEvidenceIds(c.drivers), ...Object.values(c.assumptions).flatMap(a => a.evidenceIds)]) : [])] : [];
  const redTeamReview: RedTeamReview | null = state.redTeam ? {
    weakestAssumptions: state.redTeam.weakestAssumptions,
    revisedAfterReview: state.revisedAfterReview ?? Boolean(state.redTeamResolution?.revised),
    resolutionSummary: state.redTeamResolution?.resolutionSummary ?? null,
    decisiveCounterEvidence: state.redTeam.decisiveCounterEvidence,
    counterEvidenceIds: state.redTeam.counterEvidenceIds,
  } : null;
  const redTeamIds = redTeamReview ? [
    ...redTeamReview.weakestAssumptions.flatMap(w => w.evidenceIds),
    ...redTeamReview.counterEvidenceIds,
    ...[...(redTeamReview.resolutionSummary ?? "").matchAll(CITATION)].map(m => m[0]),
  ] : [];
  const stageLayoutText = (state.composed?.stageLayout?.modules ?? []).flatMap(m => [m.headline ?? "", m.lead ?? ""]).join(" ");
  const cited = new Set<string>([...dimensions.flatMap(d => [...d.supportingEvidenceIds, ...d.counterEvidenceIds]), ...(calc ? (["bear", "base", "bull"] as const).flatMap(k => calc.scenarios[k].evidenceIds) : []), ...(calc?.macroAnchors ? state.macroEvidenceIds ?? [] : []), ...judgementIds, ...fairIds, ...redTeamIds, ...[...`${sections.summary} ${sections.thesis} ${sections.expectationsGap} ${sections.catalysts.join(" ")} ${sections.counterEvidence.join(" ")} ${sections.modelNotes} ${stageLayoutText}`.matchAll(CITATION)].map(m => m[0])]);
  const researchDependencies=valuationPublicDependencies(state);
  for(const dependency of researchDependencies)for(const id of dependency.companyEvidenceIds)cited.add(id);
  const evidence = [...state.evidence.values()].filter(e => cited.has(e.evidenceId)).sort((a, b) => a.evidenceId.localeCompare(b.evidenceId));
  const evidenceSetHash = await sha256(JSON.stringify(evidence.map(e => [e.evidenceId, e.contentSha256])));
  const body: Omit<ValuationPublication, "versionId" | "generatedAt"> = {
    schemaVersion: "valuation.v1", ticker: state.input.ticker, cik: state.input.cik, companyName: state.input.companyName, currency: state.input.currency,
    researchAsOf: state.researchAsOf, financialPeriodEnd: state.input.financialPeriodEnd, methodVersion, calculatorVersion: CALCULATOR_VERSION,
    baseInputFingerprint: state.input.fingerprint, evidenceSetHash, reportStatus, verdict, weightedScore: score, confidence, dimensions, quote: state.quote, model: calc,
    facts: state.input.facts, diagnostics: state.input.diagnostics, distributions: state.input.distributions, sections, evidence, gaps,
    ...(redTeamReview !== null ? { redTeamReview } : {}),
    ...(state.input.postmortem ? { postmortem: state.input.postmortem } : {}),
    ...(state.composed?.stageLayout ? { stageLayout: state.composed.stageLayout } : {}),
    ...(state.publicResearch ? {researchDependencies,researchContext:state.publicContextState?.composer.researchContext??{asOf:state.publicResearch.asOf,mappingVersions:state.publicResearch.mappingVersions,reports:state.publicResearch.reports.map(({report})=>({reportId:report.reportId,version:report.version,title:report.title,asOf:report.asOf,type:report.type,scope:report.scope.description})),uses:[],gaps:state.publicResearch.gaps}} : {}),
  };
  const versionId = (await sha256(JSON.stringify(body))).slice(0, 32);
  return { publication: { ...body, generatedAt: now, versionId }, evidence };
}

export async function researchValuation({ input, market, now, step, env, mode, generatedAt = now, fetcher = fetch, runId }: {
  input: ValuationInput; market: Pick<ValuationState, "quote" | "riskFree" | "beta" | "peerMultiples" | "multipleHistory"> & { macroPack?: ValuationState["macroPack"]; equityRiskPremium?: ValuationState["equityRiskPremium"] };
  now: string; generatedAt?: string; step: WorkflowStepLike; env: AnalysisEnv; fetcher?: typeof fetch; runId?: string;
  mode: { kind: "live"; generation: number } | { kind: "snapshot"; sources: FrozenResearchSource[] };
}) {
  const generation = mode.kind === "live" ? mode.generation : null;
  const publicResearch=await step.do("valuation-public-context",()=>freezeCompanyResearch(env,input.ticker,now));
  const state: ValuationState = { publicResearch, ...(mode.kind === "snapshot" ? { frozenSources: mode.sources } : {}), input, researchAsOf: now, now: generatedAt, quote: market.quote, riskFree: market.riskFree, beta: market.beta, macroPack: market.macroPack ?? null, equityRiskPremium: market.equityRiskPremium ?? null, peerMultiples: market.peerMultiples, multipleHistory: market.multipleHistory, evidence: new Map(), hits: [], used: { finds: 0, reads: 0, searches: 0, webReads: 0, transcripts: 0 },
    dimensions: new Map(), researchDone: false, calc: null, modelGaps: [], insufficient: null, assumptionsDone: false, redTeam: null, redTeamResolution: null, revisedAfterReview: false, composed: null, cancelled: false };
  // Management's cited targets, macro anchors, and frozen market rate benchmarks are evidence from the first turn.
  await registerManagementEvidence(state);
  await registerMacroAnchorEvidence(state);
  await registerMarketEvidence(state);
  const prior = await step.do("valuation-prior", async () => {
    const request = priorRequest(state);
    if (!request) return null;
    try { return { request, result: calculateValuation(request) }; } catch { return null; }
  });
  const turns: TurnRecord[] = [];
  const researchProgress = { collection: "not_run", finalization: "not_run" };
  const assumptionProgress: { configuration: string; cases: Partial<Record<ValuationCaseKey, string>>; calculation: string; revision?: string } = { configuration: "not_run", cases: {}, calculation: "not_run", revision: "not_run" };
  const finish = async (phases: { research: string; assumptions: string; composition: string }) => {
    const { publication, evidence } = await assemblePublication(state, generatedAt, VALUATION_VERSION);
    return { phases, researchProgress, assumptionProgress, publication, evidence, registeredEvidence: [...state.evidence.values()], turns, request: state.calc?.request ?? null,
      nearTermForecast: state.nearTermForecast ?? null,
      publicResearch:state.publicResearch, researchUses:state.publicContextState?.researchUses??[],
      promptSha256: await sha256(JSON.stringify({ method: VALUATION_VERSION, prompts: [RESEARCH_SYSTEM, FINALIZE_RESEARCH_SYSTEM, ASSUME_SYSTEM, REVISE_SYSTEM, COMPOSE_SYSTEM], budget: BUDGET, mode: mode.kind })) };
  };
  if (env.AGENT_RUNTIME_MODE === "bash" && env.SANDBOX) {
    const modelOutcome = await runLoop(
      env,
      step,
      state,
      {
        recipeId: "valuation-bash-model",
        bashStage: "model",
        system: "",
        allow: ["bash"],
        budget: { turns: 28, wallMs: 45 * 60_000 },
        tool: "valuation-research",
      },
      `Read /workspace/CONTRACT.md first. Research dimensions and build the deterministic valuation model in /workspace/out/.\n\n${openingResearch(state)}`,
      generation,
      fetcher,
      turns,
      runId,
    );
    researchProgress.collection = modelOutcome;
    assumptionProgress.configuration = modelOutcome;
    assumptionProgress.calculation = modelOutcome;
    if (modelOutcome === "cancelled") return null;
    if (modelOutcome !== "finished") return finish({ research: modelOutcome, assumptions: modelOutcome, composition: "not_run" });

    state.redTeam = await redTeam(env, step, state, fetcher, runId, "valuation-redteam");
    if (state.calc && state.redTeam && (state.redTeam.decisiveCounterEvidence || state.redTeam.weakestAssumptions.length > 0)) {
      const priorCalc = state.calc;
      const priorCalcHash = await sha256(JSON.stringify(priorCalc.result));
      const priorSafety = state.dimensions.get("valuationSafety");
      const priorModelGaps = [...state.modelGaps];
      const priorAssumptionsDone = state.assumptionsDone;
      const priorNearTermForecast = state.nearTermForecast ? structuredClone(state.nearTermForecast) : undefined;
      const initialRedTeam = state.redTeam;
      state.redTeamResolution = null;
      const revise = await runLoop(
        env,
        step,
        state,
        {
          recipeId: "valuation-bash-revise",
          bashStage: "revise",
          system: "",
          allow: ["bash"],
          budget: { turns: 12, wallMs: 15 * 60_000 },
          tool: "valuation",
        },
        openingRevise(state, initialRedTeam),
        generation,
        fetcher,
        turns,
        runId,
      );
      assumptionProgress.revision = revise;
      if (revise === "cancelled") return null;
      if (!state.calc && !state.insufficient) {
        state.calc = priorCalc;
        if (priorSafety) state.dimensions.set("valuationSafety", priorSafety);
        state.modelGaps = priorModelGaps;
        state.assumptionsDone = priorAssumptionsDone;
        if (priorNearTermForecast) state.nearTermForecast = priorNearTermForecast;
        state.redTeam = initialRedTeam;
        state.revisedAfterReview = false;
      } else {
        if (!state.dimensions.has("valuationSafety") && priorSafety) state.dimensions.set("valuationSafety", priorSafety);
        const nextCalcHash = state.calc ? await sha256(JSON.stringify(state.calc.result)) : null;
        const calcChanged = nextCalcHash !== priorCalcHash;
        state.revisedAfterReview = calcChanged;
        if (calcChanged && state.calc) {
          const finalRedTeam = await redTeam(env, step, state, fetcher, runId, "valuation-redteam-final");
          state.redTeam = finalRedTeam ?? initialRedTeam;
        } else {
          state.redTeam = initialRedTeam;
        }
      }
    }
    const compose = await runLoop(
      env,
      step,
      state,
      {
        recipeId: "valuation-bash-compose",
        bashStage: "compose",
        system: "",
        allow: ["bash"],
        budget: { turns: 8, wallMs: 12 * 60_000 },
        tool: "valuation",
      },
      openingCompose(state),
      generation,
      fetcher,
      turns,
      runId,
    );
    if (compose === "cancelled") return null;
    return finish({ research: modelOutcome, assumptions: modelOutcome, composition: compose });
  }
  let research = await runLoop(env, step, state, { recipeId: "valuation-research", system: RESEARCH_SYSTEM, allow: mode.kind === "snapshot" ? ["read_financials", "list_snapshot_sources", "find_snapshot_passages", "read_snapshot_source", "submit_dimension", "finish_research"] : RESEARCH_TOOLS, budget: BUDGET.research, tool: "valuation-research" }, (mode.kind === "snapshot" ? `Historical reconstruction at ${now}. Use only frozen original text and facts provided here, never later outcomes or outside knowledge. The list_snapshot_sources/find_snapshot_passages/read_snapshot_source tools replace live filing and web readers.\n\n` : "") + openingResearch(state), generation, fetcher, turns, runId);
  researchProgress.collection = research;
  if (research === "budget") {
    research = await runLoop(env, step, state, { recipeId: "valuation-research-finalize", system: FINALIZE_RESEARCH_SYSTEM, allow: ["read_valuation_evidence", "read_financials", "submit_dimension", "finish_research"], budget: BUDGET.researchFinalize, tool: "valuation-research" }, openingResearchFinalization(state), generation, fetcher, turns, runId);
    researchProgress.finalization = research;
  }
  if (research === "cancelled") return null;
  if (research !== "finished") return finish({ research, assumptions: "not_run", composition: "not_run" });
  const readAssumptions = ["read_financials", "read_valuation_evidence"];
  const opening = openingAssume(state, prior?.request ?? null);
  const configure = await runLoop(env, step, state, { recipeId: "valuation-configure", system: ASSUME_SYSTEM, allow: [...readAssumptions, "configure_valuation", "declare_model_insufficient"], budget: BUDGET.configure, tool: "valuation" }, `${opening}\n\nThis stage submits only shared parameters with configure_valuation. Do not supply scenario paths yet. Establish the model, discount components, share/claims basis, weights, probabilities and normal-range rationale from the evidence.`, generation, fetcher, turns, runId);
  assumptionProgress.configuration = configure;
  if (configure === "cancelled") return null;
  if (configure !== "finished") return finish({ research, assumptions: configure, composition: "not_run" });
  if (!state.insufficient) {
    for (const key of ["base", "bear", "bull", "lower", "upper"] as const) {
      if ((key === "lower" || key === "upper") && state.valuationDraft?.common.fairValueBasis.status !== "available") {
        assumptionProgress.cases[key] = "not_required";
        continue;
      }
      const role = key === "lower" || key === "upper" ? `the normal ${key} operating bound, distinct from stress scenarios` : `the ${key} scenario`;
      const result = await runLoop(env, step, state, { recipeId: `valuation-case-${key}`, system: ASSUME_SYSTEM, allow: [...readAssumptions, VALUATION_CASE_TOOLS[key]], budget: BUDGET.valuationCase, tool: "valuation" }, `${opening}\n\nShared parameters: ${JSON.stringify(state.valuationDraft?.common)}\nPreviously submitted paths: ${JSON.stringify(state.valuationDraft?.cases)}\nThis stage supplies only ${role}. Call ${VALUATION_CASE_TOOLS[key]} with one complete path and its evidence. Follow the common model and the base horizon; do not restate other cases or calculate prices.`, generation, fetcher, turns, runId);
      assumptionProgress.cases[key] = result;
      if (result === "cancelled") return null;
      if (result !== "finished") return finish({ research, assumptions: result, composition: "not_run" });
    }
  }
  const assume = await runLoop(env, step, state, { recipeId: "valuation-assume", system: ASSUME_SYSTEM, allow: mode.kind === "snapshot" ? [...ASSUMPTION_TOOLS, "submit_next_quarter_forecast"] : ASSUMPTION_TOOLS, budget: BUDGET.assume, tool: "valuation" }, `${opening}\n\nRecorded draft: ${JSON.stringify(state.valuationDraft ?? null)}\n${state.insufficient ? `The model is explicitly insufficient: ${state.insufficient}. Record valuationSafety as null with its gap.` : "All requested paths are recorded. Start with calculate_prepared_valuation({}); do not re-emit the whole model. If calculation identifies a problem, replace only that case or the shared parameters, then calculate again."}` + (mode.kind === "snapshot" ? "\nBefore finish_assumptions, submit_next_quarter_forecast from the same frozen evidence (not a mechanical annual/4 allocation), or explicitly say why it is unavailable." : ""), generation, fetcher, turns, runId);
  assumptionProgress.calculation = assume;
  if (assume === "cancelled") return null;
  if (assume !== "finished") return finish({ research, assumptions: assume, composition: "not_run" });
  state.redTeam = await redTeam(env, step, state, fetcher, runId, "valuation-redteam");
  if (state.calc && state.redTeam && (state.redTeam.decisiveCounterEvidence || state.redTeam.weakestAssumptions.length > 0)) {
    const priorCalc = state.calc;
    const priorCalcHash = await sha256(JSON.stringify(priorCalc.result));
    const priorDraft = state.valuationDraft ? structuredClone(state.valuationDraft) : undefined;
    const priorSafety = state.dimensions.get("valuationSafety");
    const priorModelGaps = [...state.modelGaps];
    const priorAssumptionsDone = state.assumptionsDone;
    const priorNearTermForecast = state.nearTermForecast ? structuredClone(state.nearTermForecast) : undefined;
    const initialRedTeam = state.redTeam;
    state.redTeamResolution = null;
    const reviseAllow = mode.kind === "snapshot"
      ? [...ASSUMPTION_TOOLS, "submit_next_quarter_forecast", "confirm_redteam_resolution"]
      : [...ASSUMPTION_TOOLS, "read_business_guide", "read_company_memory", "confirm_redteam_resolution"];
    const revise = await runLoop(env, step, state, { recipeId: "valuation-revise", system: REVISE_SYSTEM, allow: reviseAllow, budget: BUDGET.revise, tool: "valuation" }, openingRevise(state, initialRedTeam), generation, fetcher, turns, runId);
    assumptionProgress.revision = revise;
    if (revise === "cancelled") return null;
    if (!state.calc && !state.insufficient) {
      state.calc = priorCalc;
      if (priorDraft) state.valuationDraft = priorDraft;
      if (priorSafety) state.dimensions.set("valuationSafety", priorSafety);
      state.modelGaps = priorModelGaps;
      state.assumptionsDone = priorAssumptionsDone;
      if (priorNearTermForecast) state.nearTermForecast = priorNearTermForecast;
      state.redTeam = initialRedTeam;
      state.revisedAfterReview = false;
    } else {
      if (!state.dimensions.has("valuationSafety") && priorSafety) state.dimensions.set("valuationSafety", priorSafety);
      const nextCalcHash = state.calc ? await sha256(JSON.stringify(state.calc.result)) : null;
      const calcChanged = nextCalcHash !== priorCalcHash;
      state.revisedAfterReview = calcChanged;
      if (calcChanged && state.calc) {
        const finalRedTeam = await redTeam(env, step, state, fetcher, runId, "valuation-redteam-final");
        state.redTeam = finalRedTeam ?? initialRedTeam;
      } else {
        state.redTeam = initialRedTeam;
      }
    }
  }
  const compose = await runLoop(env, step, state, { recipeId: "valuation-compose", system: COMPOSE_SYSTEM, allow: COMPOSE_TOOLS, budget: BUDGET.compose, tool: "valuation" }, openingCompose(state), generation, fetcher, turns, runId);
  if (compose === "cancelled") return null;
  return finish({ research, assumptions: assume, composition: compose });
}

export async function executeValuationWorkflow(params: ValuationWorkflowParams, step: WorkflowStepLike, env: AnalysisEnv, fetcher: typeof fetch = fetch, runId?: string) {
  if (!valuationTickersFor(env).includes(params.ticker) || env.VALUATION_ENABLED === "false") return { status: "superseded" as const };
  const db = requireDb(env);
  const store = new ValuationStore(db, env);
  const now = await step.do("valuation-time", async () => new Date().toISOString());
  const generation = await step.do("valuation-start", async () => {
    const g = await store.advance(params.ticker, now);
    await store.noteAttempt(params.ticker, { runId: runId ?? "", status: "running", stage: "input", updatedAt: now, reportStatus: null, gaps: [], errorCode: null }, now);
    return g;
  });
  const noteTerminalAttempt = (status: "superseded" | "failed", stage: string, errorCode: string | null) => {
    const completedAt = new Date().toISOString();
    return quietly(() => store.noteAttempt(
      params.ticker,
      { runId: runId ?? "", status, stage, updatedAt: completedAt, reportStatus: null, gaps: [], errorCode },
      completedAt,
      generation,
    ));
  };
  try {
    const input = await step.do("valuation-input", () => buildValuationInput(env, params.ticker, now));
    if (!input || await runFingerprint(input.fingerprint) !== params.fingerprint) {
      await step.do("valuation-abort-input", () => noteTerminalAttempt("superseded", "input", input ? "input_changed" : "missing_input"));
      return { status: "superseded" as const };
    }
  const market = await step.do("valuation-quote", async () => {
    const at = new Date(now);
    const [quote, riskFree, beta, equityRiskPremium, closes, peerQuotes, macroPack] = await Promise.all([
      fetchReferenceQuote(params.ticker, input.currency, fetcher, at),
      fetchRiskFreeRate(input.currency, fetcher, at),
      fetchBeta(params.ticker, input.currency, fetcher, at),
      fetchEquityRiskPremium(input.currency, fetcher, at).catch(() => null),
      fetchWeeklyCloses(params.ticker, fetcher, at),
      fetchPeerQuotes(input.peers.map(p => p.ticker), input.currency, fetcher, at),
      readLatestMacroValuationPack(db).catch(() => null),
    ]);
    // The peers' multiples at their closes (with quality spread) and the company's own two-year EV/EBITDA range, both frozen with the quote.
    const capexTtm = input.facts.find(f => f.id === "capex_ttm")?.value ?? null;
    const ebitdaTtm = input.facts.find(f => f.id === "ebitda_ttm")?.value ?? null;
    const subjectQuality = {
      revenueGrowthTtm: input.diagnostics.find(d => d.key === "revenueGrowthTtm")?.value ?? null,
      operatingMarginTtm: input.facts.find(f => f.id === "operating_margin_ttm")?.value ?? null,
      capexToEbitdaTtm: capexTtm != null && ebitdaTtm != null && ebitdaTtm > 0 ? Math.abs(capexTtm) / ebitdaTtm : null,
    };
    const peerMultiples = peerMultiplesOf(input.peers.map(p => ({ ...p, price: peerQuotes[p.ticker]?.usable ? peerQuotes[p.ticker]!.price : null })), now.slice(0, 10), input.peerBasis, subjectQuality);
    if (peerMultiples) peerMultiples.notes.push(...input.peerNotes);
    const shares = input.facts.find(f => f.id === "shares_outstanding")?.value ?? input.facts.find(f => f.id === "shares_diluted_weighted")?.value ?? null;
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
      // The input moved on while the run worked: this result is not for the current material; the next sweep runs again.
      const fresh = await buildValuationInput(env, params.ticker, new Date().toISOString());
      if (!fresh || await runFingerprint(fresh.fingerprint) !== params.fingerprint) {
        await noteTerminalAttempt("superseded", "publish", "input_changed");
        return { current: false, stored: false, reason: "input changed" };
      }
      const outcome = await store.publish(params.ticker, publication, evidence, generation, params.fingerprint, publication.generatedAt);
      const completedAt = new Date().toISOString();
      const attempt: ValuationAttempt = { runId: runId ?? "", status: publication.reportStatus === "insufficient" ? "empty" : outcome.current ? "succeeded" : "superseded", stage: "publish", updatedAt: completedAt, reportStatus: publication.reportStatus, gaps: publication.gaps, errorCode: null };
      await store.noteAttempt(params.ticker, attempt, completedAt, generation);
      if (outcome.current) await quietly(() => new AiRunStore(db).saveVersion("valuation", params.ticker, { ...publication, trace: turns.slice(-80) }, publication.generatedAt));
      return { ...outcome, reason: outcome.current ? "published" : publication.reportStatus === "insufficient" ? "research incomplete; previous report retained" : "generation moved on" };
    });
    if (!published.current) return { status: publication.reportStatus === "insufficient" ? "empty" as const : "superseded" as const, reason: published.reason, trace: turns.slice(-24).map(t => ({ turn: t.turn, action: t.action, input: t.input.slice(0, 400), observation: t.observation.slice(0, 600) })) };
    return { status: publication.reportStatus === "ready" ? "ready" as const : "empty" as const, reportStatus: publication.reportStatus, verdict: publication.verdict, score: publication.weightedScore, evidence: evidence.length, turns: turns.length, versionId: publication.versionId };
  } catch (error) {
    await noteTerminalAttempt("failed", "workflow", "workflow_failed");
    throw error;
  }
}
