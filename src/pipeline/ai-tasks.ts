import { AiRunStore, quietly } from "../ai/runs/store.ts";
import { BUSINESS_EXPLAINER_VERSION, businessExplainerCacheKey, businessExplainerFingerprint } from "../agents/company/business/explainer/workflow.ts";
import { BUSINESS_TREE_VERSION, businessTreeCacheKey, businessTreeFingerprint } from "../agents/company/business/tree/workflow.ts";
import { startCompanyMemory } from "../core.ts";
import type { AiWorkflowBinding, AnalysisEnv } from "../operations.ts";
import type { AiRunKind } from "../api/admin/types/ai-runs-admin.ts";
import { D1SecRepository } from "../agents/company/earnings/sec/d1.ts";
import type { TaskContext, TaskImplementation, TaskOutcome } from "./tasks.ts";
import { driveWorkflow, failedInputOutcome } from "./workflow-task.ts";
import { researchSearchConfigured } from "../ai/web-search/research-search.ts";
import { runFingerprint, VALUATION_VERSION } from "../agents/company/valuation/workflow.ts";
import { buildValuationInput } from "../agents/company/valuation/input.ts";
import { methodChangeHeldBack } from "../agents/company/valuation/reassess.ts";
import { readValuationCompanyInputs } from "../agents/company/valuation/curated.ts";
import { ValuationStore } from "../agents/company/valuation/store.ts";

const MINUTE = 60_000;
const until = (at: string, now: Date) => Math.max(MINUTE, Date.parse(at) - now.getTime());
const slug = (ticker: string) => ticker.replace(/[^A-Za-z0-9]/g, "-");

/**
 * Runs a model Workflow when the inputs it would write from changed: `fingerprint` is the state a run would write now
 * (null while there is nothing to write from), compared with what is published. A failed run is retried on the same
 * input after a growing wait, then becomes a dead letter (workflow-task.ts).
 */
async function runWhenChanged(env: AnalysisEnv, task: "explainer" | "tree" | "valuation", kind: AiRunKind | null, ticker: string, { causeId, now, trigger }: TaskContext,
  binding: AiWorkflowBinding<{ ticker: string; fingerprint: string }> | undefined, fingerprint: () => Promise<string | null>, published: () => Promise<string | null>): Promise<TaskOutcome> {
  return driveWorkflow(env, `${task}:${ticker}`, binding, async () => {
    const current = await fingerprint();
    if (!current || current === await published()) return null;
    // The last run failed on exactly this input: wait for its retry time, or stay until the dead letter is replayed.
    const failed = await failedInputOutcome(env, task, ticker, current, now);
    if (failed) return failed;
    const id = `${task === "tree" ? "business-tree" : task === "valuation" ? "valuation" : "business-explainer"}-${slug(ticker)}-${current.slice(0, 16)}-${now.getTime()}`;
    if (kind) await quietly(() => new AiRunStore(env.DB!).start({ kind, ticker, runId: id, trigger: "schedule" }, now.toISOString()));
    return { id, params: { ticker, fingerprint: current }, fingerprint: current };
  }, { deadLetter: { task, ticker, causeId }, trigger });
}

const storedFingerprint = (env: AnalysisEnv, key: string) => async () =>
  (await new D1SecRepository(env.DB!).getCache<{ fingerprint?: string }>(key))?.payload?.fingerprint ?? null;


/**
 * Wait for related publications to settle before generating a new analysis. Company Facts may lag a filing by days.
 * Its refresh runs independently and fundamentals.updated schedules a new extract and valuation when figures change.
 */
const LAYER_TASKS = {
  map: ["collect", "archive", "history", "map-derive", "events", "presentation", "extract"],
  filings: ["business-classification", "business-tags", "filing-analysis", "memory"],
  valuation: ["collect", "map-derive", "extract", "filing-analysis"],
} as const;
/** A run waiting in a lower layer longer than this is stuck, not settling, and no longer holds the layers above. */
const SETTLING_MS = 6 * 60 * MINUTE;
/** The lower-layer runs still waiting their turn for the company; an empty list means the layers below have settled. */
async function unsettledBelow(env: AnalysisEnv, ticker: string, layers: ReadonlyArray<keyof typeof LAYER_TASKS>, now: Date): Promise<string[]> {
  const tasks = layers.flatMap(l => LAYER_TASKS[l]);
  const rows = await env.DB!.prepare("SELECT task FROM pipeline_due WHERE ticker = ? AND task IN (SELECT value FROM json_each(?)) AND held_at IS NULL AND due_at > ? AND first_requested_at > ?")
    .bind(ticker, JSON.stringify(tasks), now.toISOString(), new Date(now.getTime() - SETTLING_MS).toISOString()).all<{ task: string }>().catch(() => ({ results: [] as Array<{ task: string }> }));
  return rows.results.map(r => r.task);
}
const settling = (waiting: string[]): TaskOutcome => ({ status: "later", afterMs: 10 * MINUTE, detail: { waiting: "lower layers", tasks: waiting } });

