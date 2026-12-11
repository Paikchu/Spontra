import { z } from "zod";
import { createBashTool, FREEHAND_RUNTIME_PROMPT } from "../../../ai/sandbox/bash-tool.ts";
import type { SandboxBashToolState, SandboxExecutor, SandboxWorkspaceFile, SandboxWorkspaceSpec } from "../../../ai/sandbox/contract.ts";
import { verifySandboxComputations } from "../../../ai/sandbox/reexec.ts";
import { WORKSPACE_OUT, WORKSPACE_REVIEW } from "../../../ai/sandbox/workspace.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { Recipe, RecipeSubmitResult } from "../../../lib/recipe.ts";
import {
  CONFIDENCES,
  VALUATION_DIMENSIONS,
  VALUATION_STAGE_MODULES,
  type ValuationDimension,
  type ValuationDimensionKey,
  type ValuationEvidence,
  type ValuationSections,
  type ValuationStageLayout,
} from "./contract.ts";
import type { calculateValuation, CalcRequest } from "./runtime/calculator.ts";
import type { ValuationState } from "./tools.ts";

export type ValuationBashStage = "model" | "revise" | "compose";

export type ValuationBashState = ValuationState & SandboxBashToolState;

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;

const dimensionSchema = z.object({
  key: z.enum(VALUATION_DIMENSIONS),
  score: z.number().min(0).max(10).nullable(),
  confidence: z.enum(CONFIDENCES),
  rationale: z.string().min(10).max(2000),
  supportingEvidenceIds: z.array(z.string().min(1)),
  counterEvidenceIds: z.array(z.string().min(1)),
  gaps: z.array(z.string()),
  nextCheck: z.string().min(3),
});

const goingConcernSchema = z.object({
  status: z.enum(["unresolved", "resolved", "unknown"]),
  rationale: z.string().min(20).max(800),
  evidence: z.array(z.object({ evidenceId: z.string().min(1), quote: z.string().min(20).max(1500) })).max(6),
});

const redTeamResolutionSchema = z.object({
  revised: z.boolean(),
  resolutionSummary: z.string().min(15).max(2000),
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
    summary: z.string().min(20).max(700),
    thesis: z.string().min(20).max(4000),
    expectationsGap: z.string().min(20).max(1600),
    catalysts: z.array(z.string().min(5).max(400)).min(1).max(4),
    counterEvidence: z.array(z.string().min(5).max(400)).min(1).max(4),
    nextChecks: z.array(z.string().min(5).max(400)).min(1).max(4),
    modelNotes: z.string().min(10).max(1000),
  }),
  stageLayout: z
    .object({
      schemaVersion: z.literal("valuation-stage-layout.v1"),
      modules: z.array(stageModuleSchema).min(3).max(10),
    })
    .optional(),
  coreLogicFailed: z.boolean().default(false),
  decisiveCounterEvidence: z.boolean().default(false),
});

const nearTermForecastSchema = z.union([
  z.object({ status: z.literal("unavailable"), reason: z.string().min(5) }),
  z.object({
    status: z.literal("available"),
    forecasts: z
      .array(
        z.object({
          metric: z.string().min(1),
          periodStart: z.string().min(1),
          periodEnd: z.string().min(1),
          value: z.number().finite(),
          unit: z.string().min(1),
          basis: z.string().min(1),
          rationale: z.string().min(5),
          evidenceIds: z.array(z.string().min(1)),
        }),
      )
      .min(1),
  }),
]);

