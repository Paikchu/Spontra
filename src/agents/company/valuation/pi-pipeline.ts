import { z } from "zod";
import {
  WORKSPACE_OUT,
  WORKSPACE_REVIEW,
  createWebHostModule,
  emptyWorkspaceWebState,
  pathExists,
  readWorkspaceTextOptional,
  verifyWorkspaceComputations,
  writeWorkspaceFile,
  type ComputerWorkspaceLike,
  type WorkspaceFile,
  type WorkspaceWebState,
} from "../../../ai/computer/index.ts";
import type { HostModuleDispatch } from "../../../ai/computer/workspace.ts";
import type { PiAgentSpec } from "../../../ai/pi/runtime.ts";
import { unpackState } from "../../../ai/pi/state.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  CONFIDENCES,
  VALUATION_DIMENSIONS,
  VALUATION_STAGE_MODULES,
  type ValuationDimension,
  type ValuationDimensionKey,
  type ValuationSections,
  type ValuationStageLayout,
} from "./contract.ts";
import type { CalcRequest } from "./runtime/calculator.ts";
import {
  CITATION,
  calcSchema,
  RESEARCH_BUDGET,
  checkValuationIds,
  ensurePublicContextAdapter,
  evaluateValuationArgs,
  goingConcernOf,
  goingConcernSchema,
  registerEvidence,
  valuationPublicResearchGate,
  type GoingConcernAssessment,
  type RedTeam,
  type ValuationState,
} from "./state.ts";

export type ValuationSpec = {
  state: string;
  generation: number | null;
  runId: string | null;
};

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const PUBLIC_VALUATION_VERSION = "valuation.pi.v1";

const dimensionOutputSchema = z.object({
  key: z.enum(VALUATION_DIMENSIONS),
  score: z.number().nullable(),
  confidence: z.enum(CONFIDENCES),
  rationale: z.string().min(40).max(1200),
  supportingEvidenceIds: z.array(z.string().min(1)).max(12),
  counterEvidenceIds: z.array(z.string().min(1)).max(12),
  gaps: z.array(z.string().max(300)).max(6),
  nextCheck: z.string().min(10).max(400),
  goingConcern: goingConcernSchema.optional(),
});

const redTeamSchema = z.object({
  weakestAssumptions: z
    .array(
      z.object({
        factor: z.string().min(3).max(160),
        why: z.string().min(15).max(900),
        evidenceIds: z.array(z.string().min(1)).max(10),
      }),
    )
    .min(1)
    .max(3),
  decisiveCounterEvidence: z.boolean(),
  counterEvidenceIds: z.array(z.string().min(1)).max(12),
});

const redTeamResolutionSchema = z.object({
  revised: z.boolean(),
  resolutionSummary: z.string().min(20).max(1200),
});

const stageModuleSchema = z.object({
  id: z.enum(VALUATION_STAGE_MODULES),
  headline: z.string().min(2).max(80).optional(),
  lead: z.string().min(4).max(220).optional(),
  presentation: z.enum(["expanded", "collapsed"]),
  emphasis: z.enum(["primary", "standard", "supporting"]).optional(),
});

const composedSchema = z.object({
  sections: z.object({
    summary: z.string().min(40).max(700),
    thesis: z.string().min(60).max(4000),
    expectationsGap: z.string().min(30).max(1600),
    catalysts: z.array(z.string().min(5).max(400)).min(1).max(4),
    counterEvidence: z.array(z.string().min(5).max(400)).min(1).max(4),
    nextChecks: z.array(z.string().min(5).max(400)).min(1).max(4),
    modelNotes: z.string().min(20).max(1000),
  }),
  stageLayout: z
    .object({
      schemaVersion: z.literal("valuation-stage-layout.v1"),
      modules: z
        .array(stageModuleSchema)
        .min(1)
        .max(10)
        .refine((ms) => new Set(ms.map((m) => m.id)).size === ms.length, "stageLayout modules must have unique ids"),
    })
    .optional(),
  coreLogicFailed: z.boolean().default(false),
  decisiveCounterEvidence: z.boolean().default(false),
});

const nearTermForecastInputSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable"), reason: z.string().min(15).max(800) }),
  z.object({
    status: z.literal("available"),
    forecasts: z
      .array(
        z.object({
          metric: z.enum(["revenue", "operating_income", "capex", "cfo"]),
          value: z.number().finite(),
          rationale: z.string().min(30).max(1200),
          evidenceIds: z.array(z.string().min(1)).min(1).max(10),
        }),
      )
      .min(1)
      .max(4),
  }),
]);

const publicUseSchema = z.object({
  reportId: z.string().min(1),
  version: z.string().min(1),
  claimId: z.string().min(1),
  decision: z.enum(["adopted", "rejected", "not_applicable"]),
  reason: z.string().min(5),
  companySources: z.array(z.string()).default([]),
  financialVariable: z.string().min(1),
});

const outputSchemas = {
  "dimensions.json": z.array(dimensionOutputSchema).length(VALUATION_DIMENSIONS.length),
  "going-concern.json": goingConcernSchema,
  "model-request.json": calcSchema,
  "insufficient.json": z.object({ reason: z.string().min(10).max(800), missingFactIds: z.array(z.string()).optional() }),
  "redteam.json": redTeamSchema,
  "redteam-resolution.json": redTeamResolutionSchema,
  "composed.json": composedSchema,
  "near-term-forecast.json": nearTermForecastInputSchema,
  "public-research-uses.json": z.array(publicUseSchema),
};
type OutputFile = keyof typeof outputSchemas;

// A single verification round should report all malformed files. Leave evidence,
// numerical and eligibility checks to the semantic validators below.
async function checkOutputFiles(workspace: ComputerWorkspaceLike, state: ValuationState) {
  const names = Object.keys(outputSchemas) as OutputFile[];
  const files = new Map<OutputFile, string>();
  for (const name of names) {
    const raw = await readWorkspaceTextOptional(workspace.fs, WORKSPACE_OUT + "/" + name);
    if (raw != null) files.set(name, raw);
  }
  const errors: string[] = [];
  const model = files.has("model-request.json");
  if (model === files.has("insufficient.json")) errors.push("Submit exactly one of model-request.json or insufficient.json.");
  const required: OutputFile[] = ["dimensions.json", "composed.json"];
  if (model) required.push("redteam.json", "redteam-resolution.json");
  if (state.frozenSources) required.push("near-term-forecast.json");
  if (state.publicResearch?.reports.length) required.push("public-research-uses.json");
  for (const name of required) if (!files.has(name)) errors.push("Missing out/" + name);
  for (const [name, raw] of files) {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { errors.push(name + " is invalid JSON"); continue; }
    const checked = outputSchemas[name].safeParse(value);
    if (!checked.success) {
      for (const issue of checked.error.issues.slice(0, 5)) {
        errors.push(name + "." + issue.path.join(".") + " — " + issue.message.slice(0, 220));
      }
    }
  }
  return { files, errors };
}

