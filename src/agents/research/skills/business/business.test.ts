import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { parseCsv } from "../../../../ai/computer/index.ts";
import type { BusinessFlowQuarter } from "../../../../foundation/financials/business-flow-contract.ts";
import type { MapDerived } from "../../../../foundation/financials/data/derived.ts";
import type { CapitalQuarter } from "../../../../foundation/financials/capital-structure-contract.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { buildFallbackPlan, plannerInstructions } from "../../planner.ts";
import { buildDefaultSkillConfig } from "../../store/skills.ts";
import { buildResearchFinancials } from "../workspace-inputs.ts";
import { businessSkill } from "./index.ts";

const input = { ticker: " test ", researchDate: "2026-12-20", objective: "哪些优势会被复制？", referenceInputs: [], runId: "run_test" };

test("business planning and fallback focus on customer choices and falsifiable valuation drivers", () => {
  const business = buildDefaultSkillConfig({} as AnalysisEnv, "business");
  const earnings = buildDefaultSkillConfig({} as AnalysisEnv, "earnings");
  const fallback = buildFallbackPlan("business", "TEST", input.objective);
  for (const text of [plannerInstructions(business), fallback.items.map((i) => i.goal).join(" ")]) {
    for (const concept of ["产品", "客户", "供应商", "迁移成本", "护城河", "电话会", "估值假设"]) assert.ok(text.includes(concept));
    assert.doesNotMatch(text, /验证盈利能力与现金流特征/);
  }
  assert.match(fallback.summary, /哪些优势会被复制/);
  assert.match(plannerInstructions(earnings), /本期营收/);
  assert.doesNotMatch(plannerInstructions(earnings), /客户何时选对手/);
  assert.match(buildFallbackPlan("earnings", "TEST", "").items[0]!.goal, /财务指标/);
});

