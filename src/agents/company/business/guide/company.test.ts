import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { BusinessFlowQuarter } from "../../../../foundation/financials/business-flow-contract.ts";
import { SUBSCRIPTIONS } from "../../../../pipeline/registry.ts";
import { financialChecks, type GuideFacts } from "./facts.ts";
import { dateline, regulatorQueries, researchQuestions } from "./research.ts";
import { chapters, correctDraft, validateDraft } from "./report.ts";
import { validateExpertBrief } from "./study.ts";
import { readModelContent } from "../../../../ai/model-stream.ts";
import type { ChatCompletionChunk } from "openai/resources/chat/completions";
import { renderGuide } from "./render.ts";
import { guideStatus, requestGuide, transitionGuide } from "./request.ts";

const facts: GuideFacts = {
  company: "Test Systems", ticker: "TEST", periodEnd: "2026-09-30", asOf: "2026-11-10", currency: "USD",
  evidence: [
    { id: "S1", title: "10-Q", date: "2026-11-05", url: "https://www.sec.gov/example", locator: "Sales", category: "sec", text: "Subscription software sold to enterprise customers per seat." },
    { id: "W1", title: "Demo & pricing", date: "2026-11-06", url: "https://example.org/pricing", locator: "products", category: "research", text: "The company has added AI services." },
    { id: "W2", title: "Customer <survey>", date: "2026-11-08", url: "https://example.com/research", locator: "survey", category: "research", text: "Customers raised concerns about cost." },
  ],
  checks: [{ id: "margin", label: "营业利润率", value: "15.2%", sources: [
    { id: "income0", title: "Report", date: "2026-11-05", url: "https://www.sec.gov/example", locator: "Income", category: "sec" },
  ] }],
};
function example() {
  const base = {
    title: "自动化会让客户减少购买席位吗", thesis: "客户续约依赖多年积累的业务流程，但按人收费的合同仍然容易被自动化改变。",
    signal: "mixed", score: 13, confidence: "中", diagnostic: { id: "margin", interpretation: "营业利润率能验证成本压力，无法独立证明客户愿意接受更高的价格。" },
    watch: ["续约量下降时观察用量付费能否抵消影响", "若客户把核心流程迁出则下调判断"],
  };
  const entries = chapters.map(([key, label]) => [key, {
    headline: label + "取决于续约谈判",
    body: label + "需要结合实际的迁移成本判断。客户可以选择用更便宜的工具处理前端工作，但要迁走审批记录和历史权限，仍需要重新培训员工。如果 AI 能保留记录，订阅席位就有被替代的风险。",
    refs: ["S1", "W1", "W2"],
  }]);
  return validateDraft({ ...base, ...Object.fromEntries(entries) }, facts);
}

test("a software company gets one investment memo with a bounded score, a selected financial test and a challenge to the thesis", async () => {
  assert.ok(researchQuestions(facts).some(q => /AI agents.*seats/.test(q)));
  assert.ok(!researchQuestions({ ...facts, evidence: [{ ...facts.evidence[0]!, text: "We use software for inventory control." }] })
    .some(q => /replacing software seats/.test(q)));
  const draft = example();
  const { directory, documents } = await renderGuide(facts, draft);
  assert.equal(directory.businesses.length, 1);
  assert.equal(directory.defaultBusinessId, "company");
  assert.equal(directory.totalRevenue, null);
  assert.equal(documents.length, 1);
  assert.equal(documents[0]!.sources.length, 3);
  assert.match(documents[0]!.html, /13 \/ 20/);
  assert.match(documents[0]!.html, /15\.2%/);
  assert.match(documents[0]!.html, /Customer &lt;survey&gt;/);
  assert.ok(directory.businesses[0]!.bookmarks.every(b => documents[0]!.html.includes('id="' + b.anchor + '"')));
  assert.match(directory.companyOutlook!.verdict, /企业竞争优势 13\/20/);
  assert.equal((await renderGuide(facts, draft)).directory.publicationVersion, directory.publicationVersion);
});