export const PURE_PI_VALUATION_SYSTEM = `You are a single autonomous equity valuation analyst operating inside a persistent SQLite DO Workspace with an isolated V8 JS execution runtime (codemode).

Your runtime provides:
- Workspace file tools: read, write, edit, ls, find, grep.
- exec: runs an async ESM JavaScript function inside the Dynamic Worker runtime with:
  - codemode:utils (parseCsv, parseCsvRows, round, safeDiv, pctChange, bpsDiff, cagr)
  - codemode:web (search, read for non-SEC public pages up to budget; web.read automatically returns an evidenceId)
  - codemode:valuation (calculate(request), and optional filing/transcript/business-guide lookup helpers when live)
  - codemode:spontra (verify() to validate all deliverables in /workspace/out/)

Rules:
Start with /workspace/in/schemas/*.json, especially model-request.json. These are exact input schemas. The prior calculator request is illustrative and uses a different shape. Build a first complete draft early, run verify, then reserve the remaining turns to address every error. Never use made-up evidence or placeholder numbers to test the calculator.

1. Never invent financial numbers or cite unregistered evidence IDs. Facts belong in model arrays; narrative citations use bracketed registered [e...] evidence IDs.
2. Call codemode:valuation.calculate(request) using the exact CalcArgs schema documented in /workspace/CONTRACT.md (and seeded in /workspace/in/prior-request.json) before writing /workspace/out/composed.json.
3. Perform self-critical counter-evidence review in /workspace/out/redteam.json and /workspace/out/redteam-resolution.json before composing the memo.
4. Always invoke codemode:spontra.verify() inside exec and resolve every reported issue before ending your turn.`;

export function buildValuationContractMarkdown(options: {
  ticker: string;
  hasPriorRequest: boolean;
  isSnapshot: boolean;
  hasPublicResearch: boolean;
}): string {
  return `# Valuation Agent Deliverable Contract

Company: \`${options.ticker}\` · Research Model: Single-Agent Pure Pi + Codemode (${PUBLIC_VALUATION_VERSION})

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/valuation-input.json\`: validated trailing financial facts, historical distributions, diagnostics, RPO schedule, management targets, businessGuideSummary, memoryItems, postmortem, documents, transcripts.
- \`/workspace/in/market.json\`: reference quote, risk-free rate, beta, macro valuation pack (including yieldCurveAnalysis, activeSignals, curve slopes, ERP, credit spreads, and macro stress shocks), equity risk premium, peer multiples, EV/EBITDA multiple history.
  - **Macro & Yield Curve Discipline**: If \`macroPack.discountAnchors.yieldCurveAnalysis.isInverted\` is true (or \`status === "bull_steepening_uninvert"\`) or \`macroPack.activeSignals\` contains \`alert\`/\`critical\` signals, explicitly evaluate the impact on this company's WACC/ERP, debt refinancing wall, cyclical revenue/margin resilience, and terminal growth inside \`financialResilience\`, \`valuationSafety\`, \`redteam.json\`, and \`composed.json\`.
- \`/workspace/in/evidence.json\`: pre-registered evidence passages keyed by \`evidenceId\` (\`e...\`).
${options.hasPriorRequest ? "- `/workspace/in/prior-request.json`: CalcArgs-shaped baseline calculator template (and raw CalcRequest reference) derived from company history.\n" : ""}${
    options.isSnapshot
      ? "- `/workspace/in/frozen-sources.json`: frozen point-in-time sources (historical evaluation mode; do not use live web).\n"
      : ""
  }${
    options.hasPublicResearch
      ? "- `/workspace/in/public-research.json`: frozen macro & industry research reports + coverage gaps.\n"
      : ""
  }
## 2. Host Modules inside \`exec\`
- \`import * as valuation from "codemode:valuation"\`:
  - \`await valuation.calculate(request)\` -> validates \`CalcArgs\` schema + evidence IDs, runs DCF / multiples calculator, returns \`{ ok, result, errors }\`.
  - Use host-registered evidence IDs only. Do not write new-evidence.json. Snapshot mode can only use frozen inputs. Live helpers (when available): \`await valuation.readFilingPassage({ accession, query })\`, \`await valuation.readTranscript({ transcriptId, focus })\`, \`await valuation.readBusinessGuide({ businessId? })\` -> returns excerpts AND registers citable \`[e...]\` IDs automatically.
  - \`CalcArgs\` required top-level shape for \`valuation.calculate(request)\` & \`/workspace/out/model-request.json\`:
    - \`modelType\`, \`midYear\` (boolean), \`forwardYears\` (1..5)
    - \`discountRate\`: \`{ basis: "wacc"|"cost_of_equity", riskFree, beta, equityRiskPremium, costOfDebt, taxRate, equityWeight, rationale }\` where each component is \`{ value: number|null, source: string, evidenceIds: string[] }\`
    - \`shares\`: \`{ baseFactId, dilutionPercent, rationale }\`
    - \`bridge\`: \`{ leaseTreatment: "operating_expense", nonOperatingAssets, debtAndClaims, nonOperatingEquityAdjustment, notes }\`
    - \`scenarios\`: \`{ bear, base, bull }\` each with \`{ narrative, triggers, invalidation, evidenceIds, drivers, assumptions: { revenue, margin, capex } }\` (each judgement has \`{ rationale, evidenceIds }\`)
    - \`fairValueBasis\`: \`{ status: "available", kind: "normal_cases", lower, upper, rationale, evidenceIds }\` or \`{ status: "unavailable", reason, evidenceIds }\`
    - \`methodWeights\`: \`{ dcf, ev_ebitda_forward, pe_forward }\` summing to 1 (each \`{ weight, rationale, evidenceIds }\`)
    - \`scenarioProbabilities\`: \`{ bear, base, management, bull }\` summing to 1 (each \`{ probability, rationale, evidenceIds }\`)
    - \`managementComparison\`: \`null | { explanation, evidenceIds }\`, \`consensus\`: \`{ status: "cited", ... } | { status: "unavailable", reason }\`
- \`import * as web from "codemode:web"\` (non-SEC public pages only; \`web.read\` registers and returns \`evidenceId\`, subject to search/read quotas).
- \`import * as utils from "codemode:utils"\` (\`round\`, \`safeDiv\`, \`pctChange\`, \`cagr\`, \`parseCsv\`).
- \`import * as spontra from "codemode:spontra"\`: \`await spontra.verify()\`.

Read the matching schema in /workspace/in/schemas/ before writing each file. Eligible evidenceIds in arrays are bare IDs. Add brackets only inside prose. A scored non-valuation dimension needs a registered SEC passage. For goingConcern use status "resolved", "unresolved" or "unknown", a rationale and an array of {evidenceId,quote} objects quoting the SEC source. Include those IDs in financialResilience. In redteam.json include one to three weakestAssumptions, boolean decisiveCounterEvidence and counterEvidenceIds. Submit redteam-resolution.json with boolean revised and a resolutionSummary of at least 20 characters. Avoid custom computation scripts when the built-in model suffices.

## 3. Required Deliverables (\`/workspace/out/\`)
1. \`/workspace/out/dimensions.json\`: JSON array covering ALL 5 dimensions: \`${VALUATION_DIMENSIONS.join(", ")}\` (scores \`0..10\` in \`0.5\` steps or \`null\` with \`gaps\`; cite \`[e...]\` evidence IDs).
2. \`/workspace/out/model-request.json\` (passing \`valuation.calculate(...)\`) OR \`/workspace/out/insufficient.json\` (\`{ "reason": "...", "missingFactIds": [...] }\`).
3. \`/workspace/out/redteam.json\` (\`{ weakestAssumptions: [{ factor, why, evidenceIds }], decisiveCounterEvidence, counterEvidenceIds }\`) AND \`/workspace/out/redteam-resolution.json\` (\`{ revised, resolutionSummary }\`) (required whenever a model is computed).
4. \`/workspace/out/composed.json\`:
   - \`sections\`: \`{ summary (<=700), thesis (<=4000), expectationsGap (<=1600), catalysts (1..4, <=400), counterEvidence (1..4, <=400), nextChecks (1..4, <=400), modelNotes (<=1000) }\`.
   - \`stageLayout\` (optional): \`{ schemaVersion: "valuation-stage-layout.v1", modules: [...] }\`.
   - \`coreLogicFailed\`, \`decisiveCounterEvidence\` (booleans). Cite registered \`[e...]\` IDs in brackets.
5. Optional/conditional deliverables:
   - \`/workspace/out/going-concern.json\` (or embedded \`goingConcern\` inside \`financialResilience\`).
   - \`/workspace/out/calc.js\` + \`/workspace/out/computations.json\` (for custom bridge/sensitivity derivations; verified deterministically in read-only \`reexec\`).${
     options.isSnapshot
       ? `\n   - \`/workspace/out/near-term-forecast.json\` (REQUIRED in frozen snapshot mode): \`{ "status": "available", "forecasts": [...] }\` or \`{ "status": "unavailable", "reason": "..." }\`.`
       : ""
   }${
     options.hasPublicResearch
       ? `\n   - \`/workspace/out/public-research-uses.json\` (REQUIRED): array of \`{ reportId, version, claimId, decision ("adopted"|"rejected"|"not_applicable"), reason, companySources, financialVariable }\` covering every frozen report.`
       : ""
   }

