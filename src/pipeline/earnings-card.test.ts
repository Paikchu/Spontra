import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { earningsCards, listPublishedResearch, publishMarkdownReport, readPublishedResearch, scorePublishedEarnings } from "../agents/research/index.ts";
import { getPublicFilingDetail, getPublicFilingDigests } from "../interface/services/company/earnings.ts";
import type { AnalysisEnv } from "../operations.ts";
import { handlePipelineQueue } from "./consumer.ts";
import { EVENTS_QUEUE_NAME, readEventMessage } from "./messages.ts";
import { migratedDatabase } from "./migrated-database.test-fixture.ts";

const ticker = "TEST";
const accession = "0000000011-26-000001";
const subjectKey = "earnings:" + ticker + ":" + accession;
const body = "# 季度分析\n\n订单同比增长 32%。\n经营现金流同比下降 18%，主要由于回款放缓。\n\n" + "以下为本期披露的变动原因。".repeat(28);
const grade = { direction: "down", strength: 2 };
const highlights = [
  { signal: "negative", text: "经营现金流同比下降 18%", sourceLines: [4] },
  { signal: "positive", text: "订单同比增长 32%", sourceLines: [3] },
  { signal: "risk", text: "回款放缓", sourceLines: [4] },
];
const card = { overallSignal: grade, highlights };
const points = highlights.map(({ signal, text }) => ({ signal, text }));
const layers = { map: true, filings: true, tree: false, valuation: false };

async function setup(t: TestContext, form = "10-Q") {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = migratedDatabase(sql);
  const objects = new Map<string, string>();
  const env = {
    DB: db, DEEPSEEK_API_KEY: "fixture", SEC_REASONING_MODEL: "deepseek-flash",
    SEC_FILINGS: {
      put: async (key: string, content: string) => objects.set(key, content),
      get: async (key: string) => ({ text: async () => objects.get(key) }),
    },
  } as unknown as AnalysisEnv;
  sql.prepare(`INSERT INTO sec_filings(filing_id,ticker,accession_number,cik,form,filing_date,report_date,document_url,index_url)
    VALUES(?,?,?,'0000000011',?,'2026-10-30','2026-09-30','https://example.org/report','https://example.org')`)
    .run(accession, ticker, accession, form);
  async function publish(runId: string, rawMarkdown: string) {
    sql.prepare(`INSERT INTO research_runs(run_id,skill_id,skill_version,trigger_mode,subject_key,ticker,objective,status,created_at,updated_at)
      VALUES (?,'earnings',1,'admin',?,?,'test','completed','now','now')`).run(runId, subjectKey, ticker);
    const result = await publishMarkdownReport(env, {
      skillId: "earnings", ticker, subjectKey, accessionNumber: accession, runId, rawMarkdown, dataAsOf: "2026-10-30",
    });
    assert.ok(result.ok);
    return result.publication;
  }
  const { publicationId, contentSha256 } = await publish("r1", body);
  const target = { ticker, publicationId, contentSha256 };
  const revision = () => sql.prepare("SELECT revision FROM publication_revisions WHERE ticker=? AND resource='filings'").get(ticker)?.revision;
  const snapshot = () => ({
    publications: sql.prepare("SELECT * FROM research_publications").all(),
    current: sql.prepare("SELECT * FROM research_current_publications").all(),
    runs: sql.prepare("SELECT * FROM research_runs").all(),
    events: sql.prepare("SELECT * FROM pipeline_outbox").all(),
    files: [...objects],
  });
  return { sql, db, env, target, publish, snapshot, revision, objects };
}

