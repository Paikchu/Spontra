import { z } from "zod";
import { createBashTool, FREEHAND_RUNTIME_PROMPT } from "../../../ai/sandbox/bash-tool.ts";
import type { SandboxBashToolState, SandboxExecutor, SandboxWorkspaceFile, SandboxWorkspaceSpec } from "../../../ai/sandbox/contract.ts";
import { verifySandboxComputations } from "../../../ai/sandbox/reexec.ts";
import { WORKSPACE_OUT, WORKSPACE_REVIEW } from "../../../ai/sandbox/workspace.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { Recipe, RecipeSubmitResult } from "../../../lib/recipe.ts";
import type { PublicResearchDraft, ResearchReview, SourceSnapshot } from "./contract.ts";
import type { MarketResearchStrategy, PublicResearchLoopState, PublicResearchSessionSpec } from "./engine.ts";
import { publicSourceRevision } from "./evidence.ts";
import { validatePublicResearchDraft } from "./runtime.ts";
import { publicResearchDraftSchema } from "./schema.ts";

export type PublicResearchBashState = PublicResearchLoopState & SandboxBashToolState;

const REVIEW_ISSUES_PATH = `${WORKSPACE_REVIEW}/issues.json`;
const BASH_TOOL_VERSION = "public-research.bash.v1";

const rawSourceInputSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/).optional(),
  url: z.string().url().startsWith("https://"),
  title: z.string().trim().min(1),
  excerpt: z.string().trim().min(20).max(20_000),
  locator: z.string().trim().min(1),
  publishedAt: z.string().datetime({ offset: true }),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const notesOutputSchema = z.object({
  conclusions: z.array(z.string().trim().min(1)).min(1),
  gaps: z.array(z.string()),
});

const reviewOutputSchema = z.object({
  approved: z.boolean(),
  claimChecks: z.array(
    z.object({
      claimId: z.string().trim().min(1),
      supported: z.boolean(),
      notes: z.string().trim().min(1),
    }),
  ),
  issues: z.array(z.string()),
});

const draftBodySchema = publicResearchDraftSchema.omit({
  schemaVersion: true,
  reportId: true,
  type: true,
  language: true,
  scope: true,
  asOf: true,
  generatedAt: true,
  inputFingerprint: true,
  modelVersion: true,
  promptVersion: true,
  toolVersion: true,
  authorRunId: true,
  sources: true,
});

