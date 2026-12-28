import { allowData, dataTickers } from "../foundation/financials/runtime/policy.ts";
import { companyPolicyEnvironment, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import { deriveCompany, REPORT_QUARTERS_VERSION, REPORT_SELECTION_VERSION } from "../foundation/financials/data/derived.ts";
import { ARCHIVE_PREFIX, disclosureAuditPrefix, PRUNE_GRACE_MS } from "../foundation/financials/data/disclosure-audit.ts";
import { cacheKeyPrefixRange } from "../foundation/storage/sec-cache.ts";
import { ARCHIVE_TASKS } from "../foundation/sec-archive/task.ts";
import { MATERIAL_TASKS } from "../foundation/filing-material/task.ts";
import { buildPeriodExtract, EXTRACT_INPUT_VERSION, periodExtractKey, readPeriodExtract } from "../foundation/sec-filings/extract/period-extract.ts";
import { D1SecRepository } from "../foundation/sec-filings/sec/d1.ts";
import { STORAGE_SWEEP_CURSOR_KEY, STORAGE_SWEEP_VERSION, sweepStorage } from "../lib/storage/sweep.ts";
import type { AnalysisEnv } from "../operations.ts";
import type { TaskMessage } from "./messages.ts";
import { delaySeconds } from "./router.ts";
import { TASKS, type TaskName, type TaskScope } from "./registry.ts";
import { FINANCIAL_TASKS } from "./financial-tasks.ts";
import { SEC_TASKS } from "./sec-tasks.ts";
import { RESEARCH_TASKS } from "./research-tasks.ts";
import { PRESENTATION_TASKS } from "./presentation-task.ts";
import { emit } from "./outbox.ts";
import { knownCik } from "./identity.ts";
import { beforePause, scheduledAnalysisPauses } from "./scheduled-analysis.ts";

export type TaskOutcome = { status: "done"; detail?: unknown } | { status: "later"; afterMs: number; detail?: unknown };
export type TaskContext = { causeId: string; now: Date; trigger: string | null };
export type TaskImplementation = {
  version: string;
  run(env: AnalysisEnv, ticker: string, context: TaskContext): Promise<TaskOutcome>;
};

export async function reserveDailyBudget(db: D1Database, feature: string, cap: number, now: Date): Promise<boolean> {
  const row = await db.prepare("INSERT INTO feature_budget (day,feature,units) VALUES (?,?,1) ON CONFLICT(day,feature) DO UPDATE SET units=units+1 WHERE units<? RETURNING units")
    .bind(now.toISOString().slice(0, 10), feature, cap).first<{ units: number }>().catch(() => null);
  return !!row;
}

async function isDataCompany(env: AnalysisEnv, ticker: string): Promise<boolean> {
  const policyEnv = await companyPolicyEnvironment(env);
  return allowData(dataTickers(policyEnv), ticker);
}

type R2Prunable = AnalysisEnv["SEC_FILINGS"] & {
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{ objects: Array<{ key: string; uploaded: Date }>; truncated: boolean; cursor?: string }>;
  delete(keys: string[]): Promise<unknown>;
};

export const TASK_IMPLEMENTATIONS: Record<TaskName, TaskImplementation> = {
  ...FINANCIAL_TASKS,
  ...ARCHIVE_TASKS,
  ...MATERIAL_TASKS,
  ...SEC_TASKS,
  ...RESEARCH_TASKS,
  ...PRESENTATION_TASKS,

  "extract": {
    version: EXTRACT_INPUT_VERSION,
    async run(env, ticker, { now }) {
      const extract = await buildPeriodExtract(env, ticker, now);
      if (!extract) return { status: "done", detail: { skipped: "no complete publication yet" } };
      if ((await readPeriodExtract(env.DB!, ticker))?.fingerprint === extract.fingerprint) return { status: "done", detail: { unchanged: extract.periodEnd } };
      await new D1SecRepository(env.DB!).setCache(periodExtractKey(ticker), extract, now.toISOString());
      await emit(env, [{ type: "extract.published", ticker, cik: await knownCik(env.DB!, ticker) }]);
      return { status: "done", detail: { published: extract.periodEnd, rows: extract.ledger.rows.length } };
    },
  },

  "map-derive": {
    version: `map-derive.v5:${REPORT_QUARTERS_VERSION}:${REPORT_SELECTION_VERSION}`,
    async run(env, ticker, { causeId }) {
      if (!await isDataCompany(env, ticker)) return { status: "done", detail: { skipped: "not a data company" } };
      const result = await deriveCompany({ DB: env.DB!, SEC_FILINGS: env.SEC_FILINGS }, ticker, undefined, causeId);
      return result.pending ? { status: "later", afterMs: 1000, detail: result } : { status: "done", detail: result };
    },
  },

  "archive-prune": {
    version: "archive-prune.v1",
    async run(env, ticker, { now }) {
      const db = env.DB!;
      const rows = (await db.prepare("SELECT key, superseded_at FROM pipeline_superseded WHERE ticker = ? ORDER BY superseded_at").bind(ticker).all<{ key: string; superseded_at: string }>()).results;
      const cutoff = now.getTime() - PRUNE_GRACE_MS;
      const ripe = rows.filter((row) => Date.parse(row.superseded_at) <= cutoff).slice(0, 300);
      let deleted = 0;
      if (ripe.length) {
        const [from, to] = cacheKeyPrefixRange(disclosureAuditPrefix(ticker));
        const pointers = (await db.prepare("SELECT json_extract(payload, '$.rawKey') raw, json_extract(payload, '$.inventoryKey') inventory, json_extract(payload, '$.statementsKey') statements FROM sec_cache WHERE cache_key >= ? AND cache_key < ?")
          .bind(from, to).all<{ raw: string | null; inventory: string | null; statements: string | null }>()).results;
        const transcripts = (await db.prepare("SELECT raw_key FROM company_transcripts WHERE raw_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ripe.map((r) => r.key))).all<{ raw_key: string }>()).results;
        const kept = new Set([...pointers.flatMap((p) => [p.raw, p.inventory, p.statements]), ...transcripts.map((t) => t.raw_key)]);
        const doomed = ripe.map((r) => r.key).filter((key) => key.startsWith(ARCHIVE_PREFIX) && !kept.has(key));
        if (doomed.length) await (env.SEC_FILINGS as R2Prunable).delete(doomed);
        deleted = doomed.length;
        await db.prepare("DELETE FROM pipeline_superseded WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ripe.map((r) => r.key))).run();
      }
      const waiting = rows.filter((row) => !ripe.includes(row));
      const detail = { deleted, kept: ripe.length - deleted, waiting: waiting.length };
      if (!waiting.length) return { status: "done", detail };
      const oldest = Date.parse(waiting[0]!.superseded_at);
      return { status: "later", afterMs: Math.max(1000, oldest + PRUNE_GRACE_MS - now.getTime()), detail };
    },
  },

  "storage-sweep": {
    version: STORAGE_SWEEP_VERSION,
    async run(env, _ticker, { now }) {
      if (env.STORAGE_SWEEP_ENABLED === "false") return { status: "done", detail: { skipped: "disabled" } };
      const db = env.DB!;
      const cursor = await db.prepare("SELECT 1 FROM sec_cache WHERE cache_key = ?").bind(STORAGE_SWEEP_CURSOR_KEY).first();
      const last = await db.prepare("SELECT fetched_at FROM sec_cache WHERE cache_key = 'storage-sweep:last'").first<{ fetched_at: string }>();
      if (!cursor && last && now.getTime() - Date.parse(last.fetched_at) < 20 * 3600_000) {
        return { status: "done", detail: { skipped: "recent" } };
      }
      const result = await sweepStorage(env, now.getTime());
      if (result.done) {
        await db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES ('storage-sweep:last', ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
          .bind(JSON.stringify(result), now.toISOString()).run();
        return { status: "done", detail: result };
      }
      return { status: "later", afterMs: 1000, detail: result };
    },
  },
};

type DueRow = { due_at: string; first_requested_at: string; cause_id: string | null };

function inScope(env: AnalysisEnv, scope: Exclude<TaskScope, "global">, ticker: string): boolean {
  if (scope === "publication") return true;
  return scope === "map" ? allowData(dataTickers(env), ticker) : featureTickersFor(env, scope).includes(ticker);
}

export async function runTaskMessage(env: AnalysisEnv, message: TaskMessage, now = new Date()): Promise<{ outcome: string; detail?: unknown }> {
  const db = env.DB!;
  const row = await db.prepare("SELECT due_at, first_requested_at, cause_id FROM pipeline_due WHERE ticker = ? AND task = ?").bind(message.ticker, message.task).first<DueRow>();
  if (!row || row.due_at !== message.dueAt) return { outcome: "superseded" };
  if (Date.parse(row.due_at) > now.getTime() + 1000) {
    await env.PIPELINE_TASKS!.send(message, { contentType: "json", delaySeconds: delaySeconds(row.due_at, now.getTime()) });
    return { outcome: "deferred" };
  }
  const scope = TASKS[message.task].scope;
  if (scope !== "global" && !inScope(env, scope, message.ticker)) {
    await db.prepare("DELETE FROM pipeline_due WHERE ticker = ? AND task = ? AND due_at = ?").bind(message.ticker, message.task, row.due_at).run();
    return { outcome: "done", detail: { skipped: `${scope} is off for this company` } };
  }
  const pausedAt = (await scheduledAnalysisPauses(db)).pausedAt(message.ticker);
  if (beforePause(row.first_requested_at, pausedAt) || (message.task === "research-valuation" && pausedAt !== null)) {
    await db.prepare("UPDATE pipeline_due SET held_at = ? WHERE ticker = ? AND task = ? AND due_at = ?").bind(now.toISOString(), message.ticker, message.task, row.due_at).run();
    return { outcome: "held" };
  }
  const outcome = await TASK_IMPLEMENTATIONS[message.task].run(env, message.ticker, { causeId: message.id, now, trigger: row.cause_id ?? null });
  if (outcome.status === "done") {
    await db.prepare("DELETE FROM pipeline_due WHERE ticker = ? AND task = ? AND due_at = ?").bind(message.ticker, message.task, row.due_at).run();
    return { outcome: "done", detail: outcome.detail };
  }
  const dueAt = new Date(Date.now() + outcome.afterMs).toISOString();
  await env.PIPELINE_TASKS!.send({ ...message, id: crypto.randomUUID(), causeId: message.id, dueAt }, { contentType: "json", delaySeconds: delaySeconds(dueAt, Date.now()) });
  await db.prepare("UPDATE pipeline_due SET due_at = ? WHERE ticker = ? AND task = ? AND due_at = ?").bind(dueAt, message.ticker, message.task, row.due_at).run();
  return { outcome: "later", detail: outcome.detail };
}
