import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { featureRuns } from "./business-map.ts";

test("a manual publication satisfies only the old retry with the same input, preserving other scheduled work", async t => {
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
  const save = (key:string,value:unknown,date:string) =>
    sql.prepare("INSERT OR REPLACE INTO sec_cache VALUES (?,?,?)").run(key,JSON.stringify(value),date);
  for (const kind of ["tree","explainer"]) {
    sql.prepare("INSERT INTO pipeline_due VALUES (?,?,?,NULL,?)").run("TEST",kind,at(600),at(-500));
    save("pipeline:workflow-failed:"+kind+":TEST",{instanceId:"old",failure:"interrupted",attempts:3,retryAt:at(600),fingerprint:kind},at(-500));
    save("ai-run:v1:"+kind+":TEST:old",{ticker:"TEST",runId:"old",kind,trigger:"schedule",status:"failed",startedAt:at(-800),updatedAt:at(-600)},at(-600));
    save("business-"+kind+":v1:TEST",{fingerprint:kind},at(-190));
  }
  assert.equal((await work())?.retries?.length,2);
  const manual = (kind:string,status:string) => save("ai-run:v1:"+kind+":TEST:new",
    {ticker:"TEST",kind,runId:"new",trigger:"manual",status,startedAt:at(-200),updatedAt:at(-10),log:[]},at(-10));
  manual("tree","running");
  assert.equal((await work())?.state,"running");
  manual("tree","succeeded");
  assert.deepEqual((await work())?.retries?.map(x=>x.task),["explainer"]);
  manual("explainer","succeeded");
  assert.equal(await work(),undefined);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_due").get()?.n,2);
  save("business-tree:v1:TEST",{fingerprint:"different"},at(-190));
  assert.equal((await work())?.state,"queued");
  save("business-tree:v1:TEST",{fingerprint:"tree"},at(-550));
  assert.equal((await work())?.state,"queued");
  save("business-tree:v1:TEST",{fingerprint:"tree"},at(-190));
  sql.prepare("UPDATE pipeline_due SET due_at=? WHERE task='tree'").run(at(1800));
  assert.equal((await work())?.state,"queued");
  sql.prepare("UPDATE pipeline_due SET held_at=? WHERE task='tree'").run(at(-1));
  assert.equal(await work(),undefined);
});