export function buildValuationContractMarkdown(options: {
  ticker: string;
  stage: ValuationBashStage;
  hasRedTeam: boolean;
  hasPriorRequest: boolean;
  isSnapshot: boolean;
}): string {
  const stageDesc =
    options.stage === "model"
      ? "Research dimensions & construct the quantitative DCF/multiples `model-request.json`."
      : options.stage === "revise"
        ? "Address Red-Team counter-evidence (`in/redteam.json`) and emit updated `dimensions.json`, `model-request.json`, and `redteam-resolution.json`."
        : "Author the final investor report in `/workspace/out/composed.json`.";

  return `# Valuation Agent Deliverable Contract

Company: \`${options.ticker}\` · Stage: \`${options.stage}\`
Goal: ${stageDesc}

## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/valuation-input.json\`: historical financials, distributions, diagnostics, facts, management guidance, RPO, postmortem.
- \`/workspace/in/market.json\`: reference quote, risk-free rate, beta, macro pack, ERP, peer multiples, multiple history.
- \`/workspace/in/evidence.json\`: pre-registered evidence passages keyed by \`evidenceId\`.
${options.hasPriorRequest ? "- `/workspace/in/prior-request.json`: baseline calculator input derived from company history.\n" : ""}${options.hasRedTeam ? "- `/workspace/in/redteam.json`: independent red-team counter-evidence & weakest assumptions.\n" : ""}${options.isSnapshot ? "- `/workspace/in/frozen-sources.json`: frozen point-in-time primary sources (no live web calls needed).\n" : "- Controlled non-SEC web proxy: `curl -sS \"http://spontra.internal/web/search?q=...\"` and `\"http://spontra.internal/web/read?hit=...\"`.\n"}
## 2. Required Outputs (\`/workspace/out/\`)
${
  options.stage === "compose"
    ? `- \`/workspace/out/composed.json\`:
  - \`sections\`: \`{ summary (<=700 chars), thesis (<=4000 chars), expectationsGap (<=1600 chars), catalysts (1-4 items, each <=400 chars), counterEvidence (1-4 items, each <=400 chars), nextChecks (1-4 items, each <=400 chars), modelNotes (<=1000 chars) }\`.
  - \`stageLayout\`: optional \`{ schemaVersion: "valuation-stage-layout.v1", modules: [...] }\`.
  - Cite registered evidence IDs in brackets like \`[e1a2b3c4d5]\`. Never cite raw fact keys.`
    : `- \`/workspace/out/dimensions.json\`: JSON array of scored \`ValuationDimension\` objects (all required dimensions: \`${VALUATION_DIMENSIONS.join(", ")}\`). Each score \`0..10\` (0.5 step) or \`null\` with concrete \`gaps\`.
- \`/workspace/out/model-request.json\`: complete \`CalcRequest\` JSON validated by the deterministic valuation calculator (OR \`/workspace/out/insufficient.json\` \`{ "reason": "..." }\` if core model inputs are absent).
- \`/workspace/out/going-concern.json\` (optional): \`{ status: "unresolved" | "resolved" | "unknown", rationale, evidence }\`.
- Optional \`/workspace/out/calc.py\` + \`/workspace/out/computations.json\` for any intermediate bridge/unit checks you compute.${
        options.stage === "revise"
          ? `\n- \`/workspace/out/redteam-resolution.json\` (REQUIRED): \`{ "revised": true|false, "resolutionSummary": "..." }\`.`
          : ""
      }${
        options.isSnapshot
          ? `\n- \`/workspace/out/near-term-forecast.json\`: \`{ "status": "available"|"unavailable", ... }\`.`
          : ""
      }`
}

## 3. Submission
End your turn without calling \`bash\` to submit for deterministic calculation & validation. Errors are written to \`${REVIEW_ISSUES_PATH}\`.
`;
}

export function buildValuationWorkspaceSpec(
  state: ValuationState,
  stage: ValuationBashStage,
  operationId: string,
  priorRequest?: CalcRequest | null,
): SandboxWorkspaceSpec {
  const files: SandboxWorkspaceFile[] = [
    { path: "/workspace/in/valuation-input.json", content: JSON.stringify(state.input, null, 2), readOnly: true },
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
    {
      path: "/workspace/in/dimensions-current.json",
      content: JSON.stringify([...state.dimensions.values()], null, 2),
      readOnly: true,
    },
  ];
  if (priorRequest) {
    files.push({ path: "/workspace/in/prior-request.json", content: JSON.stringify(priorRequest, null, 2), readOnly: true });
  }
  if (state.calc) {
    files.push({ path: "/workspace/in/calc-result.json", content: JSON.stringify(state.calc, null, 2), readOnly: true });
  }
  if (state.redTeam) {
    files.push({ path: "/workspace/in/redteam.json", content: JSON.stringify(state.redTeam, null, 2), readOnly: true });
  }
  if (state.frozenSources) {
    files.push({ path: "/workspace/in/frozen-sources.json", content: JSON.stringify(state.frozenSources, null, 2), readOnly: true });
  }
  if (state.publicResearch) {
    files.push({ path: "/workspace/in/public-research.json", content: JSON.stringify(state.publicResearch, null, 2), readOnly: true });
  }

  return {
    operationId,
    kind: `valuation.${stage}.bash.v1`,
    contractMarkdown: buildValuationContractMarkdown({
      ticker: state.input.ticker,
      stage,
      hasRedTeam: Boolean(state.redTeam),
      hasPriorRequest: Boolean(priorRequest),
      isSnapshot: Boolean(state.frozenSources),
    }),
    files,
  };
}