function withinDomain(uri: string, domains: readonly string[]): boolean {
  try {
    const host = new URL(uri).hostname.toLowerCase();
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export function buildPublicResearchContractMarkdown(
  spec: PublicResearchSessionSpec,
  strategy: Pick<MarketResearchStrategy, "domainDirective" | "reviewerNote">,
): string {
  const { run, stage } = spec;
  const isResearch = stage.startsWith("research-");
  const isReview = stage.startsWith("review");
  return `# Public Market Research Deliverable Contract

Report ID: \`${run.reportId}\` · Type: \`${run.type}\` · Stage: \`${stage}\` · Language: \`${run.language}\` · \`asOf=${run.asOf}\`
Allowed Primary Domains: \`${run.allowedDomains.join(", ")}\`

## Directive
${strategy.domainDirective}
${isReview ? `\nReviewer Note: ${strategy.reviewerNote}\n` : ""}
## 1. Read-Only Inputs (\`/workspace/in/\`)
- \`/workspace/in/run.json\`: question, scope, dependencies, \`allowedDomains\`, \`asOf\`.
- \`/workspace/in/sources.json\`: already registered \`SourceSnapshot\` records.
- \`/workspace/in/frozen-context.json\`: frozen upstream public research reports/claims.
${spec.notes ? "- `/workspace/in/notes.json`: specialist branch findings.\n" : ""}${spec.draft ? "- `/workspace/in/draft.json`: candidate report draft to review or repair.\n" : ""}${spec.previousReview ? "- `/workspace/in/previous-review.json`: prior review issues.\n" : ""}
${
  isResearch
    ? `### Controlled Web Proxy
- Search: \`curl -sS "http://spontra.internal/web/search?q=..."\`
- Read hit: \`curl -sS "http://spontra.internal/web/read?hit=h1"\`
- Proxy strictly enforces \`allowedDomains\`, \`asOf\` cutoff, and session quota.\n`
    : ""
}
## 2. Required Outputs (\`/workspace/out/\`)
${
  isResearch
    ? `- \`/workspace/out/sources.json\`: JSON array of new verbatim sources \`{ id?, url, title, excerpt (>=20 chars), locator, publishedAt (ISO), periodStart (YYYY-MM-DD), periodEnd (YYYY-MM-DD) }\`. Every URL must belong to \`allowedDomains\` and \`publishedAt <= ${run.asOf}\`.
- \`/workspace/out/notes.json\`: \`{ "conclusions": [...], "gaps": [...] }\`.`
    : isReview
      ? `- \`/workspace/out/review.json\`: \`{ "approved": true|false, "claimChecks": [{ "claimId", "supported", "notes" }], "issues": [...] }\` checking EVERY claim in \`in/draft.json\` once.`
      : `- \`/workspace/out/draft.json\`: complete structured draft matching \`publicResearchDraftSchema\` (\`title\`, \`validUntil\`, \`coverage\`, \`missingInputs\`, \`changes\`, \`summary\`, \`observations\`, \`claims\`, \`dependencies\`, \`scenarios\`, \`sections\`, optional \`stageSpec\`). Every \`claim.sourceIds\` must cite \`in/sources.json\` or \`out/sources.json\`.
- Optional \`/workspace/out/sources.json\` for any additional verified source excerpts referenced by \`draft.json\`.
- Optional \`/workspace/out/calc.py\` + \`/workspace/out/computations.json\` for any derived quantitative claim metrics.`
}

## 3. Submission
End your turn without calling \`bash\` to submit. Gate failures are written to \`${REVIEW_ISSUES_PATH}\`.
`;
}

export function buildPublicResearchWorkspaceSpec(
  spec: PublicResearchSessionSpec,
  strategy: Pick<MarketResearchStrategy, "domainDirective" | "reviewerNote">,
  sources: readonly SourceSnapshot[],
): SandboxWorkspaceSpec {
  const { run, stage } = spec;
  const files: SandboxWorkspaceFile[] = [
    {
      path: "/workspace/in/run.json",
      content: JSON.stringify(
        {
          reportId: run.reportId,
          runId: run.runId,
          type: run.type,
          language: run.language,
          scope: run.scope,
          asOf: run.asOf,
          question: run.question,
          allowedDomains: run.allowedDomains,
          dependencies: run.dependencies,
          sourceUrls: run.sourceUrls,
          frozenFilings: run.frozenFilings,
          frozenExtra: run.frozenExtra ?? null,
          enrichment: run.enrichment ?? null,
        },
        null,
        2,
      ),
      readOnly: true,
    },
    { path: "/workspace/in/sources.json", content: JSON.stringify(sources, null, 2), readOnly: true },
    { path: "/workspace/in/frozen-context.json", content: JSON.stringify(run.frozenContext, null, 2), readOnly: true },
  ];
  if (spec.notes) {
    files.push({ path: "/workspace/in/notes.json", content: JSON.stringify(spec.notes, null, 2), readOnly: true });
  }
  if (spec.draft) {
    files.push({ path: "/workspace/in/draft.json", content: JSON.stringify(spec.draft, null, 2), readOnly: true });
  }
  if (spec.previousReview) {
    files.push({ path: "/workspace/in/previous-review.json", content: JSON.stringify(spec.previousReview, null, 2), readOnly: true });
  }

  return {
    operationId: `${run.runId}:${stage}`,
    kind: `public-research.${run.type}.${stage}.bash.v1`,
    contractMarkdown: buildPublicResearchContractMarkdown(spec, strategy),
    files,
  };
}

async function rejectResearch(exec: SandboxExecutor, stage: string, errors: string[]): Promise<RecipeSubmitResult> {
  const payload = { stage, ok: false, errors: errors.slice(0, 25), at: new Date().toISOString() };
  await exec.mkdir(WORKSPACE_REVIEW, { recursive: true }).catch(() => undefined);
  await exec.writeFile(REVIEW_ISSUES_PATH, JSON.stringify(payload, null, 2)).catch(() => undefined);
  return {
    ok: false,
    feedback: `Public research submit gate failed at [${stage}] (saved to ${REVIEW_ISSUES_PATH}):\n${errors.slice(0, 10).map((e) => `- ${e}`).join("\n")}`,
  };
}

async function readOptional(exec: SandboxExecutor, path: string): Promise<string | null> {
  try {
    return await exec.readFile(path);
  } catch {
    return null;
  }
}

export async function runPublicResearchBashSubmitGate(
  state: PublicResearchBashState,
  exec: SandboxExecutor,
  options: {
    spec: PublicResearchSessionSpec;
    strategy: Pick<MarketResearchStrategy, "validateDraft">;
    nowIso?: string;
  },
): Promise<RecipeSubmitResult> {
  const { spec, strategy } = options;
  const { run, stage } = spec;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const isResearch = stage.startsWith("research-");
  const isReview = stage.startsWith("review");

  // 1. Process optional /workspace/out/sources.json (domain + asOf cutoff enforced)
  const rawSources = await readOptional(exec, `${WORKSPACE_OUT}/sources.json`);
  if (rawSources !== null) {
    let entries: z.infer<typeof rawSourceInputSchema>[];
    try {
      entries = z.array(rawSourceInputSchema).parse(JSON.parse(rawSources));
    } catch (err) {
      return rejectResearch(exec, "sources", [`Invalid out/sources.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
    const sourceErrors: string[] = [];
    for (const entry of entries) {
      if (!withinDomain(entry.url, run.allowedDomains)) {
        sourceErrors.push(`Source domain not in allowedDomains: ${entry.url}`);
        continue;
      }
      const pubMs = Date.parse(entry.publishedAt);
      const asOfMs = Date.parse(run.asOf);
      if (!Number.isFinite(pubMs) || pubMs > asOfMs) {
        sourceErrors.push(`Source ${entry.url} publishedAt (${entry.publishedAt}) exceeds asOf (${run.asOf})`);
        continue;
      }
      if (entry.periodEnd > run.asOf.slice(0, 10)) {
        sourceErrors.push(`Source ${entry.url} periodEnd (${entry.periodEnd}) exceeds asOf (${run.asOf.slice(0, 10)})`);
        continue;
      }
      const normalizedPub = new Date(pubMs).toISOString();
      const contentHash = await sha256(entry.excerpt);
      const revision = await publicSourceRevision(entry.excerpt);
      const id = entry.id ?? `s${(await sha256(`${entry.url}:${revision}`)).slice(0, 24)}`;
      const existing = state.sources.find((s) => s.id === id);
      if (!existing) {
        state.sources.push({
          id,
          canonicalId: entry.url,
          uri: entry.url,
          title: entry.title,
          locator: entry.locator,
          excerpt: entry.excerpt,
          contentHash,
          revision,
          publishedAt: normalizedPub,
          availableAt: normalizedPub,
          collectedAt: nowIso,
          observationPeriod: { start: entry.periodStart, end: entry.periodEnd },
          usage: "public",
          authorization: "Public primary disclosure; quoted for attributed research. No redistribution of licensed datasets.",
        });
      }
    }
    if (sourceErrors.length) return rejectResearch(exec, "sources", sourceErrors);
  }

  // 2. Optional deterministic computations verification
  const hasCalc = (await readOptional(exec, `${WORKSPACE_OUT}/calc.py`)) !== null;
  const hasComp = (await readOptional(exec, `${WORKSPACE_OUT}/computations.json`)) !== null;
  if (hasCalc || hasComp) {
    const validRefs = new Set<string>([
      ...state.sources.map((s) => s.id),
      ...run.frozenContext.flatMap((ctx) => ctx.sources.map((s) => s.id)),
      ...run.frozenFilings.map((f) => f.accession),
    ]);
    const reexec = await verifySandboxComputations(exec, { validSourceRefs: validRefs });
    if (!reexec.ok) return rejectResearch(exec, "reexec", reexec.errors);
  }

  // 3. Stage-specific verification
  if (isResearch) {
    if (!state.sources.length) {
      return rejectResearch(exec, stage, ["No registered source evidence in state or out/sources.json"]);
    }
    const rawNotes = await readOptional(exec, `${WORKSPACE_OUT}/notes.json`);
    if (!rawNotes) return rejectResearch(exec, stage, [`Missing ${WORKSPACE_OUT}/notes.json`]);
    try {
      const notes = notesOutputSchema.parse(JSON.parse(rawNotes));
      state.notes = { ...notes, sources: state.sources };
      state.submitted = true;
      return { ok: true };
    } catch (err) {
      return rejectResearch(exec, stage, [`Invalid out/notes.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  if (isReview) {
    const rawReview = await readOptional(exec, `${WORKSPACE_OUT}/review.json`);
    if (!rawReview) return rejectResearch(exec, stage, [`Missing ${WORKSPACE_OUT}/review.json`]);
    let review: { approved: boolean; claimChecks: ResearchReview["claimChecks"]; issues: string[] };
    try {
      review = reviewOutputSchema.parse(JSON.parse(rawReview));
    } catch (err) {
      return rejectResearch(exec, stage, [`Invalid out/review.json: ${err instanceof Error ? err.message : String(err)}`]);
    }
    const ids = (spec.draft?.claims ?? []).map((c) => c.id);
    if (review.claimChecks.length !== ids.length || ids.some((id) => review.claimChecks.filter((c) => c.claimId === id).length !== 1)) {
      return rejectResearch(exec, stage, ["Review must check each claim in in/draft.json exactly once."]);
    }
    if (review.approved && (review.issues.length || review.claimChecks.some((c) => !c.supported))) {
      return rejectResearch(exec, stage, ["Approval contradicts unresolved issues or unsupported claims."]);
    }
    state.review = review;
    state.submitted = true;
    return { ok: true };
  }

  // Synthesis / repair
  const rawDraft = await readOptional(exec, `${WORKSPACE_OUT}/draft.json`);
  if (!rawDraft) return rejectResearch(exec, stage, [`Missing ${WORKSPACE_OUT}/draft.json`]);
  try {
    const parsedBody = draftBodySchema.parse(JSON.parse(rawDraft));
    const draft: PublicResearchDraft = {
      ...parsedBody,
      schemaVersion: "public-research.v1",
      reportId: run.reportId,
      type: run.type,
      language: run.language,
      scope: run.scope,
      asOf: run.asOf,
      generatedAt: nowIso,
      inputFingerprint: run.inputFingerprint,
      modelVersion: run.model,
      promptVersion: BASH_TOOL_VERSION,
      toolVersion: BASH_TOOL_VERSION,
      authorRunId: run.runId,
      sources: state.sources,
    };
    if (run.enrichment && spec.draft) {
      if (
        spec.draft.claims.some((c) => !draft.claims.some((n) => n.id === c.id)) ||
        spec.draft.observations.some((o) => !draft.observations.some((n) => n.id === o.id))
      ) {
        return rejectResearch(exec, stage, ["Enrichment must retain original claim and observation IDs."]);
      }
    }
    for (const dep of draft.dependencies) {
      if (!run.dependencies.some((f) => f.reportId === dep.reportId && f.version === dep.version && f.claimId === dep.claimId)) {
        return rejectResearch(exec, stage, [`Dependency ${dep.reportId}:${dep.claimId} must reference a frozen upstream claim.`]);
      }
    }
    for (const c of draft.claims) {
      if (c.sourceIds.some((id) => !state.sources.some((s) => s.id === id))) {
        return rejectResearch(exec, stage, [`Unknown sourceId in claim ${c.id}`]);
      }
      if (c.kind !== "fact" && (!c.premiseClaimIds.length || !c.assumptions.length)) {
        return rejectResearch(exec, stage, [`Inference/scenario ${c.id} requires premiseClaimIds and assumptions.`]);
      }
    }
    strategy.validateDraft?.(draft);
    validatePublicResearchDraft(draft, nowIso);
    state.draft = draft;
    state.submitted = true;
    return { ok: true };
  } catch (err) {
    return rejectResearch(exec, stage, [`Invalid out/draft.json: ${err instanceof Error ? err.message : String(err)}`]);
  }
}

export function publicResearchBashRecipe(options: {
  env: Parameters<typeof createBashTool>[0]["env"];
  spec: PublicResearchSessionSpec;
  strategy: MarketResearchStrategy;
  sources: SourceSnapshot[];
  getExecutor: (state: PublicResearchBashState) => SandboxExecutor;
}): Recipe<PublicResearchSessionSpec, PublicResearchLoopState, PublicResearchBashState> {
  const { env, spec, strategy, sources, getExecutor } = options;
  const { run, stage } = spec;
  const research = stage.startsWith("research-");
  const reviewing = stage.startsWith("review");
  const wsSpec = buildPublicResearchWorkspaceSpec(spec, strategy, sources);

  const bashTool = createBashTool<PublicResearchBashState>({
    env,
    getExecutor,
    workspaceSpec: () => wsSpec,
  });

  return {
    id: `${BASH_TOOL_VERSION}.${stage}`,
    budget: {
      turns: research ? 18 : reviewing ? 8 : stage === "repair" ? 8 : 24,
      wallMs: 45 * 60_000,
      tokens: Math.floor(run.maxTokens / (run.enrichment ? 4 : 6)),
    },
    resultChars: 24_000,
    callsPerTurn: 1,
    meter: true,
    system: () => FREEHAND_RUNTIME_PROMPT,
    open: () => ({
      operationId: `${run.runId}:${stage}`,
      sandboxId: `public-research:${run.runId}:${stage}`,
      hits: run.sourceUrls.map((s) => ({
        url: s.url,
        title: s.title,
        snippet: "Operator-selected primary source.",
        score: 1,
        publishedAt: s.publishedAt ?? null,
      })),
      used: { searches: 0, webReads: 0 },
      raw: {},
      sources: [...sources],
      notes: null,
      draft: null,
      review: null,
      submitted: false,
    }),
    tools: () => [bashTool],
    policy: { allow: ["bash"] },
    onTurn: (s, turn) => {
      s.turn = turn;
    },
    settled: (s) => s.submitted,
    settle: (s) => s,
    nudge: "Read /workspace/CONTRACT.md, write required JSON deliverables in /workspace/out/, then end your turn without calling bash to submit.",
    onSubmit: async (s) => runPublicResearchBashSubmitGate(s, getExecutor(s), { spec, strategy }),
    onClose: async (s) => {
      await getExecutor(s).destroy().catch(() => undefined);
    },
  };
}
