// Real ResearchAgent, SQL transactions, model review, versioned R2 and recovery paths.
// Only the model responses and the frozen issuer are simulated. No production bindings.
import { bundle, sandbox, Response } from "../business-benchmark/build.mjs";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { handlePublicGatewayRequest } from "../../src/interface/http/public-gateway.ts";
import { presentValuation } from "../../src/agents/research/skills/valuation/view.ts";
import { refreshValuationData, valuationTask } from "../../src/pipeline/valuation.ts";
import { routeEvents } from "../../src/pipeline/router.ts";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { sampleInputs, businessBody } from "../../src/agents/research/skills/valuation/test-fixture.ts";
import { readPublishedResearch } from "../../src/agents/research/store/publications.ts";
import { checkLabels } from "../../src/agents/research/skills/valuation/model.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../src/foundation/sec-archive/sec-sources.ts";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const ticker = "DEMO",
  model = "offline/fake",
  now = new Date();
const monthEnd = (offset) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 0)).toISOString().slice(0, 10);
const date = monthEnd(0),
  asOf = new Date(+now - 2 * 86400000).toISOString().slice(0, 10);
const { proposal, basis } = sampleInputs(date, now.toISOString().slice(0, 10));
const driverData = { ...basis.business.drivers, reportSha256: hash(businessBody), dataAsOf: asOf };
const quarter = (index) => {
  const id = "0000000042-26-00000" + index;
  const url = secArchiveDocumentUrl(secArchiveRoot(42, id), "test.htm");
  const periodEnd = monthEnd(-3 * index);
  const periodStart = new Date(Date.parse(monthEnd(-3 * (index + 1))) + 86400000).toISOString().slice(0, 10);
  const fact = (concept, value) => ({
    value: String(value),
    basis: "reported",
    definition: concept,
    comparabilityKey: concept,
    sourceIds: [id],
    lineage: [
      {
        accession: id,
        url,
        concept,
        contextId: periodEnd,
        periodStart,
        periodEnd,
        dimensions: {},
        parserVersion: "test",
      },
    ],
  });
  const values = {
    revenue: 250,
    cost: 150,
    gross: 100,
    operatingExpenses: 40,
    operating: 60,
    other: -5,
    pretax: 55,
    tax: 11,
    net: 44,
  };
  return {
    id: periodEnd,
    label: periodEnd,
    incomeModel: "standard",
    periodType: "3M",
    periodStart,
    periodEnd,
    currency: "USD",
    scale: 1,
    reportedAt: periodEnd,
    basisLabel: "quarter",
    sources: [{ id, title: "SEC filing", url, publishedAt: periodEnd }],
    figures: Object.fromEntries(Object.entries(values).map(([name, n]) => [name, fact(name, n)])),
    segmentsComplete: true,
    segments: [
      {
        id: "test",
        name: "Service",
        revenue: fact("revenue", 250),
        sourceIds: [id],
        description: "",
        products: [],
        customers: null,
        monetization: null,
        disclosure: "",
      },
    ],
  };
};
const quarters = [0, 1, 2, 3].map(quarter);
const flow = { ticker, schemaVersion: "business-flow.v1", fetchedAt: date, quarters: quarters.slice(0, 2) };
const capital = {
  ticker,
  quarters: [
    {
      periodEnd: date,
      balanceSheet: {
        asOf: date,
        currency: "USD",
        source: {
          accession: quarters[0].sources[0].id,
          url: quarters[0].sources[0].url,
          filedAt: date,
          form: "10-Q",
        },
        assets: [{ label: "Cash", concept: "cash", value: "60", group: "cash" }],
        liabilities: [{ label: "Borrowings", concept: "debt", value: "150", group: "debt" }],
        equity: [
          { label: "Common shares outstanding", concept: "shares", value: "100", group: "paidIn" },
          { label: "Diluted weighted shares", concept: "diluted", value: "110", group: "paidIn" },
        ],
      },
    },
  ],
};
const derived = {
  ticker,
  builtAt: date,
  flowKey: JSON.stringify([ticker, date, flow.quarters.map((q) => q.periodEnd)]),
  reports: { ...flow, quarters },
  capital,
};
const plan = {
  summary: "评估未来经营参数与情景",
  items: [1, 2, 3, 4].map((i) => ({ id: "q" + i, goal: "核实经营假设" + i })),
};
let mode = "publish",
  writes = 0,
  reviews = 0,
  total = 0;