test("a separate scoring request follows the earnings edition without altering reports, runs, publication events or other revisions", async t => {
  const { db, env, target, snapshot, revision, publish, sql } = await setup(t, "10-K");
  const before = snapshot();
  assert.equal(before.events.filter(e => e.type === "research.published").length, 1);
  const event = before.events.find(e => e.type === "earnings.card.requested")!;
  assert.deepEqual({ ticker: event.ticker, ...JSON.parse(String(event.detail)) }, target);
  const original = (await getPublicFilingDigests(db, ticker, null, layers))?.filings[0];
  assert.ok(original?.publicationId);
  assert.equal(original.overallSignal, undefined);
  const result = await scorePublishedEarnings(env, target, async (_env, _fetcher, _stage, prompt, input, model, _time, options) => {
    assert.match(prompt, /七档/);
    assert.match(JSON.stringify(input), /订单同比增长/);
    assert.equal(model, "deepseek-flash");
    assert.equal(options?.runId, "card:" + target.publicationId);
    assert.equal(options?.kind, "research-earnings-card");
    return card;
  });
  assert.equal(result, "scored");
  assert.deepEqual(snapshot(), before);
  const after = revision();
  assert.ok(after);
  assert.deepEqual(sql.prepare("SELECT resource FROM publication_revisions WHERE ticker=?").all(ticker).map(r => r.resource), ["filings"]);
  assert.equal(await scorePublishedEarnings(env, target, async () => assert.fail("duplicate inference")), "skipped");
  assert.equal(revision(), after);
  const digests = await getPublicFilingDigests(db, ticker, null, layers);
  const detail = await getPublicFilingDetail(db, ticker, accession, layers);
  for (const filing of [digests?.filings[0], detail?.filing]) {
    assert.deepEqual(filing?.overallSignal, grade);
    assert.deepEqual(filing?.highlights, points);
    assert.equal(filing?.publicationId, target.publicationId);
    assert.equal(filing?.reportVersion, "v1");
  }
  const hidden = await getPublicFilingDigests(db, ticker, null, { ...layers, filings: false });
  assert.equal(hidden?.filings[0]?.highlights, undefined);
  const article = await readPublishedResearch(env, target.publicationId);
  assert.equal(article?.bodyMarkdown, body);
  assert.deepEqual(article?.reportCard, { overallSignal: grade, highlights: points });
  assert.deepEqual((await listPublishedResearch(db, { ticker }))[0]?.reportCard, article?.reportCard);

  const next = await publish("r2", body + "修订。");
  assert.equal((await readPublishedResearch(env, next.publicationId))?.reportCard, undefined);
  assert.equal((await getPublicFilingDetail(db, ticker, accession, layers))?.filing.highlights, undefined);
  assert.deepEqual((await readPublishedResearch(env, next.publicationId, 1))?.reportCard, article?.reportCard);
});

test("a changed body, mismatched request, or non-earnings 8-K cannot be scored", async t => {
  const { env, target, objects, revision } = await setup(t);
  const noCall = async () => assert.fail("must not call the model");
  assert.equal(await scorePublishedEarnings(env, { ...target, ticker: "OTHER" }, noCall), "skipped");
  assert.equal(await scorePublishedEarnings(env, { ...target, contentSha256: "a".repeat(64) }, noCall), "skipped");
  const other = await setup(t, "8-K");
  assert.equal(await scorePublishedEarnings(other.env, other.target, noCall), "skipped");
  const key = [...objects.keys()][0]!;
  objects.set(key, "wrong version");
  await assert.rejects(scorePublishedEarnings(env, target, noCall), /changed/);
  assert.equal(revision(), undefined);
  objects.set(key, body);
  assert.equal(await scorePublishedEarnings(env, target, async () => card), "scored");
});

test("concurrent delivery is claimed once and a superseding edition wins the final check", async t => {
  const { env, db, target, publish, revision } = await setup(t);
  const result = await scorePublishedEarnings(env, target, async () => {
    assert.equal(await scorePublishedEarnings(env, target, async () => assert.fail("duplicate")), "busy");
    await publish("r2", body + "新版");
    return card;
  });
  assert.equal(result, "superseded");
  assert.equal(revision(), undefined);
  assert.equal((await earningsCards(db, [target.publicationId])).size, 0);
  assert.equal(await scorePublishedEarnings(env, target, async () => assert.fail("obsolete")), "skipped");
});

test("bad data gets one correction, never a made-up neutral grade, and a later explicit retry can recover", async t => {
  const { db, env, target, revision, snapshot } = await setup(t);
  const original = snapshot();
  let calls = 0;
  assert.equal(await scorePublishedEarnings(env, target, async (...args) => {
    if (++calls === 2) assert.match(JSON.stringify(args[4]), /correction/);
    return { ...card, overallSignal: { direction: "up", strength: 5 } };
  }), "invalid");
  assert.equal(calls, 2);
  assert.equal(revision(), undefined);
  assert.equal((await earningsCards(db, [target.publicationId])).size, 0);
  assert.equal(await scorePublishedEarnings(env, target, async () => ({ overallSignal: null, highlights })), "scored");
  assert.deepEqual((await earningsCards(db, [target.publicationId])).get(target.publicationId), { overallSignal: null, highlights: points });
  assert.deepEqual(snapshot(), original);
});

