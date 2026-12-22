import { z } from "zod";
import type { WorkspaceFile } from "../../../ai/computer/contract.ts";
import { AI_EFFORTS } from "../../../ai/models.ts";
import { runPiSession } from "../../../ai/pi/runs.ts";
import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";
import { listFilingMaterials } from "../../../foundation/filing-material/store.ts";
import type { WorkflowStepLike } from "../../../lib/workflow-core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  publicResearchCheckpoint,
  savePublicResearchCheckpoint,
  type PublicResearchStage,
} from "./checkpoint.ts";
import type {
  Observation,
  PublicReportVersion,
  PublicResearchDraft,
  ResearchClaim,
  ResearchReview,
  SourceSnapshot,
} from "./contract.ts";
import type { PublicResearchPiState } from "./pi-pipeline.ts";
import { publicClaimUsable } from "./runtime.ts";
import { publicResearchDraftSchema, researchDependencySchema } from "./schema.ts";
import {
  affectedPublicResearchCompanies,
  publishPublicResearch,
  readPublicResearch,
  reviewPublicResearch,
  savePublicResearchDraft,
} from "./store.ts";

export type MarketResearchStrategy = {
  type: "macro" | "industry";
  autoPublishOnApproval: boolean;
  domainDirective: string;
  reviewerNote: string;
  webBudget?: (run: PublicResearchRunSpec) => { searches: number; webReads: number };
  workspaceFiles?: (ctx: { env: AnalysisEnv; run: PublicResearchRunSpec }) => Promise<WorkspaceFile[]>;
  validateStageSpec?: (ctx: {
    env: AnalysisEnv;
    run: PublicResearchRunSpec;
    stageSpec: unknown;
    sources: SourceSnapshot[];
    claimIds?: ReadonlySet<string>;
  }) => Promise<{ ok: boolean; errors?: string[]; summary?: Record<string, unknown> }>;
  freezeExtra?: (env: AnalysisEnv, input: PublicResearchRunInput) => Promise<Record<string, unknown>>;
  onBeforeAutoPublish?: (env: AnalysisEnv, draft: PublicResearchDraft, version: string) => Promise<void>;
  beforePublishPolicy?: (
    env: AnalysisEnv,
    draft: PublicResearchDraft,
    version: string,
  ) => Promise<{ skipDownstreamInvalidation?: boolean; invalidateClaimIds?: string[] } | void>;
  onAfterAutoPublish?: (
    env: AnalysisEnv,
    published: PublicReportVersion,
    draft: PublicResearchDraft,
    context: { skipDownstreamInvalidation: boolean; affectedTickers: string[] },
  ) => Promise<void>;
  validateDraft?: (draft: PublicResearchDraft) => void;
};

export type MarketResearchStrategies = Record<"macro" | "industry", MarketResearchStrategy>;

const stamp = z.string().datetime({ offset: true }).transform((value) => new Date(value).toISOString());

export const publicResearchRunSchema = z.object({
  reportId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/),
  type: z.enum(["macro", "industry"]),
  scope: publicResearchDraftSchema.shape.scope,
  asOf: stamp,
  language: z.enum(["en", "zh-CN"]).default("zh-CN"),
  question: z.string().min(10).max(12000),
  model: z.string().min(1).max(80).default("deepseek-v4-pro"),
  effort: z.enum(AI_EFFORTS).default("high"),
  providerId: z.string().min(1).max(64).optional(),
  maxCalls: z.number().int().min(24).max(120).default(96),
  maxTokens: z.number().int().min(200000).max(4000000).default(2000000),
  sourceUrls: z
    .array(z.object({ url: z.string().url().startsWith("https://"), title: z.string().min(1), publishedAt: stamp.optional() }))
    .max(30)
    .default([]),
  allowedDomains: z.array(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).min(1).max(40),
  filings: z
    .array(z.object({ ticker: z.string().regex(/^[A-Z0-9.-]{1,12}$/), accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/) }))
    .max(12)
    .default([]),
  snapshotId: z.string().min(1).max(120).optional(),
  dependencies: z.array(researchDependencySchema).default([]),
});

export type PublicResearchRunInput = z.infer<typeof publicResearchRunSchema>;

export type PublicResearchRunSpec = PublicResearchRunInput & {
  runId: string;
  inputFingerprint: string;
  expectedCurrentVersion?: string | null;
  frozenFilings: MaterialRef[];
  frozenContext: Array<{
    reportId: string;
    version: string;
    claim: ResearchClaim;
    authorRunId?: string;
    observations?: Observation[];
    sources: SourceSnapshot[];
  }>;
  frozenExtra?: Record<string, unknown>;
  startedAt: string;
};