## 4. Verification
Run \`spontra.verify()\` inside \`exec\` before stopping. Failures are also written to \`${REVIEW_ISSUES_PATH}\`.
`;
}

function priorCalcArgsTemplate(state: ValuationState, prior: CalcRequest): Record<string, unknown> {
  const dc = prior.discountRate.components;
  const rfIds = state.marketEvidenceIds?.riskFree ? [state.marketEvidenceIds.riskFree] : [];
  const betaIds = state.marketEvidenceIds?.beta ? [state.marketEvidenceIds.beta] : [];
  const erpIds = state.marketEvidenceIds?.equityRiskPremium ? [state.marketEvidenceIds.equityRiskPremium] : [];
  const defaultShareFactId =
    state.input.facts.some((f) => f.id === "shares_diluted_weighted")
      ? "shares_diluted_weighted"
      : "shares_outstanding";
  const scenarioTemplate = (key: "bear" | "base" | "bull") => {
    const s = prior.scenarios[key];
    return {
      narrative: s.narrative,
      triggers: ["Verify historical growth & margin persistence against latest filings and management commentary."],
      invalidation: ["Revise if structural margin compression or capital intensity breaks baseline assumptions."],
      evidenceIds: [],
      drivers: s.drivers,
      assumptions: {
        revenue: { rationale: `Prior ${key} revenue growth trajectory derived from historical distribution.`, evidenceIds: [] },
        margin: { rationale: `Prior ${key} operating margin trajectory anchored to historical median/quartiles.`, evidenceIds: [] },
        capex: { rationale: `Prior ${key} reinvestment & build capex schedule anchored to capital intensity.`, evidenceIds: [] },
      },
    };
  };
  return {
    note: "Structured CalcArgs seed converted from prior CalcRequest; supply registered evidenceIds ([e...]) and scenario judgements before calling valuation.calculate(request).",
    modelType: prior.modelType,
    midYear: prior.midYear,
    forwardYears: 2,
    discountRate: {
      basis: prior.discountRate.basis,
      riskFree: { value: dc?.riskFree ?? null, source: "Prior risk-free rate anchor", evidenceIds: rfIds },
      beta: { value: dc?.beta ?? null, source: "Prior beta estimate", evidenceIds: betaIds },
      equityRiskPremium: { value: dc?.equityRiskPremium ?? 0.045, source: "Prior equity risk premium placeholder", evidenceIds: erpIds },
      costOfDebt: { value: dc?.costOfDebt ?? null, source: "Prior trailing interest / macro debt anchor", evidenceIds: [] },
      taxRate: { value: dc?.taxRate ?? 0.21, source: "Prior effective/statutory tax rate", evidenceIds: [] },
      equityWeight: { value: dc?.equityWeight ?? 0.8, source: "Prior market-cap equity weight", evidenceIds: [] },
      rationale: prior.discountRate.rationale,
    },
    shares: {
      baseFactId: defaultShareFactId,
      dilutionPercent: 0,
      rationale: "Baseline diluted/outstanding share count from validated financial facts.",
    },
    bridge: prior.bridge,
    scenarios: {
      bear: scenarioTemplate("bear"),
      base: scenarioTemplate("base"),
      bull: scenarioTemplate("bull"),
    },
  };
}