function workspaceDatabase(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE company_transcripts(id,ticker,period_end,accession,form,filed_at,fetched_at,title,source_url,content,fiscal_year,fiscal_quarter,status);
    CREATE TABLE sec_cache(cache_key,payload,fetched_at);
    CREATE TABLE sec_filings(filing_id,ticker,accession_number,cik,form,filing_date,accepted_at,items,report_date,document_url,index_url);
  `);
  const DB = {
    prepare: (query: string) => ({ bind: (...args: SQLInputValue[]) => ({
      first: async () => db.prepare(query).get(...args) ?? null,
      all: async () => ({ results: db.prepare(query).all(...args) }),
    }) }),
  };
  return { db, DB };
}

test("workspace selects two usable calls, keeps Q&A, and finds the full annual report behind recent events", async t => {
  const { db, DB } = workspaceDatabase(t);
  db.exec(`
    INSERT INTO sec_filings VALUES('a','TEST','annual','12','20-F','2026-03-15',NULL,'','2025-12-31','https://issuer.test/annual','');
    INSERT INTO sec_filings VALUES('b','OTHER','wrong','13','10-K','2026-10-01',NULL,'','2026-08-31','https://other.test','');
  `);
  const event = db.prepare("INSERT INTO sec_filings VALUES(?,'TEST',?,'12','8-K','2026-11-15',NULL,'','2026-11-14','https://issuer.test/event','')");
  for (let i = 0; i < 22; i++) event.run(i, String(i));
  const call = db.prepare(`INSERT INTO company_transcripts VALUES(?,? ,?,'call','6-K',?,NULL,?,? ,?,2026,?,?)`);
  call.run("1", "TEST", "2026-03-31", "2026-04-20", "Q1", null, "旧季度", 1, "ready");
  call.run("2", "TEST", "2026-06-30", "2026-07-20", "Q2", null, "最初承诺", 2, "ready");
  call.run("3", "TEST", "2026-09-30", "2026-10-20", "Q3", "https://issuer.test/call", "A".repeat(165_000) + "分析师追问", 3, "ready");
  call.run("4", "OTHER", "2026-11-30", "2026-12-02", "其他公司", null, "竞争对手", 4, "ready");
  call.run("5", "TEST", "2026-12-01", "2026-12-02", "空白", null, " ", 4, "ready");
  call.run("6", "TEST", "2026-12-02", "2026-12-03", "未完成", null, "状态错误", 4, "queued");
  call.run("7", "TEST", "2026-12-15", "2026-12-21", "未来", null, "不可用", 4, "ready");
  const prepared = await businessSkill.prepareWorkspace({ DB } as unknown as AnalysisEnv, input);
  const files = new Map(prepared.workspaceFiles.map(f => [f.path, String(f.content)]));
  const calls = JSON.parse(files.get("/workspace/in/transcripts-index.json")!);
  assert.deepEqual(calls.map((c: { title: string }) => c.title), ["Q3", "Q2"]);
  assert.equal(calls[0].url, "https://issuer.test/call");
  assert.ok(files.get(calls[0].path)?.endsWith("分析师追问"));
  assert.ok(files.get(calls[1].path)?.includes("最初承诺"));
  assert.equal(prepared.initialSources.filter(s => s.sourceType === "transcript").length, 2);
  assert.equal(prepared.dataAsOf, input.researchDate);
  assert.equal(prepared.researchCutoff, input.researchDate);
  assert.deepEqual(prepared.documents?.map(d => d.id), ["call-2026-09-30", "call-2026-06-30"]);
  assert.ok(prepared.documents?.[0]?.text.endsWith("分析师追问"));
  assert.equal(prepared.documents?.[0]?.url, "https://issuer.test/call");
  assert.equal(JSON.parse(files.get("/workspace/in/company.json")!).latestPeriodEnd, null);
  assert.equal(JSON.parse(files.get("/workspace/in/filings-index.json")!)[0].accessionNumber, "annual");
  assert.match(prepared.contextSummary, /20-F/);
  const result = await prepared.secHostModule!.readFiling!(["annual", "customers"], {} as never);
  assert.match(JSON.stringify(result), /尚未完成全文材料准备/);
});

test("SEC evidence is scoped to the matching document, including at exhibit boundaries and deep offsets", async t => {
  const { db, DB } = workspaceDatabase(t);
  const ref = { ticker: "TEST", accession: "0001-26-001", version: "pinned" };
  db.exec(`INSERT INTO sec_filings VALUES('a','TEST','0001-26-001','12','8-K','2026-03-15',NULL,'','2025-12-31','https://issuer.test/main.htm','')`);
  db.prepare("INSERT INTO sec_cache VALUES(?,?,?)").run(
    "filing-material:state:v1:TEST:" + ref.accession, JSON.stringify({ status: "ready", ref }), "2026-03-15",
  );
  const documents = [
    { id: "primary", filename: "main.htm", type: "8-K", url: "https://issuer.test/main.htm" },
    { id: "release", filename: "earnings.htm", type: "EX-99.1", url: "https://issuer.test/earnings.htm" },
    { id: "terms", filename: "terms.htm", type: "EX-99.2", url: "https://issuer.test/terms.htm" },
  ];
  const passages = ["Cover notice", "Net revenue rose." + "📦".repeat(1800) + "Annual fees", "Contract exclusions"];
  const snapshot = {
    ref, filing: { primaryDocument: "main.htm" }, documents,
    blocks: documents.map((doc, i) => ({
      id: "block" + i, documentId: doc.id, filename: doc.filename, kind: "paragraph", locator: { page: null }, text: passages[i],
    })),
  };
  const SEC_FILINGS = { get: async () => ({ text: async () => JSON.stringify(snapshot) }) };
  const prepared = await businessSkill.prepareWorkspace({ DB, SEC_FILINGS } as unknown as AnalysisEnv, input);
  const read = async (query?: string) => await prepared.secHostModule!.readFiling!(
    query ? [ref.accession, query] : [ref.accession], {} as never,
  ) as { text: string; documentUrl: string; filename: string; sourceId: string; offset: number };
  const primary = await read();
  const release = await read("NET REVENUE");
  const terms = await read("contract exclusions");
  for (const [i, hit] of [primary, release, terms].entries()) {
    assert.equal(hit.documentUrl, documents[i]!.url);
    assert.equal(hit.filename, documents[i]!.filename);
    assert.equal(hit.sourceId, `sec-${ref.accession}-${i + 1}-0`);
    assert.ok(hit.text.includes(passages[i]!));
    for (const [j, passage] of passages.entries()) if (i !== j) assert.ok(!hit.text.includes(passage));
  }
  const deep = await read("annual fees");
  assert.ok(deep.offset > 0);
  assert.equal(deep.sourceId, `sec-${ref.accession}-2-${deep.offset}`);
  assert.equal(deep.documentUrl, release.documentUrl);
  assert.equal(deep.text, release.text.slice(deep.offset));
  assert.match(deep.text, /Annual fees/);
  assert.equal((await read("not in the filing")).text, "");
});

test("missing sources are visible and do not turn into a fictitious latest quarter", async () => {
  const prepared = await businessSkill.prepareWorkspace({} as AnalysisEnv, input);
  assert.deepEqual(prepared.initialSources, []);
  assert.match(prepared.contextSummary, /电话会文稿.*暂无/);
  assert.match(prepared.contextSummary, /最新报告期：暂无/);
  assert.ok(prepared.workspaceFiles.some(f => f.path.endsWith("transcripts-index.json") && f.content === "[]"));
});

test("business cross-checks use the shared currency units, outflow convention and research cutoff", () => {
  const quarter = {
    periodEnd: "2026-09-30", reportedAt: "2026-11-01", scale: 1000, currency: "USD",
    figures: { revenue: { value: "101" }, operating: { value: "15" }, research: { value: "20" } },
    segments: [{ name: "Tools, Inc.", products: ["Hammer"], revenue: { value: "90" } }],
  } as BusinessFlowQuarter;
  const capital = {
    periodEnd: quarter.periodEnd,
    cashFlow: {
      periodEnd: quarter.periodEnd, currency: "USD", operating: { total: "32000" },
      investing: { lines: [{ group: "capex", value: "-2600" }] }, sources: [{ filedAt: quarter.reportedAt }],
    },
    balanceSheet: { asOf: quarter.periodEnd, currency: "EUR", assets: [{ group: "cash", value: "500" }] },
  } as CapitalQuarter;
  const future = { ...quarter, periodEnd: "2026-11-30", reportedAt: "2026-12-21", segments: [] };
  const data = buildResearchFinancials(
    "business", { schemaVersion: "business-flow.v1", ticker: "TEST", quarters: [future, quarter], fetchedAt: null },
    { capital: { quarters: [capital] } } as MapDerived, input.researchDate,
  );
  assert.equal(data.quarterCount, 1);
  assert.deepEqual(data.productLeads, ["Tools, Inc.", "Hammer"]);
  const row = parseCsv(data.csv)[0]!;
  assert.deepEqual([row.revenue, row.operatingIncome, row.research, row.grossProfit], ["101000", "15000", "20000", ""]);
  assert.deepEqual([row.currency, row.operatingCashFlow, row.capex, row.cash], ["USD", "32000", "2600", ""]);
  assert.equal(row.segments, "Tools, Inc.:90000");
});
