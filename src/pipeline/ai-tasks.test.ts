import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { AnalysisEnv } from "../operations.ts";
import { AI_TASKS, unsettledValuationBelow } from "./ai-tasks.ts";
import { SUBSCRIPTIONS } from "./registry.ts";

test("Company Facts catch-up leaves business and valuation tasks runnable while core statement work still holds them", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE pipeline_due(ticker TEXT, task TEXT, due_at TEXT, first_requested_at TEXT, held_at TEXT);
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT);
  `);
  const now = new Date();
  const schedule = (task: string, minutes: number) => {
    sql.prepare("INSERT INTO pipeline_due VALUES (?,?,?,?,NULL)")
      .run("ORCL", task, new Date(now.getTime() + minutes * 60_000).toISOString(), now.toISOString());
  };
  const DB = {
    prepare(query: string) {
      return { bind: (...args: SQLInputValue[]) => ({
        all: async () => ({ results: sql.prepare(query).all(...args) }),
        first: async () => sql.prepare(query).get(...args) ?? null,
      }) };
    },
  };
  const workflow = { get: async () => ({ status: async () => ({ status: "running" }) }) };
  const env = { DB, DEEPSEEK_API_KEY: "test", BUSINESS_TREE_WORKFLOW: workflow, BUSINESS_EXPLAINER_WORKFLOW: workflow } as unknown as AnalysisEnv;
  const context = { causeId: "test", now, trigger: null };
  schedule("fundamentals", 360);
  assert.deepEqual(await unsettledValuationBelow(env, "ORCL", now), []);
  for (const task of ["explainer", "tree"] as const) {
    sql.prepare("INSERT INTO sec_cache VALUES (?,?,?)").run(`pipeline:workflow:${task}:ORCL`, JSON.stringify({ instanceId: task, startedAt: now }), now.toISOString());
    const result = await AI_TASKS[task].run(env, "ORCL", context);
    assert.deepEqual(result.detail, { instanceId: task, workflow: "running" });
  }
  schedule("tree", 1440);
  schedule("explainer", 60);
  schedule("business-guide", 5);
  assert.deepEqual(await unsettledValuationBelow(env, "ORCL", now), []);
  schedule("map-derive", 1);
  for (const task of ["explainer", "tree", "valuation"] as const) {
    const result = await AI_TASKS[task].run(env, "ORCL", context);
    assert.deepEqual(result.detail, { waiting: "lower layers", tasks: ["map-derive"] });
  }
  sql.prepare("UPDATE pipeline_due SET held_at=?").run(now.toISOString());
  assert.deepEqual(await unsettledValuationBelow(env, "ORCL", now), []);
  assert.ok(!SUBSCRIPTIONS["tree.published"]?.some(s => s.task === "valuation"));
  const refresh = SUBSCRIPTIONS["fundamentals.updated"] ?? [];
  assert.ok(refresh.some(s => s.task === "extract"));
  assert.ok(refresh.some(s => s.task === "valuation"));
});
