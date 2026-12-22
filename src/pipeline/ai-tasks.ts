import { AiRunStore, quietly } from "../ai/runs/store.ts";
import { startCompanyMemory } from "../core.ts";
import type { AnalysisEnv } from "../operations.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";
import { driveWorkflow, failedInputOutcome } from "./workflow-task.ts";
import { runFingerprint, VALUATION_VERSION } from "../agents/company/valuation/workflow.ts";
import { buildValuationInput } from "../agents/company/valuation/input.ts";
import { methodChangeHeldBack } from "../agents/company/valuation/reassess.ts";
import { readValuationCompanyInputs } from "../agents/company/valuation/curated.ts";
import { ValuationStore } from "../agents/company/valuation/store.ts";

const MINUTE = 60_000;
const until = (at: string, now: Date) => Math.max(MINUTE, Date.parse(at) - now.getTime());
const slug = (ticker: string) => ticker.replace(/[^A-Za-z0-9]/g, "-");

/**
 * Wait for related publications to settle before generating a new analysis. Company Facts may lag a filing by days.
 * Its refresh runs independently and fundamentals.updated schedules a new extract and valuation when figures change.
 */
const VALUATION_UPSTREAM_TASKS = ["collect", "map-derive", "extract", "filing-analysis"] as const;
/** A run waiting in a lower layer longer than this is stuck, not settling, and no longer holds the layers above. */
const SETTLING_MS = 6 * 60 * MINUTE;
/** The lower-layer runs still waiting their turn for the company; an empty list means the layers below have settled. */
export async function unsettledValuationBelow(env: AnalysisEnv, ticker: string, now: Date): Promise<string[]> {
  const rows = await env.DB!.prepare("SELECT task FROM pipeline_due WHERE ticker = ? AND task IN (SELECT value FROM json_each(?)) AND held_at IS NULL AND due_at > ? AND first_requested_at > ?")
    .bind(ticker, JSON.stringify(VALUATION_UPSTREAM_TASKS), now.toISOString(), new Date(now.getTime() - SETTLING_MS).toISOString()).all<{ task: string }>().catch(() => ({ results: [] as Array<{ task: string }> }));
  return rows.results.map(r => r.task);
}
const settling = (waiting: string[]): TaskOutcome => ({ status: "later", afterMs: 10 * MINUTE, detail: { waiting: "lower layers", tasks: waiting } });

export const AI_TASKS = {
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
      return driveWorkflow(env, `valuation:${ticker}`, env.VALUATION_WORKFLOW, async () => {
        const input = await buildValuationInput(env, ticker, context.now.toISOString());
        if (!input) return null;
        const current = await store.current(ticker);
        const published = current?.version_id ? await store.version(ticker, current.version_id) : null;
        const reassess = (await readValuationCompanyInputs(env.DB!, ticker)).reassess;
        const held = methodChangeHeldBack(reassess, published, { methodVersion: VALUATION_VERSION, financialPeriodEnd: input.financialPeriodEnd }, ticker);
        if (held) return null;
        const fp = await runFingerprint(input.fingerprint);
        if (!fp || fp === await store.publishedFingerprint(ticker)) return null;
        const failed = await failedInputOutcome(env, "valuation", ticker, fp, context.now);
        if (failed) return failed;
        const id = `valuation-${slug(ticker)}-${fp.slice(0, 16)}-${context.now.getTime()}`;
        await quietly(() => new AiRunStore(env.DB!).start({ kind: "valuation", ticker, runId: id, trigger: "schedule" }, context.now.toISOString()));
        return { id, params: { ticker, fingerprint: fp }, fingerprint: fp };
      }, { deadLetter: { task: "valuation", ticker, causeId: context.causeId }, trigger: context.trigger });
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
