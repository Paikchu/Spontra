import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { featureRuns } from "./business-map.ts";

test("business status follows only the direct guide queue", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY,payload TEXT,fetched_at TEXT);
    CREATE TABLE pipeline_due(ticker TEXT,task TEXT,due_at TEXT,held_at TEXT,first_requested_at TEXT);
    CREATE TABLE sec_analysis_jobs(ticker TEXT,status TEXT,current_stage TEXT,created_at TEXT,updated_at TEXT);
  `);
  const db = { prepare: (query: string) => ({ bind: (...args: SQLInputValue[]) => ({
    all: async () => ({results:sql.prepare(query).all(...args)}),
    first: async () => sql.prepare(query).get(...args) ?? null,
  }) }) } as unknown as D1Database;
  const now = Date.parse("2026-12-16T02:00:00Z");
  const at = (seconds:number) => new Date(now + seconds*1000).toISOString();
  const work = async () => (await featureRuns(db,now)).get("tree:TEST");
  const schedule = (task: string) => sql.prepare("INSERT INTO pipeline_due VALUES (?,?,?,NULL,?)")
    .run("TEST", task, at(600), at(-500));
  schedule("business-guide");
  assert.equal((await work())?.state, "queued");
  sql.prepare("UPDATE pipeline_due SET held_at=?").run(at(-1));
  assert.equal(await work(),undefined);
});