export function buildValuationWorkspaceFiles(deps: {
  state: ValuationState;
  priorRequest?: CalcRequest | null;
}): WorkspaceFile[] {
  const { state, priorRequest } = deps;
  const files: WorkspaceFile[] = [
    {
      path: "/workspace/CONTRACT.md",
      content: buildValuationContractMarkdown({
        ticker: state.input.ticker,
        hasPriorRequest: Boolean(priorRequest),
        isSnapshot: Boolean(state.frozenSources),
        hasPublicResearch: Boolean(state.publicResearch?.reports.length),
      }),
      readOnly: true,
    },
    {
      path: "/workspace/in/valuation-input.json",
      content: JSON.stringify(state.input, null, 2),
      readOnly: true,
    },
    {
      path: "/workspace/in/market.json",
      content: JSON.stringify(
        {
          quote: state.quote,
          riskFree: state.riskFree,
          beta: state.beta,
          macroPack: state.macroPack ?? null,
          equityRiskPremium: state.equityRiskPremium ?? null,
          peerMultiples: state.peerMultiples,
          multipleHistory: state.multipleHistory,
        },
        null,
        2,
      ),
      readOnly: true,
    },
    {
      path: "/workspace/in/evidence.json",
      content: JSON.stringify([...state.evidence.values()], null, 2),
      readOnly: true,
    },
  ];
  for (const [name, schema] of Object.entries(outputSchemas)) {
    files.push({
      path: "/workspace/in/schemas/" + name,
      content: JSON.stringify(z.toJSONSchema(schema, { io: "input", reused: "ref" })),
      readOnly: true,
    });
  }
  if (priorRequest) {
    files.push({
      path: "/workspace/in/prior-request.json",
      content: JSON.stringify(priorCalcArgsTemplate(state, priorRequest), null, 2),
      readOnly: true,
    });
  }
  if (state.frozenSources) {
    files.push({
      path: "/workspace/in/frozen-sources.json",
      content: JSON.stringify(state.frozenSources, null, 2),
      readOnly: true,
    });
  }
  if (state.publicResearch) {
    files.push({
      path: "/workspace/in/public-research.json",
      content: JSON.stringify(state.publicResearch, null, 2),
      readOnly: true,
    });
  }
  return files;
}

export type ValuationVerifyResult = {
  ok: boolean;
  errors: string[];
  state?: ValuationState;
};

function cloneValuationState(base: ValuationState): ValuationState {
  return {
    ...base,
    evidence: new Map(base.evidence),
    dimensions: new Map(base.dimensions),
    hits: [...base.hits],
    used: { ...base.used },
    modelGaps: [...base.modelGaps],
    ...(base.publicContextState
      ? {
          publicContextState: {
            ...base.publicContextState,
            composer: structuredClone(base.publicContextState.composer),
            ...(base.publicContextState.publicClaimsRead ? { publicClaimsRead: [...base.publicContextState.publicClaimsRead] } : {}),
            ...(base.publicContextState.researchUses ? { researchUses: [...base.publicContextState.researchUses] } : {}),
          },
        }
      : {}),
  };
}

async function persistValuationIssues(workspace: ComputerWorkspaceLike, errors: string[]): Promise<ValuationVerifyResult> {
  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);
  return { ok: false, errors };
}

/**
 * Deterministic verification for single-agent Valuation deliverables in `/workspace/out/`.
 */