const blocked = [];
const sse = (delta, finish) =>
  new Response(
    [
      { delta: { role: "assistant" }, finish_reason: null },
      { delta, finish_reason: null },
      { delta: {}, finish_reason: finish },
    ]
      .map(
        (c, j) =>
          "data: " +
          JSON.stringify({
            id: "chatcmpl-" + total,
            object: "chat.completion.chunk",
            model,
            created: Math.floor(Date.now() / 1000),
            choices: [{ index: 0, ...c }],
            ...(j === 2 ? { usage: { prompt_tokens: 200, completion_tokens: 120, total_tokens: 320 } } : {}),
          }) +
          "\n\n",
      )
      .join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );
const { mf, db, rpc } = await sandbox(await bundle(), model, { ticker, name: "Example", asOf }, async (req) => {
  if (!req.url.includes("/chat/completions")) {
    blocked.push(req.url);
    return new Response("blocked", { status: 403 });
  }
  if (++total > 50) return new Response("overlimit", { status: 400 });
  const b = await req.json(),
    messages = JSON.stringify(b.messages);
  if (b.tools?.length) {
    if (mode === "toolFailure") {
      writes++;
      return sse(
        {
          tool_calls: [
            {
              index: 0,
              id: "call_" + total,
              type: "function",
              function: {
                name: "exec",
                arguments: JSON.stringify({
                  code: "export default async function () { throw Error('fixture-" + total + "') }",
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
    }
    if (!writes++ || (mode === "repair" && [3, 5].includes(writes))) {
      const input = structuredClone(proposal);
      if (mode === "repair" && writes === 3) input.shares[0].amount = 500;
      if (mode === "repair" && writes === 3) assert.match(messages, /完整估值对象/);
      if (mode !== "publish") input.base.growth = 0.07;
      input.analysis = (mode === "publish" ? ["cashFlow"] : ["margin", "discount"]).map((id) => ({
        id,
        driver: 1,
        reason:
          id === "margin"
            ? "续约折扣可能抵消客户增长。"
            : id === "discount"
              ? "续约影响现金流持续时间，估值对远期折现敏感。"
              : "订阅扩张是否转为可支配的经营现金。",
      }));
      return sse(
        {
          tool_calls: [
            {
              index: 0,
              id: "call_" + total,
              type: "function",
              function: {
                name: "write",
                arguments: JSON.stringify({
                  path: "/workspace/out/valuation.json",
                  content: JSON.stringify(mode === "repair" && writes === 1 ? input.analysis : input),
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
    }
    return sse({ content: "已完成。" }, "stop");
  }
  if (messages.includes("独立估值审查员")) {
    reviews++;
    assert.match(
      messages,
      mode === "publish" ? /企业自由现金流.*期|企业自由现金流.*基准预测/ : /营业利润率与每股估值/,
    );
    if (mode === "conflict") await db.prepare("UPDATE financial_complete_current SET version_id='superseded'").run();
    const checks = checkLabels.map((key) => ({
      key,
      pass: mode !== "reject" || key !== "capital",
      reason: "核对后确认对应口径",
    }));
    return sse({ content: JSON.stringify({ checks }) }, "stop");
  }
  return sse({ content: JSON.stringify(plan) }, "stop");
});
try {
  const bucket = await mf.getR2Bucket("SEC_FILINGS");
  const env = { DB: db, SEC_FILINGS: bucket, PUBLIC_READ_LIMIT: { limit: async () => ({ success: true }) } };
  const publicRead = async (suffix = "", method = "GET") =>
    handlePublicGatewayRequest(
      new Request("https://example.test/api/business/v2/companies/DEMO/valuation" + suffix, { method }),
      env,
    );
  const migration = (n) =>
    readFileSync("migrations/" + n + ".sql", "utf8")
      .replace(/^--.*$/gm, "")
      .trim();
  const [ddl, rest] = migration("0098_research_valuation").split("CREATE TRIGGER");
  const [trigger, extra] = rest.split("END;");
  const tables = (migration("0013_complete_financial_snapshots") + ";" + ddl + ";" + extra)
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await db.batch([...tables.map((sql) => db.prepare(sql)), db.prepare("CREATE TRIGGER" + trigger + "END;")]);
  const [editions, remove, guard] = migration("0102_earnings_filing_order").split(/;\s*(?=DROP TRIGGER|CREATE TRIGGER)/);
  await db.batch([db.prepare(editions), db.prepare(remove), db.prepare(guard)]);
  await db
    .prepare(
      "CREATE TABLE publication_revisions(ticker TEXT,resource TEXT,revision TEXT,PRIMARY KEY(ticker,resource))",
    )
    .run();
  const ddlExtras = [
    "CREATE TABLE financial_company_settings(ticker TEXT,enabled INTEGER)",
    "CREATE TABLE business_feature_settings(ticker TEXT,feature TEXT,generate INTEGER)",
    "CREATE TABLE ai_tool_settings(tool TEXT,provider_id TEXT,model TEXT,effort TEXT)",
    "CREATE TABLE scheduled_analysis_setting(id TEXT,enabled INTEGER,updated_at TEXT)",
    "CREATE TABLE scheduled_analysis_company(ticker TEXT,enabled INTEGER,updated_at TEXT)",
    "CREATE TABLE pipeline_due(ticker TEXT,task TEXT,due_at TEXT,first_requested_at TEXT,cause_id TEXT,held_at TEXT,PRIMARY KEY(ticker,task))",
    "INSERT INTO financial_company_settings VALUES ('DEMO',1)",
    "INSERT INTO business_feature_settings VALUES ('DEMO','valuation',1)",
  ];
  await db.batch(ddlExtras.map((q) => db.prepare(q)));
  async function seedBusiness(version) {
    const id = "pub_business_DEMO_" + version;
    const drivers = JSON.stringify(driverData),
      prefix = "local/" + id + "/" + hash(drivers);
    await bucket.put("local/" + id + ".md", businessBody);
    await bucket.put(prefix + "/valuation-drivers.json", drivers);
    await db
      .prepare("INSERT INTO research_publications VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(
        id,
        "business:DEMO",
        "business",
        ticker,
        null,
        version,
        "runB" + version,
        "运营数据",
        "摘要",
        JSON.stringify([{ index: 1, level: 2, title: "估值假设与验证信号", anchor: "a" }]),
        "local/" + id + ".md",
        prefix,
        hash(businessBody),
        asOf,
        asOf,
      )
      .run();
    await db
      .prepare("INSERT OR REPLACE INTO research_current_publications VALUES(?,?,?,?,?,?,?,?)")
      .bind("business:DEMO", "business", ticker, null, id, version, asOf, asOf)
      .run();
    return id;
  }
  await seedBusiness(1);
  await db
    .prepare("INSERT INTO financial_complete_versions VALUES('accounts1','0000000042','DEMO',1,?,?)")
    .bind(JSON.stringify(flow), date)
    .run();
  await db.prepare("INSERT INTO financial_complete_current VALUES ('0000000042','accounts1',1)").run();
  await db
    .prepare("INSERT INTO sec_cache VALUES('sec:map-derived:v1:DEMO',?,?)")
    .bind(JSON.stringify(derived), date)
    .run();
  const current = () => readPublishedResearch(env, "valuation:DEMO");
  const runCase = async (name, expected) => {
    mode = name;
    writes = 0;
    reviews = 0;
    const trigger = async () => {
      const result = await valuationTask.run(env, ticker, { ...context, now: new Date() }, (_env, input) =>
        rpc("start", input),
      );
      assert.equal(result.detail.reason, "业务假设已有新版本");
      const row = await db
        .prepare("SELECT run_id,trigger_mode,source_fingerprint FROM research_runs WHERE run_id=?")
        .bind(result.detail.runId)
        .first();
      assert.equal(row.trigger_mode, "auto");
      assert.equal(row.source_fingerprint.length, 64);
      return { run: { runId: row.run_id } };
    };
    const { run } =
      name === "repair"
        ? await trigger()
        : await rpc("start", { skillId: "valuation", ticker, triggerMode: "admin" });
    let row;
    for (let i = 0; i < 150; i++) {
      row = await db
        .prepare("SELECT status,error_message,model_calls,tokens_used FROM research_runs WHERE run_id=?")
        .bind(run.runId)
        .first();
      if (["completed", "failed", "cancelled"].includes(row.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    console.log(name, { ...row, reviews, writes });
    assert.equal(row.status, expected);
    assert.equal(reviews, name === "toolFailure" ? 0 : 1);
    return row;
  };
  assert.equal((await publicRead()).status, 404);
  assert.equal((await publicRead("", "POST")).status, 405);
  assert.equal((await publicRead("?generate=1")).status, 404);
  const context = { now, causeId: "test", trigger: null };
  assert.match((await valuationTask.run(env, ticker, context)).detail.skipped, /initial valuation/);
  await runCase("publish", "completed");
  const first = await current();
  assert.equal(first?.valuation?.basis.revenue, 1000);
  assert.equal(first?.versionNumber, 1);
  assert.match(first.bodyMarkdown, /五年财务预测/);
  assert.equal(first.valuation.attribution, null);
  const quoteTime = new Date(now.getTime() - 86400000);
  while ([0, 6].includes(quoteTime.getUTCDay()) || quoteTime.toISOString().slice(5, 10) === "12-25")
    quoteTime.setTime(+quoteTime - 86400000);
  const quoteDay = quoteTime.toISOString().slice(0, 10);
  const outgoing = async (url) => {
    assert.match(String(url), /^https:\/\/query1\.finance\.yahoo\.com\//);
    return globalThis.Response.json({
      chart: {
        result: [
          {
            // The prior UTC date can still be today in New York. Supply
            // the simulated session end so it is a verified close in both cases.
            meta: {
              symbol: ticker, currency: "USD", exchangeTimezoneName: "America/New_York",
              currentTradingPeriod: { regular: { end: Date.parse(quoteDay + "T21:00:00Z") / 1000 } },
            },
            timestamp: [Date.parse(quoteDay + "T17:00:00Z") / 1000],
            indicators: { quote: [{ close: [18.74] }] },
          },
        ],
      },
    });
  };
  assert.equal((await refreshValuationData(env, now, outgoing)).quotes, 1);
  assert.equal((await refreshValuationData(env, now, outgoing)).checked, 0);
  const publicFirst = await (await publicRead()).json();
  assert.equal(publicFirst.valuationView.quote.price, 18.74);
  assert.equal(publicFirst.valuationView.state, "ready");
  assert.equal(publicFirst.valuationView.comparison.unit, "percent");
  assert.deepEqual(
    publicFirst.valuationView.analysis.map((c) => c.id),
    ["cashFlow"],
  );
  assert.ok(!("valuation" in publicFirst), "raw assumptions and review evidence must remain private");
  assert.equal((await db.prepare("SELECT count(*) AS n FROM research_runs").first()).n, 1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM pipeline_outbox").first()).n, 1);
  assert.match((await runCase("reject", "failed")).error_message, /未解决的审查异议/);
  assert.equal((await current()).publicationId, first.publicationId);
  const failed = (await (await publicRead()).json()).valuationView;
  assert.equal(failed.state, "failed");
  assert.equal(failed.comparison, null);
  assert.ok(failed.scenarios.every((s) => s.relative === null && s.comparison === null));
  const updatedBusiness = await seedBusiness(2);
  await runCase("repair", "completed");
  assert.ok(writes >= 5);
  const second = await current();
  assert.equal(second.versionNumber, 2);
  assert.equal(second.valuation.basis.business.publicationId, updatedBusiness);
  assert.equal(second.valuation.attribution.previousId, first.publicationId);
  assert.equal(second.valuation.attribution.steps[0].label, "收入基数与增长");
  assert.equal((await readPublishedResearch(env, "valuation:DEMO", 1)).contentSha256, first.contentSha256);
  const oldPublic = await (await publicRead("?version=1")).json();
  const newPublic = await (await publicRead()).json();
  assert.equal(oldPublic.valuationView.state, "historical");
  assert.equal(newPublic.valuationView.state, "ready");
  assert.equal(newPublic.valuationView.previousPublishedAt, first.publishedAt);
  assert.deepEqual(
    oldPublic.valuationView.analysis.map((c) => c.id),
    ["cashFlow"],
  );
  assert.deepEqual(
    newPublic.valuationView.analysis.map((c) => c.id),
    ["margin", "discount"],
  );
  assert.match(newPublic.bodyMarkdown, /营业利润率与每股估值/);
  assert.ok(Math.abs(newPublic.valuationView.analysis[0].parity.value - 0.202365) < 0.0001);
  assert.ok(newPublic.valuationView.analysis[1].parity === undefined);
  assert.doesNotMatch(newPublic.bodyMarkdown, /与第 1 版比较/);
  assert.match(newPublic.valuationView.attribution.steps[0].parameter, /5% → 7%/);
  assert.equal((await valuationTask.run(env, ticker, context)).detail.skipped, "inputs unchanged");
  const event = {
    v: 1,
    kind: "event",
    id: "request",
    ticker,
    type: "valuation.review_requested",
    at: now.toISOString(),
    cik: null,
    task: null,
    causeId: null,
    detail: null,
  };
  const queued = [];
  const queueEnv = { ...env, PIPELINE_TASKS: { sendBatch: async (items) => queued.push(...items) } };
  await routeEvents(queueEnv, [event, { ...event, id: "repeat" }], +now);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].body.task, "research-valuation");
  await db.prepare("DELETE FROM pipeline_due").run();
  await db.prepare("INSERT INTO scheduled_analysis_setting VALUES ('global',0,?)").bind(now.toISOString()).run();
  await routeEvents(queueEnv, [event], +now);
  assert.equal(queued.length, 1);
  assert.equal((await db.prepare("SELECT held_at FROM pipeline_due").first()).held_at, now.toISOString());
  const exportPath = process.env.VALUATION_TEST_OUTPUT;
  if (exportPath) {
    mkdirSync(exportPath, { recursive: true });
    for (const [key, data] of Object.entries({
      first: oldPublic,
      second: newPublic,
      failed: { ...publicFirst, valuationView: failed },
      business: await readPublishedResearch(env, "business:DEMO"),
      adminFirst: await presentValuation(db, await readPublishedResearch(env, "valuation:DEMO", 1), new Date(), true),
      adminSecond: await presentValuation(db, second, new Date(), true),
    }))
      writeFileSync(exportPath + "/" + key + ".json", JSON.stringify(data));
  }
  assert.match((await runCase("toolFailure", "failed")).error_message, /工具连续失败/);
  assert.ok(writes >= 6 && writes < 10, "keep the error circuit bounded");
  assert.equal((await current()).publicationId, second.publicationId);
  assert.match((await runCase("conflict", "failed")).error_message, /已有更新/);
  assert.equal((await current()).publicationId, second.publicationId);
  assert.equal(
    (await db.prepare("SELECT count(*) n FROM research_publications WHERE skill_id='valuation'").first()).n,
    2,
  );
  assert.equal((await db.prepare("SELECT count(*) n FROM pipeline_outbox").first()).n, 2);
  assert.deepEqual(blocked, []);
  const due = new Date(proposal.reviewAt + "T22:00:00.000Z");
  assert.equal((await refreshValuationData(env, due, outgoing)).requests, 1);
  assert.equal((await refreshValuationData(env, new Date(+due + 3600000), outgoing)).requests, 0);
  await db.prepare("UPDATE business_feature_settings SET generate=0 WHERE ticker='DEMO'").run();
  assert.match((await valuationTask.run(env, ticker, { ...context, now: due })).detail.skipped, /disabled/);
  const row = await db
    .prepare("SELECT materials_r2_prefix FROM research_publications WHERE publication_id=?")
    .bind(second.publicationId)
    .first();
  await bucket.put(row.materials_r2_prefix + "/valuation.json", "{}");
  assert.equal(await current(), null);
  assert.equal((await readPublishedResearch(env, "valuation:DEMO", 1)).contentSha256, first.contentSha256);
  console.log("Valuation acceptance passed. Real local agent and storage, scripted model responses.");
} finally {
  await mf.dispose();
}