test("reject fabricated calculations, missing external research, omitted AI, and invented citations", () => {
  const draft = example();
  assert.throws(() => validateDraft({ ...draft, score: 21 }, facts));
  assert.throws(() => validateDraft({ ...draft, thesis: draft.thesis + "同比增长19.8%" }, facts));
  assert.throws(() => validateDraft({ ...draft, diagnostic: { ...draft.diagnostic, id: "madeUp" } }, facts));
  assert.throws(() => validateDraft({ ...draft, model: { ...draft.model, refs: ["S999"] } }, facts));
  assert.throws(() => validateDraft({ ...draft, disruption: { ...draft.disruption, body: draft.disruption.body.replace("AI","工具") } }, facts));
  for (const [key] of chapters) draft[key].refs = ["S1"];
  assert.throws(() => validateDraft(draft, facts));
});

test("consolidated amounts work with geographic-only or no segments and cannot mix units or miss source IDs", () => {
  const q = { ...facts, scale: 1000000, segments: [], sources: [{ id: "ref", title: "SEC", url: "https://www.sec.gov/file" }],
    figures: { revenue: { value: "200", sourceIds: ["ref"] }, operating: { value: "15", sourceIds: ["ref"] } } } as unknown as BusinessFlowQuarter;
  assert.deepEqual(financialChecks(q, null).map(c => c.value), ["2亿美元", "7.5%"]);
  q.figures.operating!.sourceIds = ["unknown"];
  assert.deepEqual(financialChecks(q, null).map(c => c.id), ["sales"]);
  q.figures.revenue!.value = "";
  assert.deepEqual(financialChecks(q, null), []);
});

test("only an explicit request schedules a guide, double-clicks and queue redelivery cannot write twice", async t => {
  const events = Object.entries(SUBSCRIPTIONS).filter(([, tasks]) => tasks?.some(s => s.task === "business-guide")).map(([event]) => event);
  assert.deepEqual(events, ["business.guide.requested"]);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`CREATE TABLE pipeline_outbox(id,type,ticker,cik,task,detail,cause_id,created_at);
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY,payload TEXT,fetched_at TEXT);
    CREATE TABLE business_map_current(ticker,version);
    CREATE TABLE business_map_versions(ticker,version,directory);`);
  const db = {
    prepare: (query: string) => ({ bind: (...args: SQLInputValue[]) => ({
      first: async (column?: string) => {
        const row = sql.prepare(query).get(...args);
        return (column ? row?.[column] : row) ?? null;
      },
      run: async () => ({ meta: sql.prepare(query).run(...args) }),
    }) }),
    batch: (batch: Array<{run: () => Promise<unknown>}>) => Promise.all(batch.map(s => s.run())),
  } as unknown as D1Database;
  const now = new Date();
  const run = (await requestGuide(db, "TEST", now))!;
  assert.equal(await requestGuide(db, "TEST", now), null);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox").get()!.n, 1);
  const claim = (await transitionGuide(db, "TEST", run, { status: "running" }))!;
  assert.equal(await transitionGuide(db, "TEST", run, { status: "running" }), null);
  await transitionGuide(db, "TEST", claim, { status: "review" });
  assert.equal((await guideStatus(db, "TEST"))?.status, "review");
  assert.equal(await requestGuide(db, "TEST", now), null);
  assert.equal((await guideStatus(db, "TEST", now.getTime() + 21 * 60000))?.status, "failed");
  const next = await requestGuide(db, "TEST", new Date(now.getTime() + 21 * 60000));
  assert.ok(next && next.id !== run.id);
  assert.equal(await transitionGuide(db, "TEST", claim, { status: "published" }), null);
});

test("editorial repair removes only registered duplicate citation markers and cannot change the score or add numbers", () => {
  const draft = example();
  const model = { ...draft.model, body: draft.model.body + "（S1、W2）" };
  assert.equal(correctDraft(draft, { changes: { model } }, facts).model.body, draft.model.body);
  assert.throws(() => correctDraft(draft, { changes: { model: { ...model, body: model.body + "（S99）" } } }, facts));
  assert.throws(() => correctDraft(draft, { changes: { model: { ...model, body: model.body + "（32%）" } } }, facts));
  assert.throws(() => correctDraft(draft, { changes: { score: 20 } }, facts));
});

