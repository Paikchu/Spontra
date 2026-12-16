import { z } from "zod";
import type { WorkspaceFile } from "../../../ai/computer/contract.ts";
import { AI_EFFORTS } from "../../../ai/models.ts";
import { runPiSession } from "../../../ai/pi/runs.ts";
import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";
import { listFilingMaterials } from "../../../foundation/filing-material/store.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { WorkflowStepLike } from "../../../lib/workflow-core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { withRuns, type RunStub } from "../../../ai/durable-runs/binding.ts";
import {
  publicResearchCheckpoint,
  readStoppedPublicResearchCheckpoint,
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
import { publicSourceRevision } from "./evidence.ts";
import type { PublicResearchPiState } from "./pi-pipeline.ts";
import { publicClaimUsable } from "./runtime.ts";
import { publicResearchDraftSchema, researchDependencySchema, sourceSnapshotSchema } from "./schema.ts";
import {
  affectedPublicResearchCompanies,
  publishPublicResearch,
  readPublicResearch,
  readPublicResearchDraft,
  reviewPublicResearch,
  savePublicResearchDraft,
} from "./store.ts";

export type MarketResearchStrategy = {
  type: "macro" | "industry";
  autoPublishOnApproval: boolean;
  domainDirective: string;
  reviewerNote: string;
  enrichmentDirective?: string;
  branchDirectives?: [string, string];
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

export type PublicResearchState = PublicResearchPiState;
export type PublicResearchLoopState = PublicResearchPiState;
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
  enrichment: z
    .union([
      z
        .object({
          sourceRunId: z.string().regex(/^public-[a-f0-9]{40}$/),
          draftVersion: z.string().regex(/^[a-f0-9]{64}$/),
          operatorReviewIssues: z.array(z.string().trim().min(1).max(2000)).max(20).optional(),
        })
        .strict(),
      z
        .object({
          sourceRunId: z.string().regex(/^public-[a-f0-9]{40}$/),
          checkpointHash: z.string().regex(/^[a-f0-9]{64}$/),
          operatorReviewIssues: z.array(z.string().trim().min(1).max(2000)).max(20).optional(),
        })
        .strict(),
    ])
    .optional(),
});

export type PublicResearchRunInput = z.infer<typeof publicResearchRunSchema>;

