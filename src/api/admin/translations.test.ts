import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { routeEvents } from "../../pipeline/router.ts";
import type { EventMessage, TaskMessage } from "../../pipeline/messages.ts";
import { executeTranslateWorkflow } from "../../pipeline/translation/translate.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { handleAiRunsAdminRequest } from "./ai-runs.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";

test("translation preference and explicit retry are isolated through the Admin gateway", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE publication_revisions (ticker TEXT, resource TEXT, revision TEXT, PRIMARY KEY(ticker, resource));
    INSERT INTO publication_revisions VALUES ('ORCL','filings','old');
    CREATE TABLE pipeline_due (ticker TEXT, task TEXT, due_at TEXT, first_requested_at TEXT, cause_id TEXT, held_at TEXT, PRIMARY KEY(ticker, task));
    INSERT INTO pipeline_due VALUES ('ORCL','filing-material','held','held','old','held');
    CREATE TABLE analysis_artifacts (ticker TEXT, artifact_id TEXT, published_version INTEGER, published_hash TEXT, kind TEXT, published_at TEXT);
    CREATE TABLE analysis_artifact_translations (artifact_id TEXT, source_version INTEGER, source_hash TEXT, locale TEXT, status TEXT, error TEXT, updated_at TEXT);
    CREATE TABLE scheduled_analysis_setting (id TEXT, enabled INTEGER, updated_at TEXT);
    INSERT INTO scheduled_analysis_setting VALUES ('global',0,'paused');
    CREATE TABLE scheduled_analysis_company (ticker TEXT, enabled INTEGER, updated_at TEXT);
    CREATE TABLE scheduled_translation_company (ticker TEXT PRIMARY KEY, enabled INTEGER, updated_at TEXT);
    CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT);
    INSERT INTO sec_cache VALUES ('translate:stalled:v1:ORCL','{}','before');
    CREATE TABLE i18n_strings (source_sha256 TEXT, text TEXT, status TEXT, version TEXT, problems TEXT, locale TEXT);
    CREATE TABLE pipeline_outbox (id TEXT PRIMARY KEY, type TEXT, ticker TEXT, cik TEXT, task TEXT, detail TEXT, cause_id TEXT, created_at TEXT);
  `);
  const db = {
    prepare(query: string) {
      let binds: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { binds = values; return this; },
        async all() { return { results: sql.prepare(query).all(...binds) }; },
        async first() { return sql.prepare(query).get(...binds) ?? null; },
        async run() { return this.execute(); },
        execute() { return { meta: { changes: Number(sql.prepare(query).run(...binds).changes) } }; },
      };
    },
    async batch(statements: { execute(): unknown }[]) {
      sql.exec("BEGIN");
      try {
        const result = statements.map(statement => statement.execute());
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const env = { DB: db, REPORT_ADMIN_PASSWORD: "test-admin-password", TRANSLATION_ENABLED: "false" } as unknown as AnalysisEnv;
  const url = "https://spontra.test/api/admin/ai/companies/ORCL/translations";
  const post = (path: string, body: unknown, runtime = env) => handleAdminGatewayRequest(new Request(url + path, {
    method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify(body),
  }), runtime, handleAiRunsAdminRequest);
  const requestId = "fa23fbaa-3c4d-4324-a781-98a30233b1a2";
  const pref = await post("/preference", { automatic: true });
  assert.equal(pref.status, 200);
  assert.deepEqual(await pref.json(), { automatic: true, scheduled: true });
  assert.equal(sql.prepare("SELECT enabled FROM scheduled_analysis_setting").get()?.enabled, 0);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sec_cache").get()?.n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM pipeline_outbox").get()?.n, 0);
  assert.equal((await post("/runs", { requestId, automatic: true })).status, 400);
  assert.equal((await post("/runs", { requestId })).status, 503);

  const events: { body: EventMessage }[] = [];
  const jobs: { body: TaskMessage }[] = [];
  const runtime = { ...env, TRANSLATION_ENABLED: "true", DEEPSEEK_API_KEY: "test-key",
    TRANSLATE_WORKFLOW: {}, PIPELINE_TASKS: { sendBatch: async (batch: typeof jobs) => { jobs.push(...batch); } }, PIPELINE_EVENTS: { sendBatch: async (batch: typeof events) => { events.push(...batch); } } } as unknown as AnalysisEnv;
  const inherited = await post("/preference", { automatic: null });
  assert.deepEqual(await inherited.json(), { automatic: null, scheduled: false });
  assert.equal(events.length, 0);
  const started = await post("/runs", { requestId }, runtime);
  assert.equal(started.status, 202, await started.clone().text());
  assert.deepEqual(await started.json(), { requestId, status: "queued", reused: false });
  sql.exec("INSERT INTO sec_cache VALUES ('translate:stalled:v1:ORCL','{}','after')");
  const retried = await post("/runs", { requestId }, runtime);
  assert.equal(retried.status, 202);
  assert.deepEqual(await retried.json(), { requestId, status: "queued", reused: true });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.body.type, "translation.requested");
  const now = Date.now();
  assert.deepEqual(await routeEvents(runtime, events.map(event => event.body), now), { events: 1, runs: 1 });
  assert.equal(jobs[0]?.body.task, "translate");
  assert.equal(sql.prepare("SELECT held_at FROM pipeline_due WHERE task = 'translate'").get()?.held_at, null);
  assert.equal(sql.prepare("SELECT held_at FROM pipeline_due WHERE task = 'filing-material'").get()?.held_at, "held");
  assert.equal(sql.prepare("SELECT revision FROM publication_revisions").get()?.revision, "old");
  const duplicate = jobs[0]?.body.dueAt;
  await routeEvents(runtime, events.map(event => event.body), now + 30_000);
  assert.equal(jobs[1]?.body.dueAt, duplicate);
  assert.equal(sql.prepare("SELECT fetched_at FROM sec_cache WHERE cache_key = 'translate:stalled:v1:ORCL'").get()?.fetched_at, "after");
  const instant = { do: async <T>(_name: string, callback: () => Promise<T>) => callback() };
  const noModel = async () => { throw new Error("Unexpected model call for an empty fixture"); };
  const manual = await executeTranslateWorkflow({ ticker: "ORCL", fingerprint: "", manualRequestId: requestId }, instant, runtime, "manual", noModel);
  assert.equal(manual.status, "ready");
  const scheduled = await executeTranslateWorkflow({ ticker: "ORCL", fingerprint: "" }, instant, runtime, "automatic", noModel);
  assert.equal(scheduled.status, "paused");
  const unapproved = await executeTranslateWorkflow({ ticker: "ORCL", fingerprint: "", manualRequestId: crypto.randomUUID() }, instant, runtime, "unapproved", noModel);
  assert.equal(unapproved.status, "paused");
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM scheduled_translation_company").get()?.n, 0);
  sql.close();
});