test("date an explicit press dateline before trimming and check the relevant authority rather than an old proposal", () => {
  assert.equal(dateline("News headline\nReno, NV, October 29, 2026 – Release"), "2026-10-29");
  assert.equal(dateline("A contract ended on October 29, 2026."), null);
  assert.equal(dateline("February 31, 2026"), null);
  assert.equal(dateline("No date provided"), null);
  assert.equal(regulatorQueries(facts.company, facts.evidence).length, 0);
  const queries = regulatorQueries(facts.company, [{...facts.evidence[1]!, text:"European Commission considers cloud gatekeeper designation"}]);
  assert.equal(queries[0]?.domain, "ec.europa.eu");
});


test("product study preserves mobile v1 contract, source anchors, and rejects unsupported product claims", async () => {
  const legacy = example();
  const product = { name: "企业工作流平台", purpose: "帮助客户执行审批任务", customers: "企业采购，员工使用", mechanism: "记录和权限组织业务流程",
    monetization: "订阅收费", alternatives: "自建或其他工作流平台", advantage: "迁移记录和权限需要成本",
    outlook: "若自动化减少人工操作，原收费方式需要验证", uncertainty: "没有独立产品利润数据", refs: ["S1", "W1"] };
  const draft = validateDraft({ ...legacy, studyVersion: "company-study.v2", products: [product],
    introduction: legacy.model, valueChain: legacy.pricing, strategy: legacy.outlook }, facts);
  const extended = { ...draft, watch: Array.from({ length: 8 }, (_, i) => "跟踪客户采购与迁移变化" + "。".repeat(i)) };
  const result = await renderGuide(facts, validateDraft(extended, facts));
  assert.equal(result.directory.companyOutlook!.watchItems.length, 4);
  assert.ok(result.documents[0]!.html.includes(extended.watch[7]!));
  assert.equal(result.directory.schemaVersion, "business-map-directory.v1");
  assert.equal(result.documents[0]!.schemaVersion, "business-map-document.v1");
  const html = result.documents[0]!.html;
  assert.ok(html.indexOf('id="product-1"') < html.indexOf('id="moat"'));
  assert.match(html, /id="sources"/);
  assert.doesNotMatch(html, /class="score"/);
  for (const entry of result.directory.businesses[0]!.bookmarks) assert.ok(html.includes('id="' + entry.anchor + '"'));
  assert.throws(() => validateDraft({ ...draft, products: [{ ...product, name: "产品999" }] }, facts), /Unsupported product number/);
  assert.throws(() => validateDraft({ ...draft, products: [{ ...product, refs: ["W99"] }] }, facts), /Unknown evidence/);
  assert.throws(() => validateDraft({ ...draft, products: undefined }, facts), /Incomplete product study/);
  const numberedFacts = { ...facts, evidence: facts.evidence.map(e => e.id === "W1" ? { ...e, text: e.text + " Product X200" } : e) };
  assert.doesNotThrow(() => validateDraft({ ...draft, products: [{ ...product, name: "Product X200" }] }, numberedFacts));
  const changed = correctDraft(draft, { changes: { products: [{ ...product, uncertainty: "未找到客户独立验证，需要继续观察" }] } }, facts);
  assert.equal(changed.products![0]!.uncertainty, "未找到客户独立验证，需要继续观察");
});


test("expert acceptance rejects malformed fields, unknown sources and provider truncation independently of call success", async () => {
  const valid = { answer: "客户迁移需要核验软件与交付成本", refs: ["S1", "W1"], counterEvidence: ["尚无客户迁移成本数据"], applicability: ["企业生产部署"], unknowns: [] };
  const ids = ["S1", "W1"];
  assert.throws(() => validateExpertBrief({ ...valid, refs: ["W999"] }, ids), /Unknown expert citation/);
  const { answer: _answer, ...missing } = valid;
  assert.throws(() => validateExpertBrief(missing, ids));
  assert.throws(() => validateExpertBrief({ ...valid, applicability: "企业生产部署" }, ids));
  assert.throws(() => validateExpertBrief({ ...valid, refs: Array(9).fill("S1") }, ids));
  assert.deepEqual(validateExpertBrief(valid, ids), valid);
  async function* truncated(): AsyncIterable<ChatCompletionChunk> {
    yield { id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { content: JSON.stringify(valid) }, finish_reason: "length", logprobs: null }] };
  }
  const metrics: Record<string, unknown> = {};
  await assert.rejects(() => readModelContent(truncated(), "expert-fixture", () => {}, metrics), /output token limit/);
  assert.equal(metrics.finishReason, "length");
});