export type PublicResearchRunSpec = PublicResearchRunInput & {
  runId: string;
  inputFingerprint: string;
  expectedCurrentVersion?: string | null;
  enrichmentBase?: {
    checkpointKey: string;
    checkpointHash: string;
    evidenceRunIds: string[];
    reviewCheckpointKey?: string;
    reviewCheckpointHash?: string;
  };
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
const evidenceStages = ["single", "research-demand", "research-financing", "synthesis", "repair"];
const evidenceNotesSchema = z.array(
  z.object({ conclusions: z.array(z.string()), gaps: z.array(z.string()), sources: z.array(sourceSnapshotSchema) }),
);

async function enrichmentEvidence(
  env: AnalysisEnv,
  run: PublicResearchRunSpec,
): Promise<{ draft: PublicResearchDraft; notes: ResearchNotes[]; previousReview: MachineReview | null }> {
  if (!run.enrichment || !run.enrichmentBase) throw new Error("Enrichment checkpoint required");
  const object = await env.SEC_FILINGS.get(run.enrichmentBase.checkpointKey);
  if (!object) throw new Error("Original research notes unavailable");
  const text = await object.text();
  if ((await sha256(text)) !== run.enrichmentBase.checkpointHash) {
    throw new Error("Original research notes changed after enrichment admission");
  }
  const checkpoint = JSON.parse(text);
  const notes = evidenceNotesSchema.parse(checkpoint.notes);
  const draft =
    "draftVersion" in run.enrichment
      ? await readPublicResearchDraft(env, run.reportId, run.enrichment.draftVersion)
      : publicResearchDraftSchema.parse(checkpoint.draft);
  if (!draft || draft.authorRunId !== run.enrichment.sourceRunId || draft.reportId !== run.reportId) {
    throw new Error("Original industry draft identity mismatch");
  }
  for (const source of notes.flatMap((note) => note.sources).concat(draft.sources)) {
    if ((await sha256(source.excerpt)) !== source.contentHash) throw new Error("Reused source excerpt hash mismatch");
    const originals: string[] = [];
    const readOriginal = async (key: string) => {
      const match = /^public-research\/evidence\/([a-f0-9]{64})\.txt$/.exec(key);
      if (!match) throw new Error("Original evidence reference outside content-addressed archive");
      const obj = await env.SEC_FILINGS.get(key);
      if (!obj) return;
      const body = await obj.text();
      if ((await sha256(body)) !== match[1] && (await publicSourceRevision(body)) !== match[1]) {
        throw new Error("Original evidence body hash mismatch");
      }
      originals.push(body);
    };
    if (/^[a-f0-9]{64}$/.test(source.revision)) await readOriginal(`public-research/evidence/${source.revision}.txt`);
    for (const role of evidenceStages) {
      let cursor: string | undefined;
      do {
        const page = await env.SEC_FILINGS.list({
          prefix: `public-research/runs/${run.enrichment.sourceRunId}/evidence/${role}/${source.id}/`,
          ...(cursor ? { cursor } : {}),
        });
        for (const item of page.objects) {
          const pointer = await env.SEC_FILINGS.get(item.key);
          if (pointer) await readOriginal(JSON.parse(await pointer.text()).key);
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    if (!source.excerpt.split(/\n\n+/).filter(Boolean).every((part) => originals.some((original) => original.includes(part)))) {
      throw new Error(`Registered original evidence unavailable for ${source.id}`);
    }
  }
  if (!notes.some((note) => note.sources.length)) throw new Error("Original industry notes contain no registered evidence");
  let originalReview = checkpoint.review;
  if (run.enrichmentBase.reviewCheckpointKey) {
    const reviewObject = await env.SEC_FILINGS.get(run.enrichmentBase.reviewCheckpointKey);
    const body = await reviewObject?.text();
    if (!body || (await sha256(body)) !== run.enrichmentBase.reviewCheckpointHash) {
      throw new Error("Original independent review changed after admission");
    }
    originalReview = JSON.parse(body).review;
  }
  const previousReview =
    originalReview == null
      ? null
      : z
          .object({
            approved: z.boolean(),
            claimChecks: z.array(z.object({ claimId: z.string(), supported: z.boolean(), notes: z.string() })),
            issues: z.array(z.string()),
          })
          .parse(originalReview);
  return { draft, notes, previousReview };
}

/** Freeze inputs once before any research starts. */
export async function freezePublicResearchInput(
  env: AnalysisEnv,
  input: PublicResearchRunInput,
  runId: string,
  inputFingerprint: string,
  strategies?: MarketResearchStrategies,
): Promise<PublicResearchRunSpec> {
  let inherited: PublicResearchRunSpec | null = null;
  let enrichmentBase: PublicResearchRunSpec["enrichmentBase"];
  if (input.enrichment) {
    if (input.type !== "industry" || !input.dependencies.length) {
      throw new Error("Enrichment requires industry scope and published macro dependencies");
    }
    if (input.maxCalls > 48 || input.maxTokens > 1000000) {
      throw new Error("Enrichment is bounded to 48 calls and 1000000 reported tokens");
    }
    const row = await env.DB!
      .prepare("SELECT state,result_version,params_json,input_fingerprint FROM public_research_runs WHERE run_id=? AND report_id=?")
      .bind(input.enrichment.sourceRunId, input.reportId)
      .first<{ state: string; result_version: string | null; params_json: string; input_fingerprint: string }>();
    if (
      !row ||
      ("draftVersion" in input.enrichment
        ? !["awaiting_review", "review_failed"].includes(row.state) || row.result_version !== input.enrichment.draftVersion
        : row.state !== "stopped")
    ) {
      throw new Error("Enrichment requires the exact completed draft version or a stopped industry checkpoint");
    }
    inherited = JSON.parse(row.params_json) as PublicResearchRunSpec;
    if (inherited.runId !== input.enrichment.sourceRunId || inherited.inputFingerprint !== row.input_fingerprint) {
      throw new Error("Original research admission identity mismatch");
    }
    if (inherited.type !== "industry" || inherited.enrichment) {
      throw new Error("Enrichment cannot restart research or recursively retry an enrichment run");
    }
    for (const key of ["reportId", "type", "language", "question", "scope", "filings"] as const) {
      if (JSON.stringify(input[key]) !== JSON.stringify(inherited[key])) throw new Error(`Enrichment must preserve original ${key}`);
    }
    if (Date.parse(input.asOf) < Date.parse(inherited.asOf)) throw new Error("Enrichment cannot backdate the research cutoff");
    if ("draftVersion" in input.enrichment) {
      const checkpointKey = `public-research/runs/${input.enrichment.sourceRunId}/machine-review.json`;
      const object = await env.SEC_FILINGS.get(checkpointKey);
      if (!object) throw new Error("Completed original notes checkpoint unavailable");
      const checkpoint = await object.text();
      const receipt = JSON.parse(checkpoint);
      if (receipt.runId !== input.enrichment.sourceRunId || (receipt.version && receipt.version !== input.enrichment.draftVersion)) {
        throw new Error("Original notes belong to another research result");
      }
      enrichmentBase = { checkpointKey, checkpointHash: await sha256(checkpoint), evidenceRunIds: [input.enrichment.sourceRunId] };
    } else {
      const runner = (withRuns(env) as AnalysisEnv & { PUBLIC_RESEARCH_WORKFLOW?: Pick<RunStub, "readPublicResearchSession"> })
        .PUBLIC_RESEARCH_WORKFLOW;
      if (!runner) throw new Error("Stopped research storage unavailable");
      const identity = { runId: inherited.runId, reportId: inherited.reportId, inputFingerprint: inherited.inputFingerprint };
      const base = await readStoppedPublicResearchCheckpoint(env, identity, "synthesis", runner);
      if (!base || base.contentHash !== input.enrichment.checkpointHash) {
        throw new Error("Stopped synthesis checkpoint hash mismatch or unavailable");
      }
      if (!base.checkpoint.stageSubmitted || !base.checkpoint.draft) {
        throw new Error("Stopped synthesis has no complete submitted draft");
      }
      if (base.checkpoint.asOf !== inherited.asOf || base.checkpoint.runStartedAt !== inherited.startedAt) {
        throw new Error("Stopped synthesis time identity mismatch");
      }
      const archived = await savePublicResearchCheckpoint(env, base.checkpoint);
      enrichmentBase = { checkpointKey: archived.key, checkpointHash: archived.contentHash, evidenceRunIds: [input.enrichment.sourceRunId] };
      for (const stage of ["review-repair", "review"] as const) {
        const previous = await readStoppedPublicResearchCheckpoint(env, identity, stage, runner);
        if (previous?.checkpoint.review) {
          const saved = await savePublicResearchCheckpoint(env, previous.checkpoint);
          enrichmentBase.reviewCheckpointKey = saved.key;
          enrichmentBase.reviewCheckpointHash = saved.contentHash;
          break;
        }
      }
    }
  }

  const frozenFilings: MaterialRef[] = inherited ? [...inherited.frozenFilings] : [];
  for (const filing of inherited ? [] : input.filings) {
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
    if (input.enrichment) {
      if (read.report.type !== "macro") throw new Error("Enrichment accepts only exact published macro claims");
      if (Date.parse(read.report.publishedAt) > Date.parse(input.asOf)) {
        throw new Error("New research cutoff must include the macro publication time");
      }
      const current = await readPublicResearch(env, dep.reportId, { version: dep.version });
      if (!current.report || !publicClaimUsable(current.report, dep.claimId)) {
        throw new Error("Macro claim is no longer valid at enrichment admission");
      }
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
    ...(enrichmentBase ? { enrichmentBase } : {}),
    ...(autoPublish ? { expectedCurrentVersion: current?.current_version ?? null } : {}),
    ...(frozenExtra ? { frozenExtra } : {}),
    frozenFilings,
    frozenContext,
    startedAt: now(),
  };
  if (input.enrichment) await enrichmentEvidence(env, frozen);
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

  let notes: ResearchNotes[] = [];
  let baseDraft: PublicResearchDraft | undefined;
  let previousReview: MachineReview | null | undefined;
  if (run.enrichment) {
    const base = await step.do("load-enrichment-base", () => enrichmentEvidence(env, run));
    notes = base.notes;
    baseDraft = base.draft;
    previousReview = base.previousReview;
  }

  const input: PublicResearchSessionSpec = {
    run,
    stage: "single",
    ...(notes.length ? { notes } : {}),
    ...(baseDraft ? { draft: baseDraft } : {}),
    ...(previousReview !== undefined ? { previousReview } : {}),
  };

  const directive = strategies?.[run.type].enrichmentDirective ?? "";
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
    ...(run.enrichment
      ? {
          dependencyUpdate: directive,
          originalRunId: run.enrichment.sourceRunId,
          previousReview,
          operatorReview: { issues: run.enrichment.operatorReviewIssues ?? [] },
        }
      : {}),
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
  const finalNotes = result.output?.notes ? [result.output.notes] : notes;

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
        ...(run.enrichment ? { enrichment: run.enrichment, previousReview } : {}),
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
