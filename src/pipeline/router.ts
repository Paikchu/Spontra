import { dataTickers } from "../foundation/financials/runtime/policy.ts";
import { companyPolicyEnvironment, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import { noteAdminMessageStatements } from "../foundation/admin-messages.ts";
import type { Feature } from "../foundation/policy/features-contract.ts";
import type { AnalysisEnv } from "../operations.ts";
import type { EventMessage, TaskMessage } from "./messages.ts";
import { SUBSCRIPTIONS, TASKS, type TaskName, type TaskScope } from "./registry.ts";
import { revisionStatements } from "./revisions.ts";
import { beforePause, scheduledAnalysisPauses } from "./scheduled-analysis.ts";

const VERSION_FANOUT_SKIP = new Set<TaskName>(["research-business", "research-earnings", "research-valuation"]);

export async function scopeTickers(env: AnalysisEnv, scope: TaskScope): Promise<string[]> {
  if (scope === "global") return ["*"];
  if (scope === "publication") {
    const rows = await env.DB!.prepare(`SELECT DISTINCT ticker FROM publication_revisions WHERE ticker <> '*' ORDER BY ticker`)
      .all<{ ticker: string }>();
    return rows.results.map((row) => row.ticker);
  }
  const policyEnv = await companyPolicyEnvironment(env);
  if (scope !== "map") return featureTickersFor(policyEnv, scope);
  return [...dataTickers(policyEnv)].sort();
}

type Target = { task: TaskName; ticker: string; causeId: string; heldSince?: string; parked?: boolean };
type DueRow = { ticker: string; task: string; due_at: string; first_requested_at: string; cause_id: string | null };

async function targets(event: EventMessage, scopes: (scope: TaskScope) => Promise<string[]>): Promise<Target[]> {
  if (event.detail?.mode === "accession-only") return [];
  if (event.type === "task.version_changed") {
    if (!event.task || VERSION_FANOUT_SKIP.has(event.task)) return [];
    return (await scopes(TASKS[event.task].scope)).map((ticker) => ({
      task: event.task!,
      ticker,
      causeId: event.id,
    }));
  }
  const list: Target[] = [];
  for (const subscription of SUBSCRIPTIONS[event.type] ?? []) {
    if (subscription.when && !subscription.when(event)) continue;
    const scope = TASKS[subscription.task].scope;
    if (scope !== "global" && scope !== "publication" && !(await scopes(scope)).includes(event.ticker)) continue;
    list.push({
      task: subscription.task,
      ticker: scope === "global" ? "*" : event.ticker,
      causeId: event.id,
    });
  }
  return list;
}

export function nextDue(
  task: TaskName,
  existing: Pick<DueRow, "due_at" | "first_requested_at"> | undefined,
  now: number,
): { dueAt: string; first: string } {
  const meta = TASKS[task];
  const first = existing && Date.parse(existing.due_at) > now ? Date.parse(existing.first_requested_at) : now;
  const due = Math.max(now, Math.min(now + meta.debounceMs, first + meta.maxWaitMs));
  return { dueAt: new Date(due).toISOString(), first: new Date(first).toISOString() };
}

export const delaySeconds = (dueAt: string, now: number) =>
  Math.min(86_400, Math.max(0, Math.ceil((Date.parse(dueAt) - now) / 1000)));

export async function routeEvents(
  env: AnalysisEnv,
  events: EventMessage[],
  now = Date.now(),
): Promise<{ events: number; runs: number }> {
  const db = env.DB!;
  const wanted = new Map<string, Target>();
  const known = new Map<TaskScope, Promise<string[]>>();
  const scopes = (scope: TaskScope) => {
    if (!known.has(scope)) known.set(scope, scopeTickers(env, scope));
    return known.get(scope)!;
  };
  const pauses = await scheduledAnalysisPauses(db);
  // Transcripts share one rate-limited queue. Its worker independently
  // filters every company before seeding, claiming or repairing a call.
  const companyOptIn = [...pauses.companies.values()].some(Boolean);
  for (const event of events) {
    const list = await targets(event, scopes);
    for (const target of list) {
      const key = `${target.ticker}\u0000${target.task}`, before = wanted.get(key);
      const pausedAt = pauses.pausedAt(target.ticker);
      const parked = pausedAt !== null && (event.type === "task.version_changed" || target.task === "research-valuation") &&
        !(target.task === "transcript" && companyOptIn);
      if (parked && before && !before.parked) continue;
      wanted.set(
        key,
        parked
          ? { ...target, parked }
          : { ...target, heldSince: beforePause(event.at, pausedAt) && (!before || before.heldSince) ? event.at : undefined },
      );
    }
  }
  const at = new Date(now).toISOString();
  const statements: D1PreparedStatement[] = [];
  const messages: TaskMessage[] = [];
  if (wanted.size) {
    const keys = [...wanted.keys()];
    const existing = new Map(
      (
        await db
          .prepare(
            "SELECT ticker, task, due_at, first_requested_at, cause_id FROM pipeline_due WHERE ticker || char(0) || task IN (SELECT value FROM json_each(?))",
          )
          .bind(JSON.stringify(keys))
          .all<DueRow>()
      ).results.map((row) => [`${row.ticker}\u0000${row.task}`, row]),
    );
    for (const [key, target] of wanted) {
      if (target.parked) {
        statements.push(
          db
            .prepare(
              `INSERT INTO pipeline_due (ticker, task, due_at, first_requested_at, cause_id, held_at)
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (ticker, task) DO NOTHING`,
            )
            .bind(target.ticker, target.task, at, at, target.causeId, at),
        );
        continue;
      }
      const paused = pauses.pausedAt(target.ticker);
      const { dueAt, first } = nextDue(target.task, paused && !target.heldSince ? undefined : existing.get(key), now);
      statements.push(
        db
          .prepare(
            `INSERT INTO pipeline_due (ticker, task, due_at, first_requested_at, cause_id)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (ticker, task) DO UPDATE SET
               due_at = excluded.due_at,
               first_requested_at = excluded.first_requested_at,
               cause_id = excluded.cause_id,
               held_at = NULL`,
          )
          .bind(target.ticker, target.task, dueAt, target.heldSince ?? first, target.causeId),
      );
      messages.push({
        v: 1,
        kind: "task",
        id: crypto.randomUUID(),
        causeId: target.causeId,
        task: target.task,
        ticker: target.ticker,
        dueAt,
      });
    }
  }
  statements.push(...revisionStatements(db, events));
  for (const event of events) {
    if (event.type === "research.published" && event.ticker !== "*") {
      const feature: Feature = event.detail?.skillId === "business" ? "tree" : (event.detail?.skillId === "expectations" || event.detail?.skillId === "valuation") ? "valuation" : "filings";
      const detail = ["research.published", event.detail?.skillId, event.detail?.accession].filter(Boolean).join(" · ");
      statements.push(...noteAdminMessageStatements(db, event.ticker, feature, "succeeded", detail, at));
    }
  }
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  if (messages.length && !env.PIPELINE_TASKS) throw new Error("PIPELINE_TASKS binding is not configured");
  for (let i = 0; i < messages.length; i += 100) {
    await env.PIPELINE_TASKS!.sendBatch(
      messages.slice(i, i + 100).map((body) => ({
        body,
        contentType: "json" as const,
        delaySeconds: delaySeconds(body.dueAt, now),
      })),
    );
  }
  return { events: events.length, runs: messages.length };
}