/** Only wait for the financial base and its source report. The explainer,
 * business tree and optional guide may be retrying for a day. Their absence
 * must not keep a verified valuation input in the queue. */
export function unsettledValuationBelow(env: AnalysisEnv, ticker: string, now: Date): Promise<string[]> {
  return unsettledBelow(env, ticker, ["valuation"], now);
}

export const AI_TASKS = {
  /** Explanations of each disclosed business, rewritten when the business list changes. */
  explainer: {
    version: BUSINESS_EXPLAINER_VERSION,
    async run(env, ticker, context): Promise<TaskOutcome> {
      if (!researchSearchConfigured(env) || env.BUSINESS_TREE_ENABLED === "false") return { status: "done", detail: { skipped: "business tree disabled" } };
      const below = await unsettledBelow(env, ticker, ["map", "filings"], context.now);
      if (below.length) return settling(below);
      return runWhenChanged(env, "explainer", "explainer", ticker, context, env.BUSINESS_EXPLAINER_WORKFLOW,
        () => businessExplainerFingerprint(env, ticker), storedFingerprint(env, businessExplainerCacheKey(ticker)));
    },
  },

  /** The business mind map, rebuilt when the business list changes. */
  tree: {
    version: BUSINESS_TREE_VERSION,
    async run(env, ticker, context): Promise<TaskOutcome> {
      if (!researchSearchConfigured(env) || env.BUSINESS_TREE_ENABLED === "false") return { status: "done", detail: { skipped: "business tree disabled" } };
      const below = await unsettledBelow(env, ticker, ["map", "filings"], context.now);
      if (below.length) return settling(below);
      return runWhenChanged(env, "tree", "tree", ticker, context, env.BUSINESS_TREE_WORKFLOW,
        () => businessTreeFingerprint(env, ticker), storedFingerprint(env, businessTreeCacheKey(ticker)));
    },
  },

  /**
   * The valuation assessment, rewritten when the figures, filings or calls it reads from change
   *. A method change alone (prompt, calculator or input version) reassesses only
   * the companies the admin marked to reassess (valuation/reassess.ts); the others keep their report until new
   * material arrives or an admin starts a run.
   */
  valuation: {
    version: VALUATION_VERSION,
    async run(env, ticker, context): Promise<TaskOutcome> {
      if (env.VALUATION_ENABLED === "false") return { status: "done", detail: { skipped: "valuation disabled" } };
      const below = await unsettledValuationBelow(env, ticker, context.now);
      if (below.length) return settling(below);
      const store = new ValuationStore(env.DB!);
      let computedFp: string | null | undefined;
      return runWhenChanged(env, "valuation", "valuation", ticker, context, env.VALUATION_WORKFLOW,
        async () => {
          const input = await buildValuationInput(env, ticker, context.now.toISOString());
          if (!input) {
            computedFp = null;
            return null;
          }
          const current = await store.current(ticker);
          const published = current?.version_id ? await store.version(ticker, current.version_id) : null;
          const reassess = (await readValuationCompanyInputs(env.DB!, ticker)).reassess;
          const held = methodChangeHeldBack(reassess, published, { methodVersion: VALUATION_VERSION, financialPeriodEnd: input.financialPeriodEnd }, ticker);
          if (held) {
            computedFp = null;
            return null;
          }
          computedFp = await runFingerprint(input.fingerprint);
          return computedFp;
        },
        () => store.publishedFingerprint(ticker));
    },
  },

  /**
   * Starts report memory for a published periodic report: the filing session publishes the memory job with the report
   * (filing-analysis/memory-source.ts), and this starts it; it also picks up a job whose run died, once its lease has expired.
   */
  memory: {
    version: "memory.v1",
    async run(env, ticker): Promise<TaskOutcome> {
      const result = await startCompanyMemory(env, ticker);
      if (result.started) return { status: "later", afterMs: 15 * MINUTE, detail: result };
      if (result.leasedUntil && Date.parse(result.leasedUntil) > Date.now()) return { status: "later", afterMs: until(result.leasedUntil, new Date()) + MINUTE, detail: result };
      return { status: "done", detail: result };
    },
  },
} satisfies Record<string, TaskImplementation>;