type ResearchNotes = { conclusions: string[]; gaps: string[]; sources: SourceSnapshot[] };
type MachineReview = { approved: boolean; claimChecks: ResearchReview["claimChecks"]; issues: string[] };
export type PublicResearchSessionSpec = {
  run: PublicResearchRunSpec;
  stage: PublicResearchStage;
  notes?: ResearchNotes[];
  draft?: PublicResearchDraft;
  review?: MachineReview;
  previousReview?: MachineReview | null;
};
const now = () => new Date().toISOString();
const dayStamp = (s: string) => (s.includes("T") ? s : `${s.slice(0, 10)}T00:00:00.000Z`);

/** Freeze inputs once before any research starts. */
export async function freezePublicResearchInput(
  env: AnalysisEnv,
  input: PublicResearchRunInput,
  runId: string,
  inputFingerprint: string,
  strategies?: MarketResearchStrategies,
): Promise<PublicResearchRunSpec> {
  const frozenFilings: MaterialRef[] = [];
  for (const filing of input.filings) {
    const stored = (await listFilingMaterials(env, filing.ticker)).find((s) => s.filing.accession === filing.accession);
    if (!stored || stored.status !== "ready") throw new Error(`Prepared filing unavailable: ${filing.ticker}/${filing.accession}`);
    if (Date.parse(dayStamp(stored.filing.filedAt)) > Date.parse(input.asOf)) throw new Error("Filing was not available at research asOf");
    frozenFilings.push(stored.ref);
  }

  const frozenContext: Array<{
    reportId: string;
    version: string;
    claim: ResearchClaim;
    authorRunId?: string;
    observations?: Observation[];
    sources: SourceSnapshot[];
  }> = [];
  for (const dep of input.dependencies) {
    const read = await readPublicResearch(env, dep.reportId, { version: dep.version, asOf: input.asOf });
    if (!read.report || !publicClaimUsable(read.report, dep.claimId)) {
      throw new Error(`Unavailable public claim ${dep.reportId}/${dep.claimId}`);
    }
    frozenContext.push({
      reportId: dep.reportId,
      version: dep.version,
      authorRunId: read.report.authorRunId,
      observations: read.report.observations.filter((obs) =>
        read.report!.claims.find((claim) => claim.id === dep.claimId)!.observationIds.includes(obs.id),
      ),
      claim: read.report.claims.find((c) => c.id === dep.claimId)!,
      sources: read.report.sources.filter((src) =>
        read.report!.claims.find((claim) => claim.id === dep.claimId)!.sourceIds.includes(src.id),
      ),
    });
  }

  const strategy = strategies?.[input.type];
  const frozenExtra = await strategy?.freezeExtra?.(env, input);
  const autoPublish = strategy ? strategy.autoPublishOnApproval : input.type === "macro";
  const current = autoPublish
    ? await env.DB!
        .prepare("SELECT current_version FROM public_research_reports WHERE report_id=?")
        .bind(input.reportId)
        .first<{ current_version: string | null }>()
    : null;
  const frozen: PublicResearchRunSpec = {
    ...input,
    runId,
    inputFingerprint,
    ...(autoPublish ? { expectedCurrentVersion: current?.current_version ?? null } : {}),
    ...(frozenExtra ? { frozenExtra } : {}),
    frozenFilings,
    frozenContext,
    startedAt: now(),
  };
  return frozen;
}

/**
 * Single-agent Pure Pi public research execution (replaces multi-branch + synthesis + review + repair loop).
 */
