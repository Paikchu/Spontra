import { defineTask, type YieldDecision } from "@earendil-works/pi-durable";
import { readMeterStatus } from "../../../ai/pi/request-budget.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ResearchRunLaunchSpec, ResearchSkillConfig } from "../contract.ts";
import type { EvidenceEntry, SourceDocument } from "../skills/business/evidence.ts";
import {
  buildBusinessReviewBatch,
  challengeFeedback,
  computeDocHashes,
  finalizeBusinessReviewResult,
  MAX_REVIEW_ROUNDS,
  nextReviewRound,
  prepareBusinessReviewPlan,
  reviewBatches,
  reviewHash,
  reviewInput,
  verifyBusinessReviewBatch,
  withInferenceChecks,
  type BusinessReviewDecision,
  type BusinessReviewObjection,
  type StoredReview,
} from "../skills/business/review.ts";
import type { Draft } from "../skills/valuation/model.ts";
import { draftHash as valuationDigest } from "../skills/valuation/model.ts";
import {
  nextValuationRound,
  reviewLimit,
  reviewValuation,
  revisionFigures,
  type ValuationReview,
} from "../skills/valuation/review.ts";
import { appendResearchStep, syncResearchRunProjection } from "../store/runs.ts";
import { applyReviewAccountingOnce, parseJson, type StateRow } from "./state-store.ts";

export type ReviewTaskInput = { runId: string };

type BusinessReviewCheckpoint =
  | { phase: "init" }
  | {
      phase: "batch";
      round: number;
      draftHash: string;
      nextBatch: number;
      totalBatches: number;
      expectedChecks: number;
      decisions: BusinessReviewDecision[];
      challenges: BusinessReviewObjection[];
      requests: number;
      tokens: number;
    }
  | {
      phase: "finalize";
      round: number;
      draftHash: string;
      expectedChecks: number;
      failure?: "budget" | "unavailable";
      decisions: BusinessReviewDecision[];
      challenges: BusinessReviewObjection[];
      requests: number;
      tokens: number;
    };

type ValuationReviewCheckpoint = { phase: "review" };

type StorageLike = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  transaction<T>(fn: (tx: { get<V>(key: string): Promise<V | undefined>; put<V>(key: string, value: V): Promise<void> }) => Promise<T>): Promise<T>;
  transactionSync?: <T>(fn: () => T) => T;
};

export type ReviewTasksHost = {
  env: () => AnalysisEnv;
  readState: () => StateRow | undefined;
  db: () => SqlStorage;
  storage: () => StorageLike;
  readReportDraft: () => Promise<string>;
  researchMaterials: (row: StateRow) => Promise<{ docs: SourceDocument[]; entries: EvidenceEntry[] }>;
  valuationDraft: (row: StateRow) => Promise<{ draft: Draft; docs: SourceDocument[] }>;
  onStateChanged?: (row: StateRow | undefined) => void;
  verifyBatch?: typeof verifyBusinessReviewBatch;
  runValuationReview?: typeof reviewValuation;
};

const BUSINESS_REVIEW_KEY = "business-review";
const VALUATION_REVIEW_KEY = "valuation-review";

