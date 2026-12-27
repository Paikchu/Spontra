import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { filingQuery, querySecFilings } from "./query.ts";
import { secArchiveRoot } from "../sec-archive/sec-sources.ts";

const asOf = "2026-11-05T12:00:00Z";
const ticker = "TEST";
const accession = "0000000002-26-000001";
function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE sec_filings(ticker, cik, form, accession_number, filing_date, report_date, document_url, accepted_at);
    CREATE TABLE sec_cache(cache_key PRIMARY KEY,payload);`);
  const root = secArchiveRoot(2, accession);
  const main = root + "/test.htm";
  const exhibit = root + "/exhibit.htm";
  const snapshot = {
    ref: { ticker, accession, version: "v1" },
    filing: { ticker, form: "10-Q", accession, filedAt: "2026-11-02", reportDate: "2026-09-30", documentUrl: main, cik: "2" },
    documents: [{ id: "a", url: main }, { id: "b", url: exhibit }, { id: "c", url: "https://example.org/other" }],
    blocks: [
      { id: "1", documentId: "a", sourceUrl: main, text: "Capacity commitments remain in effect." },
      { id: "2", documentId: "b", sourceUrl: exhibit, readingText: "a".repeat(3900) + "Capacity delivery. " + "b".repeat(3600) },
      { id: "3", documentId: "c", sourceUrl: "https://example.org/other", text: "capacity invalid" },
      { id: "4", documentId: "a", sourceUrl: main, kind: "code", text: "capacity code" },
    ],
  };
  const insert = (id: string, date: string, accepted: string | null) => db.prepare("INSERT INTO sec_filings VALUES(?,?,?,?,?,?,?,?)")
    .run(ticker,"2","10-Q",id,date,"2026-09-30",secArchiveRoot(2,id)+"/test.htm",accepted);
  insert(accession,"2026-11-02",null);
  db.prepare("INSERT INTO sec_cache VALUES(?,?)").run("filing-material:state:v1:TEST:" + accession,
    JSON.stringify({ status: "ready", ref: snapshot.ref }));
  const reads: string[] = [];
  const env = {
    DB: { prepare: (query: string) => ({ bind: (...args: SQLInputValue[]) => ({ all: async () => ({ results: db.prepare(query).all(...args) }) }) }) },
    SEC_FILINGS: { get: async (key: string) => {
      reads.push(key);
      return { text: async () => JSON.stringify(snapshot) };
    } },
  } as unknown as AnalysisEnv;
  return { env, snapshot, insert, reads };
}

test("SEC search scopes the issuer and filing, admits exhibits and pages around exact text", async t => {
  const { env, snapshot, reads } = fixture(t);
  const index = await querySecFilings(env, { ticker: "test" }, asOf);
  assert.equal(index.filings[0]?.accessionNumber, accession);
  assert.equal(reads.length, 0);
  const found = await querySecFilings(env, { ticker, terms: ["capacity"] }, asOf);
  assert.equal(found.excerpts.length, 2);
  const hit = found.excerpts.find(e => e.blockId === "2")!;
  assert.equal(hit.url, snapshot.documents[1]?.url);
  assert.ok(hit.text.includes("Capacity delivery"));
  const full = snapshot.blocks[1]!.readingText!;
  const page = await querySecFilings(env, { ticker, accessionNumber: accession, blockId: "2", offset: hit.nextOffset! }, asOf);
  assert.equal(page.excerpts[0]?.text, full.slice(hit.nextOffset!, hit.nextOffset! + 3500));
  const missing = await querySecFilings(env, { ticker, terms: ["nowhere"] }, asOf);
  assert.match(missing.gaps.join(), /未命中/);
  assert.deepEqual(missing.excerpts, []);
  assert.throws(() => filingQuery.parse({ ticker, accessionNumber: "../other" }));
  snapshot.filing.ticker = "OTHER";
  const mismatch = await querySecFilings(env, { ticker, accessionNumber: accession }, asOf);
  assert.match(mismatch.gaps.join(), /校验失败/);
  assert.equal(mismatch.excerpts.length, 0);
});

test("pending filings are visible, later and unconfirmed intraday disclosures do not leak", async t => {
  const { env, insert, reads } = fixture(t);
  insert("0000000002-26-000002","2026-11-03",null);
  insert("0000000002-26-000003","2026-11-05","2026-11-05T16:00:00Z");
  insert("0000000002-26-000004","2026-11-05",null);
  const result = await querySecFilings(env, { ticker, terms: ["capacity"] }, asOf);
  assert.deepEqual(result.filings.map(f => f.status), ["indexed", "ready"]);
  assert.match(result.gaps.join(), /原文尚未就绪/);
  assert.equal(result.excerpts[0]?.accessionNumber, accession);
  assert.equal(reads.length, 1);
  const pending = await querySecFilings(env, { ticker, accessionNumber: "0000000002-26-000002" }, asOf);
  assert.deepEqual(pending.excerpts, []);
  assert.equal(reads.length, 1);
});

test("short symbols match standalone words and common plurals, not unrelated boilerplate", async t => {
  const { env, snapshot } = fixture(t);
  snapshot.blocks[0]!.text = "Some laws and claims apply.";
  snapshot.blocks[1]!.readingText = "New AI services use GPUs.";
  const result = await querySecFilings(env, { ticker, terms: ["AI", "GPU", "AWS"] }, asOf);
  assert.deepEqual(result.excerpts.map(e => e.text), ["New AI services use GPUs."]);
  assert.equal((await querySecFilings(env, { ticker, terms: ["GPU"] }, asOf)).excerpts.length, 1);
});

test("missing company lookup resolves verified SEC filings and reads only the chosen primary file", async t => {
  const { createFilingReader } = await import("./on-demand.ts");
  const { env } = fixture(t);
  env.SEC_USER_AGENT = "test service research@example.invalid";
  const calls: string[] = [];
  const id = "0000000003-26-000001";
  const reader = createFilingReader(env, undefined, async (url, init) => {
    const path = new URL(String(url)).pathname;
    assert.equal(init?.redirect, "manual");
    calls.push(path);
    if (path.endsWith("company_tickers_exchange.json")) return Response.json({ fields:["ticker","cik","name"], data:[["PEER",3,"Peer"]] });
    if (path.endsWith("/CIK0000000003.json")) return Response.json({ cik:"0000000003",tickers:["PEER"],filings:{recent:{
      accessionNumber:[id],form:["10-Q"],filingDate:["2026-11-01"],reportDate:["2026-09-30"],primaryDocument:["report.htm"],
    }}});
    assert.equal(String(url),secArchiveRoot(3,id)+"/report.htm");
    return new Response("<html><body><p>Compute capacity rose by 9% during the last quarter.</p><div style='display:none'>Capacity went up 999%</div></body></html>");
  });
  const result = await querySecFilings(env, { ticker:"PEER", terms:["capacity"] }, asOf, false, reader);
  assert.equal(calls.length,3);
  assert.equal(result.filings[0]?.status,"edgar");
  assert.equal(result.excerpts[0]?.accessionNumber,id);
  assert.equal(result.excerpts[0]?.text,"Compute capacity rose by 9% during the last quarter.");
  assert.doesNotMatch(JSON.stringify(result), /999%/);
  assert.match(result.gaps.join(), /未检查附件/);
});

test("an unavailable SEC endpoint does not turn a failed lookup into a negative disclosure", async t => {
  const { createFilingReader } = await import("./on-demand.ts");
  const { env } = fixture(t);
  env.SEC_USER_AGENT = "test service research@example.invalid";
  let calls = 0;
  const reader = createFilingReader(env, undefined, async () => { calls++; return new Response("busy",{status:429}); });
  for (const issuer of ["PEER","OTHER"]) {
    const r = await querySecFilings(env, { ticker:issuer, terms:["capacity"] }, asOf, false, reader);
    assert.equal(r.excerpts.length, 0);
    assert.match(r.gaps.join(), /查询未完成/);
  }
  assert.equal(calls,1);
});
