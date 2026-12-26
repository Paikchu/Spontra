import type { AnalysisEnv } from "../operations.ts";
import { sha256 } from "../lib/sha256.ts";
import type { TaskMessage } from "./messages.ts";
import type { TaskName } from "./registry.ts";

export type ScheduledAnalysisPauses = {
  global: string | null;
  companies: Map<string, boolean>;
  pausedAt(ticker: string): string | null;
};

export async function scheduledAnalysisPauses(db: D1Database): Promise<ScheduledAnalysisPauses> {
  const rows = (await db.prepare(`SELECT '*' ticker, enabled, updated_at FROM scheduled_analysis_setting WHERE id = 'global'
    UNION ALL SELECT ticker, enabled, updated_at FROM scheduled_analysis_company`).all<{ ticker: string; enabled: number; updated_at: string }>()).results;
  const pausedSince = new Map<string, string | null>();
  for (const row of rows) pausedSince.set(row.ticker, row.enabled ? null : row.updated_at);
  const global = pausedSince.get("*") ?? null;
  pausedSince.delete("*");
  return {
    global,
    companies: new Map([...pausedSince].map(([ticker, when]) => [ticker, when === null])),
    pausedAt(ticker) {
      return pausedSince.has(ticker) ? pausedSince.get(ticker)! : global;
    },
  };
}

export const beforePause = (at: string, pausedAt: string | null): boolean => pausedAt !== null && Date.parse(at) < Date.parse(pausedAt);

type HeldTask = { ticker: string; task: TaskName; cause_id: string | null; heldAt: string };
type ReleaseFilter = (row: HeldTask) => boolean;
const readHeld = async (db: D1Database, released: ReleaseFilter): Promise<HeldTask[]> =>
  (await db.prepare("SELECT ticker, task, cause_id, held_at AS heldAt FROM pipeline_due WHERE held_at IS NOT NULL ORDER BY ticker, task")
    .all<HeldTask>()).results.filter(released);

const releaseFilter = (pauses: ScheduledAnalysisPauses, ticker?: string): ReleaseFilter => row =>
  (ticker === undefined ? pauses.companies.get(row.ticker) !== false : row.ticker === ticker);

export async function previewScheduledAnalysisResume(db: D1Database, ticker?: string) {
  const pauses = await scheduledAnalysisPauses(db);
  const held = await readHeld(db, releaseFilter(pauses, ticker));
  const payload = JSON.stringify(held);
  const token = await sha256(payload);
  return { token, held };
}

async function requeueHeldTasks(env: AnalysisEnv, at: string, released: ReleaseFilter): Promise<void> {
  const db = env.DB!;
  const held = await readHeld(db, released);
  if (!held.length) return;
  if (!env.PIPELINE_TASKS) throw new Error("PIPELINE_TASKS binding is not configured");
  const batchSize = 100;
  for (let offset = 0; offset < held.length; offset += batchSize) {
    const batch = held.slice(offset, offset + batchSize);
    await db.batch(batch.map(row => db.prepare(
      "UPDATE pipeline_due SET due_at = ?, first_requested_at = ? WHERE held_at = ? AND ticker = ? AND task = ?",
    ).bind(at, at, row.heldAt, row.ticker, row.task)));
  }
  const messages = held.map((row): TaskMessage => {
    const id = crypto.randomUUID();
    return { v: 1, kind: "task", id, causeId: row.cause_id ?? id, task: row.task, ticker: row.ticker, dueAt: at };
  });
  for (let offset = 0; offset < messages.length; offset += batchSize) {
    const batch = messages.slice(offset, offset + batchSize);
    await env.PIPELINE_TASKS.sendBatch(batch.map(body => ({ body, contentType: "json" as const })));
  }
  for (let offset = 0; offset < held.length; offset += batchSize) {
    const batch = held.slice(offset, offset + batchSize);
    await db.batch(batch.map(row => db.prepare(
      "UPDATE pipeline_due SET held_at = NULL WHERE held_at = ? AND due_at = ? AND ticker = ? AND task = ?",
    ).bind(row.heldAt, at, row.ticker, row.task)));
  }
}

export async function setScheduledAnalysis(env: AnalysisEnv, on: boolean, ticker?: string, now = new Date(), approved?: readonly HeldTask[]): Promise<void> {
  const db = env.DB!;
  const at = now.toISOString();
  const pauses = await scheduledAnalysisPauses(db);
  const store = ticker === undefined
    ? db.prepare(`INSERT INTO scheduled_analysis_setting (id, enabled, updated_at) VALUES ('global', ?, ?)
        ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at WHERE scheduled_analysis_setting.enabled <> excluded.enabled`).bind(on ? 1 : 0, at)
    : on === (pauses.global === null)
      ? db.prepare("DELETE FROM scheduled_analysis_company WHERE ticker = ?").bind(ticker)
      : db.prepare(`INSERT INTO scheduled_analysis_company (ticker, enabled, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (ticker) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at WHERE scheduled_analysis_company.enabled <> excluded.enabled`).bind(ticker, on ? 1 : 0, at);
  if (!on) { await store.run(); return; }
  const inScope = releaseFilter(pauses, ticker);
  const allowed = approved && new Set(approved.map(row => JSON.stringify(row)));
  const released: ReleaseFilter = row => inScope(row) && (!allowed || allowed.has(JSON.stringify(row)));
  await requeueHeldTasks(env, at, released);
  await store.run();
  await requeueHeldTasks(env, at, released);
}