export function createResearchReviewTasks(host: ReviewTasksHost) {
  const verifyBatch = host.verifyBatch ?? verifyBusinessReviewBatch;
  const runValuationReview = host.runValuationReview ?? reviewValuation;

  const BusinessReviewTask = defineTask<ReviewTaskInput, BusinessReviewCheckpoint, YieldDecision>({
    name: "spontra.review.business",
    version: 1,
    initial: () => ({ phase: "init" }),
    phases: {
      init: async (_task, runtime, context) => {
        const row = host.readState();
        if (!row || row.stopped === 1 || row.status !== "running") {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }
        const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
        const body = await host.readReportDraft();
        const materials = await host.researchMaterials(row);
        const storage = host.storage();
        const steering = await storage.get<string[]>("steering-instructions").catch(() => undefined);
        const steeringDigest = steering?.length ? await sha256(JSON.stringify(steering)) : "";
        const docHashes = await computeDocHashes(materials.docs);
        const hash = await reviewHash(body, materials.docs, materials.entries, steeringDigest, docHashes);
        const snapshot = await storage.transaction(async (tx) => {
          const prior = await tx.get<StoredReview>(BUSINESS_REVIEW_KEY);
          const next = nextReviewRound(prior, hash);
          if (next) await tx.put(BUSINESS_REVIEW_KEY, { status: "started", draftHash: hash, round: next });
          return { round: next, prior };
        });
        if (!snapshot.round) {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }

        const remainingMs = row.execution_started_at
          ? skill.maxWallMs - (Date.now() - row.execution_started_at)
          : 0;
        const plan = await prepareBusinessReviewPlan({
          remainingMs,
          body,
          docs: materials.docs,
          entries: materials.entries,
          prior: snapshot.prior,
          docHashes,
        });
        if (!plan.ok) {
          await runtime.commit(
            () => ({
              status: "running",
              checkpoint: {
                phase: "finalize",
                round: snapshot.round!,
                draftHash: hash,
                expectedChecks: plan.expectedChecks,
                failure: plan.failure,
                decisions: [],
                challenges: [],
                requests: 0,
                tokens: 0,
              },
            }),
            context,
          );
          return;
        }

        const priorForMemo = snapshot.prior?.status === "reviewed"
          ? {
              status: "reviewed" as const,
              draftHash: snapshot.prior.draftHash,
              round: snapshot.prior.round,
              called: snapshot.prior.called,
              requests: snapshot.prior.requests,
              tokens: snapshot.prior.tokens,
              challenges: snapshot.prior.challenges,
              decisions: snapshot.prior.decisions ?? [],
            }
          : null;
        await runtime.memo("prior-review", priorForMemo, context);
        const { batches, signatures, reusable, expectedChecks } = plan;
        await runtime.memo(
          "review-plan",
          {
            signatures,
            batchSpecs: batches.map((b) => ({
              checkIds: b.group.map((c) => c.id),
              inference: b.inference,
            })),
          },
          context,
        );
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint:
              batches.length === 0
                ? {
                    phase: "finalize",
                    round: snapshot.round!,
                    draftHash: hash,
                    expectedChecks,
                    decisions: reusable,
                    challenges: [],
                    requests: 0,
                    tokens: 0,
                  }
                : {
                    phase: "batch",
                    round: snapshot.round!,
                    draftHash: hash,
                    nextBatch: 0,
                    totalBatches: batches.length,
                    expectedChecks,
                    decisions: reusable,
                    challenges: [],
                    requests: 0,
                    tokens: 0,
                  },
          }),
          context,
        );
      },

      batch: async (task, runtime, context) => {
        const cp = task.state.checkpoint;
        const row = host.readState();
        if (!row || row.stopped === 1 || row.status !== "running") {
          await runtime.commit(
            () => ({
              status: "running",
              checkpoint: {
                phase: "finalize",
                round: cp.round,
                draftHash: cp.draftHash,
                expectedChecks: cp.expectedChecks,
                failure: "budget",
                decisions: cp.decisions,
                challenges: cp.challenges,
                requests: cp.requests,
                tokens: cp.tokens,
              },
            }),
            context,
          );
          return;
        }

        const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
        const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
        const body = await host.readReportDraft();
        const materials = await host.researchMaterials(row);
        const steering = await host.storage().get<string[]>("steering-instructions").catch(() => undefined);
        const steeringDigest = steering?.length ? await sha256(JSON.stringify(steering)) : "";
        const docHashes = await computeDocHashes(materials.docs);
        const currentHash = await reviewHash(body, materials.docs, materials.entries, steeringDigest, docHashes);
        if (currentHash !== cp.draftHash) {
          await runtime.commit(
            () => ({
              status: "running",
              checkpoint: {
                phase: "finalize",
                round: cp.round,
                draftHash: cp.draftHash,
                expectedChecks: cp.expectedChecks,
                failure: "unavailable",
                decisions: cp.decisions,
                challenges: cp.challenges,
                requests: cp.requests,
                tokens: cp.tokens,
              },
            }),
            context,
          );
          return;
        }

        const input = withInferenceChecks(reviewInput(body, materials.docs, materials.entries));
        const cachedPlan = await runtime.memo<{
          signatures: string[];
          batchSpecs: Array<{ checkIds: number[]; inference: boolean }>;
        } | null>("review-plan", context).catch(() => null);
        let signatures: string[];
        let totalBatches: number;
        let resolveBatch: (batchIndex: number) => ReturnType<typeof buildBusinessReviewBatch>;
        if (cachedPlan && cachedPlan.signatures.length === input.checks.length && cachedPlan.batchSpecs.length > 0) {
          signatures = cachedPlan.signatures;
          totalBatches = cachedPlan.batchSpecs.length;
          const originals = new Map(materials.docs.map((d) => [d.id, d.text]));
          const checksById = new Map(input.checks.map((c) => [c.id, c]));
          resolveBatch = (batchIndex) => {
            const specBatch = cachedPlan.batchSpecs[batchIndex]!;
            const group = specBatch.checkIds.map((id) => checksById.get(id)!).filter(Boolean);
            return buildBusinessReviewBatch(input, originals, group, specBatch.inference);
          };
        } else {
          const priorMemo = await runtime.memo<StoredReview | null>("prior-review", context);
          const rebuilt = await reviewBatches(input, priorMemo ?? undefined, materials.docs, docHashes);
          signatures = rebuilt.signatures;
          totalBatches = rebuilt.batches.length;
          resolveBatch = (batchIndex) => rebuilt.batches[batchIndex]!;
        }
        const indices = [cp.nextBatch, cp.nextBatch + 1].filter((i) => i < totalBatches);
        const deadline = (row.execution_started_at ?? Date.now()) + skill.maxWallMs;

        const results = await Promise.all(
          indices.map((batchIndex) =>
            verifyBatch({
              env: host.env(),
              sql: host.db(),
              runId: row.run_id,
              ticker: spec.ticker,
              skill,
              deadline,
              batchIndex,
              batch: resolveBatch(batchIndex),
              signatures,
              cancelled: () => host.readState()?.stopped === 1,
            }),
          ),
        );

        let requests = cp.requests;
        let tokens = cp.tokens;
        const decisions = [...cp.decisions];
        const challenges = [...cp.challenges];
        let failure: "budget" | "unavailable" | undefined;
        for (const out of results) {
          requests += out.requests;
          tokens += out.tokens;
          decisions.push(...out.decisions);
          challenges.push(...out.challenges);
          if (out.failure && !failure) failure = out.failure;
        }

        const nextBatch = cp.nextBatch + indices.length;
        const done = Boolean(failure) || nextBatch >= totalBatches;
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: done
              ? {
                  phase: "finalize",
                  round: cp.round,
                  draftHash: cp.draftHash,
                  expectedChecks: input.checks.length,
                  ...(failure ? { failure } : {}),
                  decisions,
                  challenges,
                  requests,
                  tokens,
                }
              : {
                  phase: "batch",
                  round: cp.round,
                  draftHash: cp.draftHash,
                  nextBatch,
                  totalBatches,
                  expectedChecks: input.checks.length,
                  decisions,
                  challenges,
                  requests,
                  tokens,
                },
          }),
          context,
        );
      },

      finalize: async (task, runtime, context) => {
        const cp = task.state.checkpoint;
        const row = host.readState();
        const review = finalizeBusinessReviewResult({
          expectedChecks: cp.expectedChecks,
          failure: cp.failure,
          decisions: cp.decisions,
          challenges: cp.challenges,
          requests: cp.requests,
          tokens: cp.tokens,
        });

        await host.storage().put<StoredReview>(BUSINESS_REVIEW_KEY, {
          ...review,
          draftHash: cp.draftHash,
          round: cp.round,
        });

        const current = host.readState();
        if (!current || current.stopped === 1) {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }

        const spec = parseJson<ResearchRunLaunchSpec>(current.spec_json, {} as ResearchRunLaunchSpec);
        const skill = parseJson<ResearchSkillConfig>(current.skill_json, {} as ResearchSkillConfig);
        const summary =
          review.status === "reviewed"
            ? `第 ${cp.round} 次独立审查完成，判定 ${review.decisions?.length} 项，${review.challenges.length} 处需核实`
            : review.status === "budget"
              ? "预算不足，未完成反方审查"
              : "反方审查未返回完整判定";
        console.log(
          JSON.stringify({
            event: "business-review",
            ticker: spec.ticker,
            status: review.status,
            round: cp.round,
            checks: review.decisions?.length,
            count: review.challenges.length,
            requests: review.requests,
          }),
        );

        const storage = host.storage();
        const accounting = applyReviewAccountingOnce({
          sql: host.db(),
          transactionSync: storage.transactionSync?.bind(storage),
          accountingKey: `business:${task.id}:${cp.round}`,
          requests: review.requests,
          tokens: review.tokens,
          progressSummary: summary,
        });
        host.onStateChanged?.(host.readState());

        const envDb = host.env().DB;
        if (envDb) {
          await syncResearchRunProjection(envDb, current.run_id, {
            progressSummary: summary,
            modelCalls: accounting.modelCalls,
            tokensUsed: accounting.tokensUsed,
          }).catch(() => undefined);
          if (accounting.applied) {
            await appendResearchStep(envDb, {
              runId: current.run_id,
              phase: "write",
              stepType: "tool_activity",
              summary,
              detail: {
                round: cp.round,
                draftHash: cp.draftHash,
                status: review.status,
                requests: review.requests,
                tokens: review.tokens,
                decisions: review.decisions?.map((d) => [d.id, d.line, d.verdict, d.sourceIds]),
                challenges: review.challenges.slice(0, 8),
              },
            }).catch(() => undefined);
          }
        }

        const budget = readMeterStatus(host.db(), current.run_id, skill.maxTokens);
        const body = row ? await host.readReportDraft() : "";
        const feedback =
          cp.round < MAX_REVIEW_ROUNDS
          && host.readState()?.stopped !== 1
          && (budget.remainingCalls ?? 2) > 1
          && (!current.execution_started_at || Date.now() - current.execution_started_at < skill.maxWallMs - 30_000)
            ? challengeFeedback(review, body, cp.round)
            : null;

        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result: feedback ? { continue: feedback } : {} },
          }),
          context,
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
    },
  });

  const ValuationReviewTask = defineTask<ReviewTaskInput, ValuationReviewCheckpoint, YieldDecision>({
    name: "spontra.review.valuation",
    version: 1,
    initial: () => ({ phase: "review" }),
    phases: {
      review: async (task, runtime, context) => {
        const row = host.readState();
        if (!row || row.stopped === 1 || row.status !== "running") {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }
        const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
        let prepared;
        try {
          prepared = await host.valuationDraft(row);
        } catch {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }

        const digest = await valuationDigest(prepared.draft);
        const storage = host.storage();
        const round = await storage.transaction(async (tx) => {
          const prior = await tx.get<ValuationReview>(VALUATION_REVIEW_KEY);
          const next = nextValuationRound(prior, digest);
          if (!next) return null;
          await tx.put<ValuationReview>(VALUATION_REVIEW_KEY, {
            digest,
            round: next,
            status: "started",
            checks: [],
            tokens: 0,
            requests: 0,
            reviewedAt: "",
          });
          return next;
        });

        if (!round) {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }

        const result = await runValuationReview({
          ...prepared,
          digest,
          env: host.env(),
          sql: host.db(),
          skill,
          runId: row.run_id,
          round,
          remainingMs: skill.maxWallMs - (Date.now() - (row.execution_started_at ?? Date.now())),
          cancelled: () => host.readState()?.stopped !== 0,
        });

        const current = host.readState();
        if (!current || current.stopped || current.status !== "running") {
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context);
          return;
        }

        await storage.put(VALUATION_REVIEW_KEY, result);
        const problems = result.checks.filter((c) => !c.pass).map((c) => c.key + "：" + c.reason);
        const summary =
          result.status === "reviewed"
            ? "估值独立审查第 " + round + " 轮，" + problems.length + " 项待修正"
            : result.status === "budget"
              ? "估值审查预算不足"
              : "估值审查未返回完整判定";
        const accounting = applyReviewAccountingOnce({
          sql: host.db(),
          transactionSync: storage.transactionSync?.bind(storage),
          accountingKey: `valuation:${task.id}:${round}`,
          requests: result.requests,
          tokens: result.tokens,
          progressSummary: summary,
        });
        host.onStateChanged?.(host.readState());

        const db = host.env().DB;
        if (db) {
          await syncResearchRunProjection(db, row.run_id, {
            progressSummary: summary,
            modelCalls: accounting.modelCalls,
            tokensUsed: accounting.tokensUsed,
          }).catch(() => undefined);
          if (accounting.applied) {
            await appendResearchStep(db, {
              runId: row.run_id,
              phase: "write",
              stepType: "tool_activity",
              summary,
              detail: result,
            }).catch(() => undefined);
          }
        }

        const remaining = readMeterStatus(host.db(), row.run_id, skill.maxTokens);
        const feedback =
          problems.length && round < reviewLimit && !host.readState()?.stopped && remaining.spent < skill.maxTokens
            ? "对照原文逐项核实以下异议，用 exec 局部修正 valuation.json。保留已核实内容，复核受影响的计算。若异议与披露或程序口径矛盾，用原文和计算澄清。无法证明则删除断言或说明缺口。\n"
              + problems.join("\n")
              + "\n本轮修改前的程序测算（第 1 至 5 年，财报本币元和股，四舍五入）。改动后重新计算，不得用估值结果反推假设。\n"
              + revisionFigures(prepared.draft)
            : null;

        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result: feedback ? { continue: feedback } : {} },
          }),
          context,
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
    },
  });

  return { BusinessReviewTask, ValuationReviewTask };
}