test("backfill only targets the pinned current edition and the queue scores without another publication, notification or valuation", async t => {
  const { sql, env, target, snapshot, publish } = await setup(t);
  const latest = await publish("r2", body + "新版");
  const enqueue = sql.prepare(readFileSync("scripts/backfill-earnings-cards.sql", "utf8"));
  const manifest = JSON.stringify([target, latest, latest]);
  assert.equal(enqueue.all(manifest).length, 0); // original request has not left the outbox
  sql.exec("DELETE FROM pipeline_outbox; INSERT INTO pipeline_versions VALUES ('tasks','{}','2099-01-01','now')");
  assert.equal(enqueue.all(JSON.stringify([target, { ...latest, contentSha256: target.contentSha256 }])).length, 0);
  assert.equal(enqueue.all(manifest).length, 1);
  assert.equal(enqueue.all(manifest).length, 0);
  const row = sql.prepare("SELECT * FROM pipeline_outbox").get()!;
  const event = { ...row, v: 1, kind: "event", detail: JSON.parse(String(row.detail)) };
  assert.equal(readEventMessage(event)?.type, "earnings.card.requested");
  for (const bad of ["*", "", null, { ...event.detail, contentSha256: "wrong" }]) {
    assert.equal(readEventMessage({ ...event, detail: bad }), null);
  }
  sql.exec("DELETE FROM pipeline_outbox");
  const before = snapshot();
  const responses: string[] = [];
  const batch = {
    queue: EVENTS_QUEUE_NAME, messages: [{
      body: event, attempts: 1, ack: () => responses.push("ack"), retry: () => responses.push("retry"),
    }],
  } as unknown as MessageBatch<unknown>;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    calls++;
    const wire = JSON.parse(String(init.body));
    assert.match(wire.messages[1].content, /新版/);
    const data = { id: "test", model: "deepseek-flash", object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: JSON.stringify(card) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 552, completion_tokens: 114 } };
    return new Response("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  await handlePipelineQueue(batch, env);
  await handlePipelineQueue(batch, env);
  assert.deepEqual(responses, ["ack", "ack"]);
  assert.equal(calls, 1);
  assert.equal(enqueue.all(manifest).length, 0);
  assert.deepEqual(snapshot(), before);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM pipeline_due").get()?.n, 0);
  const usage = sql.prepare("SELECT * FROM ai_usage WHERE kind='research-earnings-card'").all();
  assert.equal(usage.length, 1);
  assert.equal(usage[0]?.run_id, "card:" + latest.publicationId);
  assert.equal(usage[0]?.input_tokens, 552);
  assert.equal(usage[0]?.output_tokens, 114);
});

test("a stale claim is recoverable and an expired scorer cannot clobber the winner", async t => {
  const { env, sql, target, revision, db } = await setup(t);
  const late = await scorePublishedEarnings(env, target, async () => {
    sql.exec("UPDATE research_earnings_cards SET claimed_at='2001-01-01T00:00:00.000Z'");
    assert.equal(await scorePublishedEarnings(env, target, async () => card), "scored");
    return { ...card, overallSignal: null };
  });
  assert.equal(late, "superseded");
  assert.ok(revision());
  assert.deepEqual((await earningsCards(db, [target.publicationId])).get(target.publicationId)?.overallSignal, grade);
  assert.equal(sql.prepare("SELECT attempts FROM research_earnings_cards").get()?.attempts, 2);
});

test("queue failure retries only the scoring message while other events are acknowledged", async t => {
  const { sql, env, target, objects, revision } = await setup(t);
  sql.exec("DELETE FROM pipeline_outbox; INSERT INTO pipeline_versions VALUES ('tasks','{}','2099-01-01','now')");
  objects.clear();
  const responses: string[] = [];
  const message = (type: string, detail: unknown) => ({
    body: { v: 1, kind: "event", id: type, type, ticker, at: new Date().toISOString(), task: null, detail },
    attempts: 1, ack: () => responses.push(type + ":ack"), retry: () => responses.push(type + ":retry"),
  });
  const batch = { queue: EVENTS_QUEUE_NAME, messages: [
    message("events.published", null), message("earnings.card.requested", target),
  ] } as unknown as MessageBatch<unknown>;
  await handlePipelineQueue(batch, env);
  assert.deepEqual(responses, ["events.published:ack", "earnings.card.requested:retry"]);
  assert.equal(revision(), undefined);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_due").get()?.n, 0);
});

test("a numeric correction gives the scorer its actual rejected draft and all unsupported figures", async t => {
  const { env, target, db } = await setup(t);
  let attempts = 0;
  const rejected = {
    ...card, highlights: [
      { ...highlights[0], text: "经营现金流同比下降78%" },
      { ...highlights[1], text: "新增订单同比增长53%" },
    ],
  };
  const result = await scorePublishedEarnings(env, target, async (...args) => {
    if (++attempts === 1) return rejected;
    const { correction } = args[4] as { correction: { issue: string; draft: unknown } };
    assert.deepEqual(correction.draft, rejected);
    assert.match(correction.issue, /78%.*53%/);
    return card;
  });
  assert.equal(result, "scored");
  assert.equal(attempts, 2);
  assert.deepEqual((await earningsCards(db, [target.publicationId])).get(target.publicationId)?.highlights, points);
});

test("after one correction only a balanced, fully cited subset with the leading finding may be shown", async t => {
  const { env, target, db } = await setup(t);
  const revised = { ...card, highlights: [...highlights, { signal: "risk", text: "成本增加 99%", sourceLines: [3] }] };
  let calls = 0;
  assert.equal(await scorePublishedEarnings(env, target, async () => {
    calls++;
    return revised;
  }), "scored");
  assert.equal(calls, 2);
  assert.deepEqual((await earningsCards(db, [target.publicationId])).get(target.publicationId)?.highlights, points);
});