export async function executePublicResearchRun(
  spec: PublicResearchRunSpec,
  step: WorkflowStepLike,
  env: AnalysisEnv,
  strategies?: MarketResearchStrategies,
): Promise<unknown> {
  const run = spec;
  const db = env.DB!;
  const autoPublish = strategies ? strategies[run.type].autoPublishOnApproval : run.type === "macro";
  const publicationBase = autoPublish
    ? await step.do(run.type === "macro" ? "freeze-macro-publication-base" : "freeze-publication-base", async () =>
        run.expectedCurrentVersion !== undefined
          ? run.expectedCurrentVersion
          : ((await db.prepare("SELECT current_version FROM public_research_reports WHERE report_id=?").bind(run.reportId).first<{ current_version: string | null }>())
              ?.current_version ?? null),
      )
    : null;
  await step.do("mark-running", () =>
    db.prepare("UPDATE public_research_runs SET state='running',updated_at=? WHERE run_id=? AND state='queued'").bind(now(), run.runId).run(),
  );

  const input: PublicResearchSessionSpec = {
    run,
    stage: "single",
  };

  const opening = JSON.stringify({
    instruction:
      "Read /workspace/CONTRACT.md and /workspace/in/* first. Conduct primary research, write /workspace/out/{sources,draft,review}.json (and optional calc.js + notes.json), validate with codemode:spontra.verify() (and previewStage when applicable), then finish.",
    question: run.question,
    scope: run.scope,
    asOf: run.asOf,
    ...(run.frozenExtra ? { frozenExtra: run.frozenExtra } : {}),
    frozenFilings: run.frozenFilings,
    seedSources: run.sourceUrls.map((source, index) => ({ id: `h${index + 1}`, ...source })),
    publicContext: run.frozenContext,
  });

  const result = await runPiSession<PublicResearchPiState, PublicResearchPiState>(
    env,
    step,
    "public-research",
    input,
    opening,
    `${run.runId}:single`,
  );
  await step.do("archive-single", () => savePublicResearchCheckpoint(env, publicResearchCheckpoint(run, "single", result.output, input)));

  const finalDraft = result.output?.draft;
  if (!finalDraft) {
    return step.do("failed-no-draft", () => finishRun(env, run.runId, "failed", null, "No complete structured draft within allowance"));
  }
  const finalReview = result.output?.review ?? null;
  const finalNotes = result.output?.notes ? [result.output.notes] : [];

  return step.do("save-shadow", async () => {
    const saved = await savePublicResearchDraft(env, finalDraft);
    const completedAt = now();
    const humanReviewRequired = !autoPublish;
    await env.SEC_FILINGS.put(
      `public-research/runs/${run.runId}/machine-review.json`,
      JSON.stringify({
        review: finalReview,
        notes: finalNotes,
        runId: run.runId,
        version: saved.version,
        reviewer: `${run.runId}:self-review`,
        mode: "automatic",
        humanReviewRequired,
        completedAt,
      }),
    );

    let state = finalReview?.approved ? "awaiting_review" : "review_failed";
    let error = finalReview?.approved ? null : finalReview?.issues.join("; ") || "Self-review incomplete";

    if (autoPublish && finalReview?.approved) {
      try {
        if (finalReview.issues.length) throw new Error("Self-review still has unresolved issues");
        await reviewPublicResearch(env, run.reportId, saved.version, {
          mode: "automatic",
          reviewer: `${run.runId}:self-review`,
          reviewedAt: completedAt,
          authorRunId: finalDraft.authorRunId,
          claimChecks: finalReview.claimChecks,
          conclusion: "approved",
          notes: "Single-agent self-review + deterministic deliverable verification passed before publication.",
        });
        const publishPolicy = await strategies?.[run.type].beforePublishPolicy?.(env, finalDraft, saved.version);
        await strategies?.[run.type].onBeforeAutoPublish?.(env, finalDraft, saved.version);
        const published = await publishPublicResearch(
          env,
          run.reportId,
          saved.version,
          publicationBase,
          completedAt,
          publishPolicy ?? undefined,
        );
        const affectedTickers =
          publishPolicy?.skipDownstreamInvalidation || !env.DB || !publicationBase
            ? []
            : await affectedPublicResearchCompanies(env.DB, run.reportId, publicationBase, publishPolicy?.invalidateClaimIds ?? []);
        await strategies?.[run.type].onAfterAutoPublish?.(env, published, finalDraft, {
          skipDownstreamInvalidation: Boolean(publishPolicy?.skipDownstreamInvalidation),
          affectedTickers,
        });
        state = "published";
      } catch (failure) {
        state = "review_failed";
        error = failure instanceof Error ? failure.message : String(failure);
      }
    }
    await finishRun(env, run.runId, state, saved.version, error);
    return { runId: run.runId, reportId: run.reportId, version: saved.version, state, humanReviewRequired, ...(error ? { error } : {}) };
  });
}

async function finishRun(env: AnalysisEnv, id: string, state: string, version: string | null, error: string | null) {
  await env.DB!
    .prepare("UPDATE public_research_runs SET state=?,result_version=?,error=?,updated_at=? WHERE run_id=? AND state='running'")
    .bind(state, version, error, now(), id)
    .run();
  return { runId: id, state, version, error };
}