async function rejectValuation(
  exec: SandboxExecutor,
  stage: string,
  errors: string[],
): Promise<RecipeSubmitResult> {
  const payload = { stage, ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() };
  await exec.mkdir(WORKSPACE_REVIEW, { recursive: true }).catch(() => undefined);
  await exec.writeFile(REVIEW_ISSUES_PATH, JSON.stringify(payload, null, 2)).catch(() => undefined);
  return {
    ok: false,
    feedback: `Valuation submit gate failed at [${stage}] (saved to ${REVIEW_ISSUES_PATH}):\n${errors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`,
  };
}

async function readOptionalFile(exec: SandboxExecutor, path: string): Promise<string | null> {
  try {
    return await exec.readFile(path);
  } catch {
    return null;
  }
}

export async function runValuationBashSubmitGate(
  state: ValuationBashState,
  exec: SandboxExecutor,
  stage: ValuationBashStage,
  options?: { calculate?: typeof calculateValuation },
): Promise<RecipeSubmitResult> {
  if (stage === "compose") {
    const raw = await readOptionalFile(exec, `${WORKSPACE_OUT}/composed.json`);
    if (!raw) return rejectValuation(exec, "compose", [`Missing ${WORKSPACE_OUT}/composed.json`]);
    let parsed: z.infer<typeof composedSchema>;
    try {
      parsed = composedSchema.parse(JSON.parse(raw));
    } catch (err) {
      return rejectValuation(exec, "compose", [`Invalid composed.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
    state.composed = {
      sections: parsed.sections as ValuationSections,
      ...(parsed.stageLayout ? { stageLayout: parsed.stageLayout as ValuationStageLayout } : {}),
      coreLogicFailed: parsed.coreLogicFailed,
      decisiveCounterEvidence: parsed.decisiveCounterEvidence,
    };
    return { ok: true };
  }

  // Optional new evidence registrations
  const rawNewEvidence = await readOptionalFile(exec, `${WORKSPACE_OUT}/new-evidence.json`);
  if (rawNewEvidence) {
    try {
      const list = JSON.parse(rawNewEvidence) as Array<Partial<ValuationEvidence>>;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item?.excerpt || !item?.title) continue;
          const evidenceId = item.evidenceId?.trim() || `e${(await sha256(`${item.url ?? ""}:${item.excerpt}`)).slice(0, 10)}`;
          state.evidence.set(evidenceId, {
            evidenceId,
            kind: item.kind ?? "web",
            title: item.title,
            url: item.url ?? null,
            documentId: item.documentId ?? null,
            passageId: item.passageId ?? null,
            form: item.form ?? null,
            publishedAt: item.publishedAt ?? null,
            fetchedAt: item.fetchedAt ?? new Date().toISOString(),
            excerpt: item.excerpt,
            contentSha256: item.contentSha256 ?? (await sha256(item.excerpt)),
            path: item.path ?? null,
          });
        }
      }
    } catch (err) {
      return rejectValuation(exec, "evidence", [`Invalid new-evidence.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 1. Validate dimensions.json
  const rawDims = await readOptionalFile(exec, `${WORKSPACE_OUT}/dimensions.json`);
  if (!rawDims) return rejectValuation(exec, "dimensions", [`Missing ${WORKSPACE_OUT}/dimensions.json`]);
  let dims: ValuationDimension[];
  try {
    dims = z.array(dimensionSchema).min(1).parse(JSON.parse(rawDims));
  } catch (err) {
    return rejectValuation(exec, "dimensions", [`Invalid dimensions.json: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const byKey = new Map<ValuationDimensionKey, ValuationDimension>();
  for (const d of dims) byKey.set(d.key, d);
  const missingDims = VALUATION_DIMENSIONS.filter((k) => !byKey.has(k));
  if (missingDims.length) {
    return rejectValuation(exec, "dimensions", [`Missing required valuation dimensions: ${missingDims.join(", ")}`]);
  }

  // 2. Optional going-concern.json
  const rawGc = await readOptionalFile(exec, `${WORKSPACE_OUT}/going-concern.json`);
  if (rawGc) {
    try {
      state.goingConcern = goingConcernSchema.parse(JSON.parse(rawGc));
    } catch (err) {
      return rejectValuation(exec, "going-concern", [`Invalid going-concern.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  // 3. Optional deterministic computations verification
  const hasCalcScript = (await readOptionalFile(exec, `${WORKSPACE_OUT}/calc.py`)) !== null;
  const hasCompJson = (await readOptionalFile(exec, `${WORKSPACE_OUT}/computations.json`)) !== null;
  if (hasCalcScript || hasCompJson) {
    const validRefs = new Set([
      ...state.input.facts.map((f) => f.id),
      ...state.evidence.keys(),
    ]);
    const reexec = await verifySandboxComputations(exec, { validSourceRefs: validRefs });
    if (!reexec.ok) {
      return rejectValuation(exec, "reexec", reexec.errors);
    }
  }

  // 4. Validate insufficient.json or model-request.json -> calculateValuation
  const rawInsufficient = await readOptionalFile(exec, `${WORKSPACE_OUT}/insufficient.json`);
  const rawRequest = await readOptionalFile(exec, `${WORKSPACE_OUT}/model-request.json`);
  if (!rawInsufficient && !rawRequest) {
    return rejectValuation(exec, "model", [`Supply either ${WORKSPACE_OUT}/model-request.json or ${WORKSPACE_OUT}/insufficient.json`]);
  }

  if (rawInsufficient) {
    try {
      const ins = z.object({ reason: z.string().min(10) }).parse(JSON.parse(rawInsufficient));
      state.insufficient = ins.reason;
      state.calc = null;
    } catch (err) {
      return rejectValuation(exec, "model", [`Invalid insufficient.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  } else if (rawRequest) {
    let request: CalcRequest;
    try {
      request = JSON.parse(rawRequest) as CalcRequest;
      const calcFn = options?.calculate ?? (await import("./runtime/calculator.ts")).calculateValuation;
      const result = calcFn(request);
      state.calc = { request, result };
      state.insufficient = null;
    } catch (err) {
      const isCalcErr = err instanceof Error && err.name === "ValuationCalcError";
      const msg = isCalcErr
        ? `Calculator rejected model-request.json: ${err.message}`
        : `Failed to evaluate model-request.json: ${err instanceof Error ? err.message : String(err)}`;
      return rejectValuation(exec, "calculator", [msg]);
    }
  }

  // 5. Stage-specific gates
  if (stage === "revise") {
    const rawRes = await readOptionalFile(exec, `${WORKSPACE_OUT}/redteam-resolution.json`);
    if (!rawRes) {
      return rejectValuation(exec, "revise", [`Missing required ${WORKSPACE_OUT}/redteam-resolution.json`]);
    }
    try {
      state.redTeamResolution = redTeamResolutionSchema.parse(JSON.parse(rawRes));
    } catch (err) {
      return rejectValuation(exec, "revise", [`Invalid redteam-resolution.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  if (state.frozenSources) {
    const rawForecast = await readOptionalFile(exec, `${WORKSPACE_OUT}/near-term-forecast.json`);
    if (rawForecast) {
      try {
        state.nearTermForecast = nearTermForecastSchema.parse(JSON.parse(rawForecast));
      } catch (err) {
        return rejectValuation(exec, "forecast", [`Invalid near-term-forecast.json: ${err instanceof Error ? err.message : String(err)}`]);
      }
    }
  }

  state.dimensions = byKey;
  state.researchDone = true;
  state.assumptionsDone = true;
  return { ok: true };
}

export function valuationBashRecipe(options: {
  env: Parameters<typeof createBashTool>[0]["env"];
  startState: ValuationState;
  stage: ValuationBashStage;
  budget: { turns: number; wallMs: number };
  operationId: string;
  sandboxId: string;
  priorRequest?: CalcRequest | null;
  getExecutor: (state: ValuationBashState) => SandboxExecutor;
}): Recipe<string, ValuationState, ValuationBashState> {
  const spec = buildValuationWorkspaceSpec(options.startState, options.stage, options.operationId, options.priorRequest);
  const bashTool = createBashTool<ValuationBashState>({
    env: options.env,
    getExecutor: options.getExecutor,
    workspaceSpec: () => spec,
  });

  return {
    id: `valuation-bash-${options.stage}`,
    budget: options.budget,
    resultChars: 24_000,
    callsPerTurn: 1,
    meter: true,
    system: () => FREEHAND_RUNTIME_PROMPT,
    open: () => ({
      ...options.startState,
      operationId: options.operationId,
      sandboxId: options.sandboxId,
    }),
    tools: () => [bashTool],
    policy: { allow: ["bash"] },
    onTurn: (s, turn) => {
      s.turn = turn;
    },
    settled: (s) =>
      options.stage === "compose"
        ? Boolean(s.composed)
        : options.stage === "revise"
          ? Boolean(s.redTeamResolution && (s.calc || s.insufficient) && s.dimensions.has("valuationSafety"))
          : Boolean(s.researchDone && s.assumptionsDone && (s.calc || s.insufficient)),
    settle: (s) => s,
    nudge: `Read /workspace/CONTRACT.md and /workspace/in/ files, write required outputs to /workspace/out/, then end your turn without calling bash to submit.`,
    onSubmit: async (s) => runValuationBashSubmitGate(s, options.getExecutor(s), options.stage),
    onClose: async (s) => {
      await options.getExecutor(s).destroy().catch(() => undefined);
    },
  };
}