export async function verifyValuationDeliverables(
  workspace: ComputerWorkspaceLike,
  baseState: ValuationState,
): Promise<ValuationVerifyResult> {
  const next = cloneValuationState(baseState);
  const errors: string[] = [];
  if (await pathExists(workspace.fs, WORKSPACE_OUT+"/new-evidence.json")) {
    return persistValuationIssues(workspace, ["Remove new-evidence.json. Cite evidence IDs from the host readers or frozen inputs only."]);
  }

  const checked = await checkOutputFiles(workspace, next);
  if (checked.errors.length) return persistValuationIssues(workspace, checked.errors);
  const rawFile = (name: OutputFile) => checked.files.get(name) ?? null;

  // 2. Optional calc.js / calc.mjs + computations.json
  const hasCalc =
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.js`)) ||
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/calc.mjs`)) ||
    (await pathExists(workspace.fs, `${WORKSPACE_OUT}/computations.json`));
  if (hasCalc) {
    const validRefs = new Set([
      ...next.input.facts.map((f) => f.id),
      ...next.evidence.keys(),
    ]);
    const reexec = await verifyWorkspaceComputations(workspace, {
      validSourceRefs: validRefs,
      persistVerified: false,
    });
    if (!reexec.ok) {
      return persistValuationIssues(workspace, reexec.errors);
    }
  }

  // 3. Optional going-concern.json
  const rawGc = rawFile("going-concern.json");
  if (rawGc !== null) {
    try {
      next.goingConcern = goingConcernSchema.parse(JSON.parse(rawGc));
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/going-concern.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 4. Required dimensions.json
  const rawDims = rawFile("dimensions.json");
  if (!rawDims) {
    return persistValuationIssues(workspace, [`Missing ${WORKSPACE_OUT}/dimensions.json`]);
  }
  let dims: Array<z.infer<typeof dimensionOutputSchema>>;
  try {
    dims = outputSchemas["dimensions.json"].parse(JSON.parse(rawDims));
  } catch (err) {
    return persistValuationIssues(workspace, [`Invalid out/dimensions.json: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const byKey = new Map<ValuationDimensionKey, ValuationDimension>();
  for (const rawDim of dims) {
    const { goingConcern, ...dim } = rawDim;
    if (dim.score != null && (dim.score < 0 || dim.score > 10 || Math.abs(dim.score * 2 - Math.round(dim.score * 2)) > 1e-9)) {
      errors.push(`dimension "${dim.key}": score must be 0-10 in steps of 0.5 or null`);
    }
    errors.push(
      ...checkValuationIds(next, dim.supportingEvidenceIds, `dimension "${dim.key}" supportingEvidenceIds`),
      ...checkValuationIds(next, dim.counterEvidenceIds, `dimension "${dim.key}" counterEvidenceIds`),
    );
    if (
      dim.score != null &&
      dim.key !== "valuationSafety" &&
      !dim.supportingEvidenceIds.some((id) => next.evidence.get(id)?.kind === "sec")
    ) {
      errors.push(`dimension "${dim.key}": scored dimension needs at least one SEC filing passage among supportingEvidenceIds`);
    }
    if (dim.score == null && !dim.gaps.length) {
      errors.push(`dimension "${dim.key}": unscored dimension must list concrete gaps`);
    }
    if (goingConcern && dim.key !== "financialResilience") {
      errors.push(`dimension "${dim.key}": goingConcern belongs only on financialResilience`);
    }
    if (dim.key === "financialResilience") {
      const gc: GoingConcernAssessment | undefined = goingConcern ?? next.goingConcern;
      if (gc) {
        next.goingConcern = gc;
        try {
          if (goingConcernOf(next, gc) === "unresolved" && dim.score != null && dim.score > 7.5) {
            errors.push("financialResilience cannot exceed 7.5 with unresolved going-concern evidence");
          }
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
        for (const cite of gc.evidence) {
          if (![...dim.supportingEvidenceIds, ...dim.counterEvidenceIds].includes(cite.evidenceId)) {
            errors.push(`goingConcern evidence ${cite.evidenceId} must also be cited on financialResilience`);
          }
        }
      }
    }
    byKey.set(dim.key, dim);
  }
  const missingDims = VALUATION_DIMENSIONS.filter((k) => !byKey.has(k));
  if (missingDims.length) {
    errors.push(`dimensions.json missing required dimensions: ${missingDims.join(", ")}`);
  }
  if (errors.length) return persistValuationIssues(workspace, errors);
  next.dimensions = byKey;
  next.researchDone = true;

  // 5. Required model-request.json or insufficient.json
  const rawIns = rawFile("insufficient.json");
  const rawReq = rawFile("model-request.json");
  if (!rawIns && !rawReq) {
    return persistValuationIssues(workspace, [`Provide either ${WORKSPACE_OUT}/model-request.json or ${WORKSPACE_OUT}/insufficient.json`]);
  }
  if (rawIns) {
    try {
      const ins = outputSchemas["insufficient.json"].parse(JSON.parse(rawIns));
      next.insufficient = ins.reason;
      next.calc = null;
      next.modelGaps = [
        {
          code: "missing_inputs",
          message: ins.reason,
          evidenceIds: [],
          ...(ins.missingFactIds?.length ? { field: ins.missingFactIds.join(",") } : {}),
        },
      ];
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/insufficient.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  } else if (rawReq) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawReq);
    } catch (err) {
      return persistValuationIssues(workspace, [`out/model-request.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`]);
    }
    const evaluated = await evaluateValuationArgs(next, parsedJson);
    if (!evaluated.ok) {
      return persistValuationIssues(workspace, evaluated.errors);
    }
    next.calc = { request: evaluated.request, result: evaluated.result };
    next.modelGaps = evaluated.gaps;
    next.insufficient = null;
  }
  next.assumptionsDone = true;

  // 6. Red-team self-audit & resolution (mandatory when model was computed)
  const rawRedTeam = rawFile("redteam.json");
  const rawResolution = rawFile("redteam-resolution.json");
  if (next.calc) {
    if (!rawRedTeam) {
      return persistValuationIssues(workspace, [`Missing ${WORKSPACE_OUT}/redteam.json`]);
    }
    if (!rawResolution) {
      return persistValuationIssues(workspace, [`Missing ${WORKSPACE_OUT}/redteam-resolution.json`]);
    }
  }
  if (rawRedTeam) {
    try {
      const rt = redTeamSchema.parse(JSON.parse(rawRedTeam));
      for (const [idx, w] of rt.weakestAssumptions.entries()) {
        errors.push(...checkValuationIds(next, w.evidenceIds, `redteam.weakestAssumptions[${idx}]`));
      }
      errors.push(...checkValuationIds(next, rt.counterEvidenceIds, "redteam.counterEvidenceIds"));
      if (errors.length) return persistValuationIssues(workspace, errors);
      next.redTeam = {
        weakestAssumptions: rt.weakestAssumptions,
        decisiveCounterEvidence: rt.decisiveCounterEvidence && rt.counterEvidenceIds.length > 0,
        counterEvidenceIds: rt.counterEvidenceIds,
      } satisfies RedTeam;
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/redteam.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }
  if (rawResolution) {
    try {
      const res = redTeamResolutionSchema.parse(JSON.parse(rawResolution));
      const cited = [...res.resolutionSummary.matchAll(CITATION)].map((m) => m[0]);
      const unknown = cited.filter((id) => !next.evidence.has(id));
      if (unknown.length) {
        return persistValuationIssues(workspace, [`out/redteam-resolution.json cites unknown evidence IDs: ${[...new Set(unknown)].join(", ")}`]);
      }
      next.redTeamResolution = res;
      next.revisedAfterReview = res.revised;
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/redteam-resolution.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 7. Optional / conditional near-term-forecast.json
  const rawForecast = rawFile("near-term-forecast.json");
  if (next.frozenSources && !rawForecast) {
    return persistValuationIssues(workspace, [`Missing ${WORKSPACE_OUT}/near-term-forecast.json required in snapshot mode`]);
  }
  if (rawForecast) {
    try {
      const parsed = nearTermForecastInputSchema.parse(JSON.parse(rawForecast));
      if (parsed.status === "unavailable") {
        next.nearTermForecast = parsed;
      } else {
        if (new Set(parsed.forecasts.map((f) => f.metric)).size !== parsed.forecasts.length) {
          throw new Error("Each near-term forecast metric must be unique");
        }
        const badIds = parsed.forecasts.flatMap((f) => checkValuationIds(next, f.evidenceIds, `forecast.${f.metric}`));
        if (badIds.length) throw new Error(badIds.join("; "));
        const end = new Date(`${next.input.financialPeriodEnd}T00:00:00Z`);
        const periodStart = new Date(end.getTime() + 86_400_000).toISOString().slice(0, 10);
        const daysInEndMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
        const isMonthEndAnchored = end.getUTCDate() >= daysInEndMonth - 4;
        const periodEnd = isMonthEndAnchored
          ? new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 4, 0)).toISOString().slice(0, 10)
          : new Date(end.getTime() + 91 * 86_400_000).toISOString().slice(0, 10);
        next.nearTermForecast = {
          status: "available",
          forecasts: parsed.forecasts.map((f) => ({ ...f, periodStart, periodEnd, unit: "USD", basis: "gaap" })),
        };
      }
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/near-term-forecast.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 8. Conditional public-research-uses.json
  const rawUses = rawFile("public-research-uses.json");
  if (rawUses) {
    try {
      const parsedUses = outputSchemas["public-research-uses.json"].parse(JSON.parse(rawUses));
      if (next.publicResearch) {
        const claimMap = new Map<string, { shockId: string }>();
        for (const { report } of next.publicResearch.reports) {
          for (const claim of report.claims) {
            claimMap.set(`${report.reportId}:${report.version}:${claim.id}`, { shockId: claim.shockId });
          }
        }
        const adoptedShockVars = new Set<string>();
        for (const use of parsedUses) {
          const claimMeta = claimMap.get(`${use.reportId}:${use.version}:${use.claimId}`);
          if (!claimMeta) {
            throw new Error(`Unknown frozen public research claim ${use.reportId}@${use.version}:${use.claimId}`);
          }
          const badSources = checkValuationIds(next, use.companySources, `publicUse(${use.claimId}).companySources`);
          if (badSources.length) {
            throw new Error(badSources.join("; "));
          }
          if (use.decision === "adopted") {
            const shockVarKey = `${claimMeta.shockId}:${use.financialVariable}`;
            if (adoptedShockVars.has(shockVarKey)) {
              throw new Error(`Duplicate adopted shock mapping for (${claimMeta.shockId}, ${use.financialVariable})`);
            }
            adoptedShockVars.add(shockVarKey);
          }
        }
      }
      const adapter = ensurePublicContextAdapter(next);
      adapter.publicResearchRead = true;
      adapter.researchUses = parsedUses;
      if (adapter.composer.researchContext) {
        adapter.composer.researchContext.uses = parsedUses;
      } else if (next.publicResearch) {
        adapter.composer.researchContext = {
          asOf: next.publicResearch.asOf,
          mappingVersions: next.publicResearch.mappingVersions,
          reports: next.publicResearch.reports.map(({ report }) => ({
            reportId: report.reportId,
            version: report.version,
            title: report.title,
            asOf: report.asOf,
            type: report.type,
            scope: report.scope.description,
          })),
          uses: parsedUses,
          gaps: next.publicResearch.gaps,
        };
      }
    } catch (err) {
      return persistValuationIssues(workspace, [`Invalid out/public-research-uses.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 9. Required composed.json
  const rawComposed = rawFile("composed.json");
  if (!rawComposed) {
    return persistValuationIssues(workspace, [`Missing ${WORKSPACE_OUT}/composed.json`]);
  }
  try {
    const parsed = composedSchema.parse(JSON.parse(rawComposed));
    const proseCited = [
      ...`${parsed.sections.summary} ${parsed.sections.thesis} ${parsed.sections.expectationsGap} ${parsed.sections.catalysts.join(" ")} ${parsed.sections.counterEvidence.join(" ")}`.matchAll(
        CITATION,
      ),
    ].map((m) => m[0]);
    const layoutCited = [
      ...(parsed.stageLayout?.modules ?? [])
        .flatMap((m) => [m.headline ?? "", m.lead ?? ""])
        .join(" ")
        .matchAll(CITATION),
    ].map((m) => m[0]);
    const unknown = [...proseCited, ...layoutCited].filter((id) => !next.evidence.has(id));
    if (unknown.length) {
      return persistValuationIssues(workspace, [`out/composed.json cites unknown evidence IDs: ${[...new Set(unknown)].join(", ")}`]);
    }
    if (!proseCited.length) {
      return persistValuationIssues(workspace, ["out/composed.json must cite at least one registered [e...] evidence ID"]);
    }
    next.composed = {
      sections: parsed.sections as ValuationSections,
      ...(parsed.stageLayout ? { stageLayout: parsed.stageLayout as ValuationStageLayout } : {}),
      coreLogicFailed: parsed.coreLogicFailed,
      decisiveCounterEvidence: parsed.decisiveCounterEvidence,
    };
  } catch (err) {
    return persistValuationIssues(workspace, [`Invalid out/composed.json: ${err instanceof Error ? err.message : String(err)}`]);
  }

  const publicGateError = valuationPublicResearchGate(next);
  if (publicGateError) {
    return persistValuationIssues(workspace, [publicGateError]);
  }

  await writeWorkspaceFile(
    workspace.fs,
    REVIEW_ISSUES_PATH,
    JSON.stringify({ ok: true, errors: [], checkedAt: new Date().toISOString() }, null, 2),
  ).catch(() => undefined);

  return { ok: true, errors: [], state: next };
}

/**
 * Pure single-agent PiHarness loader for Company Valuation (`valuationPiLoader`).
 */
export async function valuationPiLoader(
  spec: ValuationSpec,
  env: AnalysisEnv,
  loaderOptions?: { skipWorkspaceFiles?: boolean },
): Promise<PiAgentSpec<ValuationState>> {
  const [{ effectiveProviderFor, modelFor, reasoningFor }, { requireDb }, { ValuationStore }, { priorRequest }] = await Promise.all([
    import("../../../ai/config.ts"),
    import("../../../core.ts"),
    import("./store.ts"),
    import("./workflow.ts"),
  ]);

  const start = unpackState<ValuationState>(spec.state);
  if (start.frozenSources?.length) {
    for (const s of start.frozenSources) {
      await registerEvidence(
        start,
        {
          passageId: s.sourceId,
          documentId: s.sourceId,
          title: s.title,
          form: s.form,
          filedAt: s.publishedAt,
          url: s.url,
          path: ["frozen source", s.form],
          text: s.text,
        },
        s.kind,
        s.publishedAt,
      );
    }
  }
  const prior = loaderOptions?.skipWorkspaceFiles ? null : priorRequest(start);
  const workspaceFiles = loaderOptions?.skipWorkspaceFiles ? [] : buildValuationWorkspaceFiles({ state: start, priorRequest: prior });
  const webState: WorkspaceWebState = emptyWorkspaceWebState();

  const reserveEligibility = async () => {
    if (spec.generation === null) return true;
    const db = requireDb(env);
    const store = new ValuationStore(db, env);
    const row = await db
      .prepare("SELECT generate FROM business_feature_settings WHERE ticker = ? AND feature = 'valuation'")
      .bind(start.input.ticker)
      .first<{ generate: number | null }>()
      .catch(() => null);
    if (row && row.generate === 0) {
      start.cancelled = true;
      return false;
    }
    const global = await db
      .prepare("SELECT generate FROM business_feature_settings WHERE ticker = '*' AND feature = 'valuation'")
      .bind()
      .first<{ generate: number | null }>()
      .catch(() => null);
    if (global && global.generate === 0) {
      start.cancelled = true;
      return false;
    }
    const ok = (await store.current(start.input.ticker))?.request_generation === spec.generation;
    if (!ok) start.cancelled = true;
    return ok;
  };

  return {
    kind: "valuation",
    phase: "valuation",
    label: `${start.input.ticker} · Single-Agent Valuation`,
    providerId: effectiveProviderFor(env, "valuation"),
    model: modelFor(env, "valuation"),
    effort: reasoningFor(env, "valuation"),
    maxTurns: 90,
    wallMs: 60 * 60_000,
    systemPrompt: PURE_PI_VALUATION_SYSTEM,
    workspaceFiles,
    enableExec: true,
    ledger: {
      kind: "valuation",
      ticker: start.input.ticker,
      ...(spec.runId ? { runId: spec.runId } : {}),
    },
    hostState: {web: webState, evidence: start.evidence},
    reserve: reserveEligibility,
    hostModules: (workspace): HostModuleDispatch => {
      const baseWeb = start.frozenSources
        ? null
        : createWebHostModule(
            env,
            {
              operationId: `${spec.runId ?? start.input.ticker}:valuation`,
              mode: "company",
              ticker: start.input.ticker,
              asOf: start.researchAsOf.slice(0, 10),
              maxSearches: RESEARCH_BUDGET.searches,
              maxWebReads: RESEARCH_BUDGET.webReads,
            },
            webState,
          );
      const webMod: NonNullable<HostModuleDispatch["web"]> = baseWeb
        ? {
            search: async (args, ctx) => {
              const res = await baseWeb.search!(args, ctx);
              start.used.searches = webState.used.searches;
              return res;
            },
            read: async (args, ctx) => {
              const page = (await baseWeb.read!(args, ctx)) as {
                id: string;
                url: string;
                title: string;
                publishedAt: string | null;
                text: string;
              };
              start.used.webReads = webState.used.webReads;
              const evidenceId = await registerEvidence(
                start,
                {
                  passageId: `web:${page.id || page.url}`,
                  documentId: `web:${page.id || page.url}`,
                  title: page.title || page.url,
                  form: "web",
                  filedAt: page.publishedAt ?? start.researchAsOf.slice(0, 10),
                  url: page.url,
                  path: ["web", page.title || page.url],
                  text: page.text,
                },
                "web",
                page.publishedAt ?? null,
              );
              return { ...page, evidenceId };
            },
          }
        : {
            search: async () => {
              throw new Error("Live web search disabled in frozen snapshot mode; use /workspace/in/frozen-sources.json");
            },
            read: async () => {
              throw new Error("Live web read disabled in frozen snapshot mode; use /workspace/in/frozen-sources.json");
            },
          };

      return {
        web: webMod,
        valuation: {
          calculate: async (args) => {
            const payload = args[0];
            const res = await evaluateValuationArgs(start, payload);
            if (!res.ok) return { ok: false, errors: res.errors };
            return {
              ok: true,
              range: res.result.range,
              fairValueRange: res.result.fairValueRange ?? null,
              implied: res.result.implied ?? null,
              impliedFrontier: res.result.impliedFrontier ?? null,
              valuationBridge: res.result.valuationBridge ?? null,
              gates: res.result.gates ?? [],
              sensitivities: res.result.sensitivities.slice(0, 6),
              gaps: res.gaps,
            };
          },
          readFilingPassage: async (args) => {
            if (start.frozenSources) return { ok: false, error: "Use frozen evidence only" };
            const input = (args[0] ?? {}) as { accession?: string; query?: string; cursor?: string };
            if (input.query) {
              if (start.used.finds >= RESEARCH_BUDGET.finds) {
                return { ok: false, error: `Filing search budget exhausted (${RESEARCH_BUDGET.finds})` };
              }
            } else if (start.used.reads >= RESEARCH_BUDGET.reads) {
              return { ok: false, error: `Filing read budget exhausted (${RESEARCH_BUDGET.reads})` };
            }
            const { searchFilingMarkdown, readFilingMarkdown } = await import("../../../foundation/filing-material/read.ts");
            const { listFilingMaterials, readMaterialSnapshot } = await import("../../../foundation/filing-material/index.ts");
            const accession = input.accession?.trim() || start.input.documents[0]?.accession;
            if (!accession) return { ok: false, error: "No filing accession available" };
            const mats = await listFilingMaterials(env, start.input.ticker);
            const mat = mats.find((m) => m.filing.accession === accession && m.status === "ready");
            if (!mat || mat.status !== "ready" || mat.filing.filedAt.slice(0,10) > start.researchAsOf.slice(0,10)) return { ok: false, error: `Material not ready for ${accession}` };
            const snapshot = await readMaterialSnapshot(env, mat.ref);
            if (input.query) {
              start.used.finds += 1;
              const found = await searchFilingMarkdown(env, snapshot, { query: input.query, limit: 4 });
              const results: Array<{ evidenceId: string; anchor: string; title: string; text: string }> = [];
              for (const m of found.matches) {
                const passage = await readFilingMarkdown(env, snapshot, { anchor: m.anchor, maxChars: 6_000 });
                const eid = await registerEvidence(
                  start,
                  {
                    passageId: `${accession}:${m.anchor}`,
                    documentId: `${accession}:${mat.ref.version}`,
                    title: `${snapshot.filing.form} (${snapshot.filing.filedAt}) — ${m.title || input.query}`,
                    form: snapshot.filing.form,
                    filedAt: snapshot.filing.filedAt,
                    url: snapshot.filing.documentUrl,
                    path: ["filing search", m.title || input.query],
                    text: passage.text,
                  },
                  "sec",
                  snapshot.filing.filedAt,
                );
                results.push({ evidenceId: eid, anchor: m.anchor, title: m.title, text: passage.text });
              }
              return { ok: true, hits: results };
            }
            start.used.reads += 1;
            const page = await readFilingMarkdown(env, snapshot, { cursor: input.cursor, maxChars: 12_000 });
            const eid = await registerEvidence(
              start,
              {
                passageId: `${accession}:page:${input.cursor ?? "start"}`,
                documentId: `${accession}:${mat.ref.version}`,
                title: `${snapshot.filing.form} (${snapshot.filing.filedAt})`,
                form: snapshot.filing.form,
                filedAt: snapshot.filing.filedAt,
                url: snapshot.filing.documentUrl,
                path: ["filing markdown", input.cursor ?? "start"],
                text: page.text,
              },
              "sec",
              snapshot.filing.filedAt,
            );
            return { ok: true, evidenceId: eid, text: page.text, nextCursor: page.nextCursor };
          },
          readTranscript: async (args) => {
            if (start.frozenSources) return { ok: false, error: "Use frozen evidence only" };
            if (start.used.transcripts >= RESEARCH_BUDGET.transcripts) {
              return { ok: false, error: `Transcript budget exhausted (${RESEARCH_BUDGET.transcripts})` };
            }
            const input = (args[0] ?? {}) as { transcriptId?: string; focus?: string[] };
            const { readyTranscripts } = await import("../earnings/index.ts");
            const db = requireDb(env);
            const meta = start.input.transcripts.find((t) => t.id === input.transcriptId) ?? start.input.transcripts[0];
            if (!meta || meta.filedAt.slice(0,10) > start.researchAsOf.slice(0,10)) return { ok: false, error: "No transcript available" };
            const rows = await readyTranscripts(db, start.input.ticker, "1900-01-01");
            const row = rows.find((r) => r.id === meta.id);
            if (!row) return { ok: false, error: "Transcript body unavailable" };
            start.used.transcripts += 1;
            const terms = (input.focus ?? []).map((f) => f.toLowerCase()).filter(Boolean);
            const lower = row.content.toLowerCase();
            const spots = terms
              .flatMap((t) => {
                const i = lower.indexOf(t);
                return i >= 0 ? [i] : [];
              })
              .sort((a, b) => a - b)
              .slice(0, 4);
            const excerpt = (spots.length ? spots : [0])
              .map((i) => row.content.slice(Math.max(0, i - 400), i + 1200))
              .join("\n…\n")
              .slice(0, 6_000);
            const evidenceId = await registerEvidence(
              start,
              {
                passageId: `transcript:${meta.id}`,
                documentId: `transcript:${meta.id}`,
                title: meta.title,
                form: "transcript",
                filedAt: meta.filedAt,
                url: meta.sourceUrl,
                path: ["earnings call", `FY${meta.fiscalYear} Q${meta.fiscalQuarter}`],
                text: excerpt,
              },
              "web",
              meta.filedAt,
            );
            return { ok: true, evidenceId, title: meta.title, text: excerpt };
          },
          readBusinessGuide: async (args) => {
            if (start.frozenSources) return { ok: false, error: "Use frozen evidence only" };
            const input = (args[0] ?? {}) as { businessId?: string };
            const guide = start.input.businessGuide;
            if (!guide?.businesses?.length || guide.periodEnd > start.researchAsOf.slice(0,10)) return { ok: false, error: "No published business guide available" };
            if (!input.businessId) {
              const summaryText = JSON.stringify({ overview: guide.overview, outlook: guide.companyOutlook, businesses: guide.businesses }, null, 2).slice(0, 6_000);
              const evidenceId = await registerEvidence(
                start,
                {
                  passageId: `guide:${guide.ticker}:${guide.publicationVersion}:overview`,
                  documentId: `guide:${guide.ticker}:${guide.publicationVersion}`,
                  title: `Business Guide Overview (${guide.periodEnd})`,
                  form: "business_guide",
                  filedAt: guide.periodEnd,
                  url: "",
                  path: ["business guide", "overview"],
                  text: summaryText,
                },
                "web",
                guide.periodEnd,
              );
              return { ok: true, evidenceId, text: summaryText };
            }
            const entry =
              guide.businesses.find((b) => b.businessId === input.businessId) ??
              guide.businesses.find(
                (b) =>
                  b.businessId.toLowerCase() === input.businessId!.toLowerCase() ||
                  b.title.toLowerCase() === input.businessId!.toLowerCase(),
              );
            if (!entry) return { ok: false, error: `Unknown businessId "${input.businessId}"` };
            const { readBusinessMapDocument } = await import("../business/reader.ts");
            const doc = await readBusinessMapDocument(requireDb(env), start.input.ticker, guide.publicationVersion, entry.documentId);
            const text = doc ? JSON.stringify(doc).slice(0, 8_000) : entry.title;
            const evidenceId = await registerEvidence(
              start,
              {
                passageId: `guide:${entry.documentId}`,
                documentId: `guide:${guide.ticker}:${guide.publicationVersion}`,
                title: `${entry.title} Business Map`,
                form: "business_guide",
                filedAt: guide.periodEnd,
                url: "",
                path: ["business guide", entry.title],
                text,
              },
              "web",
              guide.periodEnd,
            );
            return { ok: true, evidenceId, text };
          },
        },
        spontra: {
          verify: async () => { const {ok, errors} = await verifyValuationDeliverables(workspace, start); return {ok, errors}; },
        },
      };
    },
    validateBeforeFinish: async (workspace) => {
      const check = await verifyValuationDeliverables(workspace, start);
      if (check.ok) return { ok: true };
      return {
        ok: false,
        feedback: `Valuation deliverables failed verification (saved to ${REVIEW_ISSUES_PATH}):\n${check.errors
          .slice(0, 12)
          .map((e) => `- ${e}`)
          .join("\n")}\nFix the listed issues in /workspace/out/ and re-run codemode:spontra.verify().`,
      };
    },
    finalize: async ({ workspace, status, reason, capped }) => {
      const verified = await verifyValuationDeliverables(workspace, start);
      const finalState = verified.ok && verified.state ? verified.state : {
        ...start,
        verificationGaps: Object.keys(outputSchemas).filter(name => verified.errors.some(error => error.includes(name))),
      };
      const runFailed = !verified.ok && (status === "unanswered" || capped || reason === "aborted");
      return {
        output: finalState,
        state: finalState,
        ok: verified.ok && !finalState.cancelled && !runFailed,
      };
    },
  };
}
