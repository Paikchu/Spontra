import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../../lib/sha256.ts";
import type { AnalysisEnv } from "../../operations.ts";
import type { MaterialFiling, MaterialSnapshot, MaterialSource } from "./contract.ts";
import { verifyMaterialHtmlCoverage } from "./coverage.ts";
import { decodeSourceText } from "./codec.ts";
import { exportMaterialWorkspaceFiles } from "./export.ts";
import { readFilingOriginal, withSourceReadings } from "./original.ts";
import { parseMaterialHtml } from "./runtime.ts";
import { filingFullText } from "./fulltext.ts";

const filing: MaterialFiling = {
  ticker: "ACME", accession: "0001-26-001", cik: "0000000001", form: "10-Q",
  filedAt: "2026-11-02", reportDate: "2026-09-30", companyName: "Acme",
  primaryDocument: "quarter.htm", documentUrl: "https://example.test/quarter.htm", indexUrl: "https://example.test/index.html",
};
const encode = (v: string) => new TextEncoder().encode(v);
const object = (text: string) => ({ text: async () => text, arrayBuffer: async () => encode(text).buffer });

async function fixture(html: string) {
  const bytes = encode(html);
  const source: MaterialSource = {
    id: "d1", filename: filing.primaryDocument, type: filing.form, url: filing.documentUrl,
    contentType: "text/html", rawKey: "original", sha256: await sha256(bytes), bytes: bytes.length, container: null,
  };
  const parsed = parseMaterialHtml(filing, source, decodeSourceText(bytes));
  verifyMaterialHtmlCoverage(decodeSourceText(bytes), parsed);
  assert.deepEqual(parsed.coverage.issues, []);
  const snapshot: MaterialSnapshot = {
    format: "filing-material.index.v2", ref: { ticker: filing.ticker, accession: filing.accession, version: "pinned" },
    createdAt: "2026-11-02", filing, documents: [source], facts: parsed.facts, tables: parsed.tables,
    markdown: { key: "never-read", bytes: 1, chars: 1 }, toc: [],
    blocks: parsed.blocks.map(b => ({ ...b, storage: "inline", range: null })),
    coverage: { expectedDocuments: 1, archivedDocuments: 1, documents: [parsed.coverage], sourceBlocks: parsed.blocks.length,
      retainedBlocks: parsed.blocks.length, duplicates: [], excluded: [], tableCells: 0, checkedCells: 0, issues: [] },
  };
  const reads: string[] = [];
  const env = { SEC_FILINGS: {
    async get(key: string) {
      reads.push(key);
      assert.equal(key, source.rawKey);
      return { arrayBuffer: async () => bytes.slice().buffer };
    },
  } } as unknown as Pick<AnalysisEnv, "SEC_FILINGS">;
  return { snapshot, env, reads, bytes };
}

const debt = `<table>
<tr><td></td><td colspan="2">September 30, 2026</td></tr>
<tr><td></td><td colspan="2">(in millions)</td></tr>
<tr><td>One year</td><td>$</td><td>—</td></tr>
<tr><td>One to five years</td><td colspan="2">15,000</td></tr>
<tr><td>Over five years</td><td colspan="2">5,000</td></tr>
<tr><td>Discount</td><td colspan="2">(130)</td></tr>
<tr><td>Net debt</td><td>$</td><td>19,870</td></tr>
</table>`;

test("a physical merged cell renders once and cannot create duplicate inferred dollar amounts", async () => {
  const { snapshot, env, reads } = await fixture(`<h2>Debt maturities</h2><p>USD</p>${debt}<p>(a) Includes a discount.</p>`);
  assert.equal(await withSourceReadings(env, snapshot), snapshot);
  assert.deepEqual(reads, []);
  const own = snapshot.tables[0]!;
  assert.equal(own.table.columns.length, 1);
  assert.equal(own.table.rows[0]!.label, "One year");
  assert.equal(own.csv.match(/15,000/g)?.length, 1);
  assert.deepEqual(snapshot.facts.filter(f => f.label === "One to five years").map(f => f.value), [15e9]);
  assert.equal(snapshot.facts.find(f => f.label === "Discount")?.value, -130e6);
  const view = filingFullText(snapshot);
  assert.ok(view.refs.has(own.tableId));
  assert.equal(view.content.match(/15,000/g)?.length, 1);
  assert.match(view.content, /Debt maturities[\s\S]+\[B:C\] 15,000[\s\S]+\(a\) Includes a discount\./);
  assert.doesNotMatch(view.content, /<td|<table/);
  const result = await readFilingOriginal(env, [snapshot], { ref: own.tableId });
  assert.equal(result.text, debt);
  assert.equal(result.nextCursor, null);
});

test("raw numeric tags, signs, units and Unicode survive without injecting hidden XML or a giant table into the workspace", async () => {
  const padding = " ".repeat(68_000);
  const html = `<html xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" xmlns:xbrli="http://www.xbrl.org/2003/instance">
<head><title>Internal document name</title></head><body><ix:header><ix:resources>
<xbrli:context id="q"><xbrli:entity><xbrli:identifier scheme="urn:test">1</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate></xbrli:period></xbrli:context>
<xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit></ix:resources></ix:header>
<p>公司 🧭 &amp; <span>in</span><span>come</span><br/>after tax</p><p style="display:none">HIDDEN</p>
<p>(in millions)</p><table style="${padding}"><tr><th>Item</th><th>Three months ended September 30, 2026</th></tr>
<tr><td>Expense</td><td>($<ix:nonFraction name="us-gaap:Expense" contextRef="q" unitRef="usd" sign="-" scale="6" decimals="-6">120</ix:nonFraction>)</td></tr></table>
<p>Note 1. No restatement.</p></body></html>`;
  const { snapshot, env, reads } = await fixture(html);
  const fact = snapshot.facts.find(f => f.tagged)!;
  assert.equal(fact.value, -120e6);
  assert.equal(fact.periodMonths, 3);
  assert.equal(fact.shown, "120");
  snapshot.blocks = snapshot.blocks.map(b => b.kind === "table" || b.kind === "code" ? { ...b, storage: "markdown", text: null } : b);
  const out = exportMaterialWorkspaceFiles(await withSourceReadings(env, snapshot));
  assert.deepEqual(reads, []);
  const manifest = JSON.parse(String(out.files[0]!.content));
  assert.equal(manifest.reading, "sec-fulltext.v1");
  const path = out.textPaths.get(fact.passageId);
  assert.equal(path, manifest.tables[0].textPath);
  const view = String(out.files.find(file => file.path === path)!.content);
  assert.match(view, /公司 🧭 & income after tax/);
  assert.match(view, /\(in millions\)[\s\S]+\(\$120\)[\s\S]+No restatement/);
  assert.doesNotMatch(view, /HIDDEN|ix:|xbrli:|<table|Internal document name/);
  assert.ok(view.length < 1024);
  const element = await readFilingOriginal(env, [snapshot], { ref: fact.factId });
  assert.match(element.text, /^<ix:nonFraction .*scale="6".*>120<\/ix:nonFraction>$/);
  const table = await readFilingOriginal(env, [snapshot], { ref: fact.passageId, maxChars: 80_000 });
  assert.equal(table.text.length, 24_000);
  assert.ok(table.nextCursor);
  const next = await readFilingOriginal(env, [snapshot], { ref: fact.passageId, cursor: table.nextCursor });
  assert.equal((table.text + next.text), html.slice(html.indexOf("<table"), html.indexOf("<table") + 30_000));
});

test("old pinned HTML material reads its verified original once per document and rejects missing or changed evidence", async () => {
  const { snapshot, env, reads, bytes } = await fixture(`<p>€ — 新版</p>${debt}${debt}`);
  for (const b of snapshot.blocks) delete b.readingText;
  snapshot.blocks = snapshot.blocks.map(b => b.kind === "table" ? { ...b, storage: "markdown", text: null } : b);
  const hydrated = await withSourceReadings(env, snapshot);
  assert.deepEqual(reads, ["original"]);
  assert.equal(snapshot.blocks[1]!.readingText, undefined);
  assert.equal(filingFullText(hydrated).content.match(/15,000/g)?.length, 2);
  bytes[0] = 0;
  await assert.rejects(withSourceReadings(env, snapshot), /HASH_MISMATCH/);
  await assert.rejects(readFilingOriginal(env, [snapshot], { ref: snapshot.blocks[0]!.id }), /HASH_MISMATCH/);
});

test("original cursors respect the pinned version, source id and complete Unicode characters", async () => {
  const { snapshot, env, reads } = await fixture("<p>A🌱BéC</p><p>Different passage</p>");
  const ref = snapshot.blocks[0]!.id;
  const other = { ...snapshot, ref: { ...snapshot.ref, version: "other" } };
  const first = await readFilingOriginal(env, [snapshot], { ref, maxChars: 2 });
  assert.equal(first.text, "A");
  const cursor = first.nextCursor!;
  const second = await readFilingOriginal(env, [snapshot], { ref, cursor });
  assert.equal(first.text + second.text, "A🌱BéC");
  await assert.rejects(readFilingOriginal(env, [other], { ref, cursor }), /INVALID_ORIGINAL_CURSOR/);
  await assert.rejects(readFilingOriginal(env, [snapshot], { ref: snapshot.blocks[1]!.id, cursor }), /INVALID_ORIGINAL_CURSOR/);
  await assert.rejects(readFilingOriginal(env, [snapshot], { ref, accession: "wrong" }), /UNKNOWN_ORIGINAL_REF/);
  await assert.rejects(readFilingOriginal(env, [snapshot], { ref: "../../elsewhere" }), /UNKNOWN_ORIGINAL_REF/);
  assert.equal(reads.length, 2);
});

test("do not leak context across documents or pages, or truncate a long TXT passage", async () => {
  const { snapshot } = await fixture(`<p>Other report</p>${debt}<p>Next page</p>`);
  snapshot.blocks[0]!.documentId = "other";
  snapshot.blocks[2]!.locator.page = 7;
  const payload = "🌱".repeat(20_000) + "END";
  snapshot.blocks.push({ ...snapshot.blocks[0]!, id: "txt", storage: "inline", text: payload });
  const view = filingFullText(snapshot);
  assert.match(view.content, /Other report[\s\S]*15,000[\s\S]*\[page 7\][\s\S]+Next page/);
  assert.ok(view.content.endsWith(payload));
  assert.equal(view.content.match(/Other report/g)?.length, 1);
  assert.equal(view.content.match(/Next page/g)?.length, 1);
});

test("mixed scales and EPS abbreviations do not turn share counts or per-share amounts into dollars", async () => {
  const { snapshot } = await fixture(`<p>(dollars in millions, shares in thousands)</p>
<table><tr><th>Item</th><th>Three months ended September 30, 2026</th></tr>
<tr><td>Revenue</td><td>$450</td></tr><tr><td>Weighted average shares outstanding</td><td>6,000</td></tr>
<tr><td>Diluted EPS</td><td>$1.23</td></tr></table>`);
  assert.deepEqual(snapshot.facts.map(f => [f.value, f.unit, f.tagged]), [
    [450e6, "USD", false], [6e6, "shares", false], [1.23, "USD/shares", false],
  ]);
});

test("compatibility export replays pinned receipt bytes on demand, rejects corruption and reads old archives as-is", async () => {
  const { indexMaterialBlocks, getMaterialMarkdown } = await import("./markdown.ts");
  const { planMaterialMarkdown } = await import("./document.ts");
  const html = "<p>€ 初始段落</p>" + debt + "<p>" + "Long paragraph. ".repeat(4400) + "</p>";
  const { snapshot } = await fixture(html);
  const parsed = parseMaterialHtml(filing, snapshot.documents[0]!, html);
  const kept = parsed.blocks.map(block => ({ block, section: block.filename, sectionKind: "primary" as const }));
  const baseline = planMaterialMarkdown(filing, snapshot.documents, parsed.tables, kept, [], []);
  const expected = baseline.pieces.map(p => p.text).join("");
  const index = await indexMaterialBlocks("download.md", filing, snapshot.documents, parsed.tables,
    parsed.blocks, kept, snapshot.coverage, new Map([["d1", "pinned-receipt"]]));
  const pinned = { ...snapshot, ...index };
  assert.equal(pinned.markdown.bytes, encode(expected).length);
  assert.equal(pinned.blocks.at(-1)!.storage, "markdown");
  assert.equal(pinned.blocks.at(-1)!.readingText, parsed.blocks.at(-1)!.text);
  const seen: string[] = [];
  const env = { SEC_FILINGS: { async get(key: string) {
    seen.push(key);
    if (key === "pinned-receipt") return object(JSON.stringify(parsed));
    return null;
  } } };
  const native = exportMaterialWorkspaceFiles(pinned);
  assert.ok(native.files.some(file => file.path.endsWith("/fulltext.txt") && String(file.content).includes("Long paragraph")));
  assert.deepEqual(seen, []);
  const file = await getMaterialMarkdown(env, pinned);
  assert.equal(await file!.text(), expected);
  const range = pinned.blocks[1]!.range!;
  const slice = await getMaterialMarkdown(env, pinned, { offset: range.offset, length: range.length });
  assert.ok(new TextDecoder("utf-8", { fatal: true }).decode(await slice!.arrayBuffer()).includes("15,000"));
  assert.deepEqual(seen, ["pinned-receipt", "pinned-receipt"]);
  parsed.blocks.at(-1)!.text = "modified";
  await assert.rejects(getMaterialMarkdown(env, pinned), /MARKDOWN_BLOCK_MISMATCH/);
  const old = await getMaterialMarkdown({ SEC_FILINGS: { get: async () => object("existing") } }, snapshot);
  assert.equal(await old!.text(), "existing");
});

test("superscript footnotes cannot turn a fiscal year into a different number", async () => {
  const { snapshot } = await fixture(`<p>FY2026<font style="vertical-align:super">1</font>. FY2025<sup>2</sup>.</p>
    <table><tr><td>Sales</td><td><span style="display:none">999</span>45</td></tr></table>`);
  const all = filingFullText(snapshot).content;
  assert.match(all, /FY2026\[1\]\. FY2025\[2\]\./);
  assert.match(all, /\[B\] 45/);
  assert.doesNotMatch(all, /FY20261|999/);
});

test("only a declared numeric transformation can map SEC words and formatted thousands to a number", async () => {
  const tagged = (value: string, format: string, attributes = "") =>
    `<p>Amount <ix:nonFraction contextRef="q" name="test:Amount" format="${format}" unitRef="usd" ${attributes}>${value}</ix:nonFraction></p>`;
  const html = `<html xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:ixt="http://www.xbrl.org/inlineXBRL/transformation/2022-02-16"
  xmlns:sec="http://www.sec.gov/inlineXBRL/transformation/2015-08-31" xmlns:other="https://example.test/other">
  <body><ix:header><ix:resources>
  <xbrli:context id="q"><xbrli:entity><xbrli:identifier scheme="urn:test">1</xbrli:identifier></xbrli:entity>
  <xbrli:period><xbrli:instant>2026-09-30</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit></ix:resources></ix:header>
  ${tagged("No", "sec:numwordsen")}${tagged("none", "sec:numwordsen")}${tagged("three", "sec:numwordsen")}
  ${tagged("3,500,", "ixt:num-dot-decimal", 'scale="6"')}${tagged("no", "other:numwordsen")}
  ${tagged("no", "sec:numwordsen", 'xsi:nil="true"')}${tagged("unknown", "sec:numwordsen")}
  </body></html>`;
  const { snapshot } = await fixture(html);
  assert.deepEqual(snapshot.facts.map(f => [f.shown, f.value]), [["No", 0], ["none", 0], ["three", 3], ["3,500,", 3.5e9]]);
  assert.match(filingFullText(snapshot).content, /unknown/);
});

test("markup locators retain the visible page number after comments and processing instructions", async () => {
  const html = "<html><body><p><!-- Field: Sequence; Type: LowerRoman; Name: PageNo -->i<!-- Field: /Sequence --></p>"
    + "<p><?same Z?>Z</p><p><![CDATA[A]]></p></body></html>";
  const { snapshot } = await fixture(html);
  assert.deepEqual(snapshot.blocks.map(b => [b.text, b.locator.start, b.locator.end]),
    [["i", html.indexOf("i<!--"), html.indexOf("i<!--") + 1],
     ["Z", html.indexOf("Z</p>"), html.indexOf("Z</p>") + 1],
     ["A", html.indexOf("A]]>"), html.indexOf("A]]>") + 1]]);
});

test("pre-slice archives recover their original byte order without recreating a stored Markdown file",async()=>{
 const {indexMaterialBlocks,blockIndexKey,getMaterialMarkdown}=await import("./markdown.ts");
 const {planMaterialMarkdown}=await import("./document.ts");
 const html="<p>季度 · Operating margin</p><p>"+"Results. ".repeat(8000)+"</p>";
 const {snapshot}=await fixture(html);
 const parsed=parseMaterialHtml(filing,snapshot.documents[0]!,html);
 const technical={...parsed.blocks[0]!,id:"header",kind:"code" as const,text:"Original header"};
 const blocks=[technical,...parsed.blocks];
 const kept=blocks.map((block,n)=>({block,section:n===0?"First":"Business"}));
 const legacy=planMaterialMarkdown(filing,snapshot.documents,parsed.tables,kept,[],[],true);
 const expected=legacy.pieces.map(x=>x.text).join("");
 const index=await indexMaterialBlocks("filing.md",filing,snapshot.documents,parsed.tables,blocks,kept,snapshot.coverage,new Map([["d1","receipt"]]));
 const pinned={...snapshot,...index,toc:legacy.toc,markdown:{key:"filing.md",bytes:legacy.bytes,chars:legacy.chars}};
 for(const block of pinned.blocks)block.range={...legacy.ranges.get(block.id)!,sha256:block.range!.sha256};
 const key="sec-materials/v1/"+filing.ticker+"/"+filing.accession+"/extracted/v1/doc";
 const record={version:pinned.ref.version,receipts:{d1:key},blocks:{header:technical.text}};
 const env={SEC_FILINGS:{get:async (path:string)=>{
   if(path===blockIndexKey(pinned))return new Response(new Response(JSON.stringify(record)).body!.pipeThrough(new CompressionStream("gzip")));
   if(path===key)return new Response(JSON.stringify(parsed));
   assert.equal(path,"filing.md");return null;
 },put:()=>assert.fail("an export must not persist a second copy")}} as unknown as AnalysisEnv;
 assert.equal(await (await getMaterialMarkdown(env,pinned))!.text(),expected);
 const offset=pinned.blocks[1]!.range!.offset;
 const bytes=new Uint8Array(await (await getMaterialMarkdown(env,pinned,{offset,length:11}))!.arrayBuffer());
 assert.deepEqual(bytes,encode(expected).slice(offset,offset+11));
 record.blocks.header="wrong text";
 await assert.rejects(getMaterialMarkdown(env,pinned),/MARKDOWN_BLOCK_MISMATCH/);
 record.receipts.d1="other-company";
 await assert.rejects(getMaterialMarkdown(env,pinned),/MATERIAL_RECEIPT_SCOPE/);
});

test("independent table coverage requires an exact start and a complete range, even with overlapping candidates", async () => {
  const html = `<p>Debt notes</p>${debt}<p>Other debt notes</p>${debt}`;
  const { snapshot } = await fixture(html);
  const makeParsed = () => parseMaterialHtml(filing, snapshot.documents[0]!, html);
  const parsed = makeParsed();
  const tables = parsed.blocks.filter(block => block.kind === "table");
  assert.equal(tables.length, 2);
  const [first, second] = tables;
  const short = { ...first!, locator: { ...first!.locator, end: first!.locator.end! - 1 } };
  const wrongStart = { ...second!, locator: { ...second!.locator, start: second!.locator.start! - 1 } };
  // A shorter range at the same start must not mask a later complete one.
  parsed.blocks.unshift(short);
  verifyMaterialHtmlCoverage(html, parsed);
  assert.equal(parsed.coverage.htmlBaseline?.tables, 2);
  assert.equal(parsed.coverage.htmlBaseline?.mappedTables, 2);
  assert.deepEqual(parsed.coverage.issues, []);

  // Text can still be mapped, but the original exact table range is no longer covered.
  parsed.blocks = parsed.blocks.filter(block => block !== first && block !== second);
  parsed.blocks.push(wrongStart);
  parsed.coverage.issues = [];
  verifyMaterialHtmlCoverage(html, parsed);
  assert.equal(parsed.coverage.htmlBaseline?.mappedTables, 0);
  assert.deepEqual(parsed.coverage.issues.filter(issue => issue.startsWith("INDEPENDENT_HTML_TABLE:")), [
    `INDEPENDENT_HTML_TABLE:${first!.locator.start}`,
    `INDEPENDENT_HTML_TABLE:${second!.locator.start}`,
  ]);
});

test("group-local rowspans preserve period columns, negative amounts and independent rows", async () => {
  const html = '<h2>Balance sheet</h2><p>(USD in millions)</p><table><thead><tr><th>Category</th><th>Item</th><th>September 30, 2026</th></tr></thead><tbody><tr><td rowspan="0">Debt</td><td>Current</td><td>120</td></tr><tr><td>Prior</td><td>(90)</td></tr></tbody><tbody><tr><td>Cash</td><td>Other</td><td>40</td></tr></tbody></table>';
  const { snapshot } = await fixture(html);
  const table = snapshot.tables[0]!;
  assert.deepEqual(table.table.columns, ["Item","September 30, 2026"]);
  assert.deepEqual(table.table.rows.map(r => [r.label, ...r.cells.map(c => c.text)]), [
    ["Debt","Current","120"],["Debt","Prior","(90)"],["Cash","Other","40"]
  ]);
  assert.deepEqual(snapshot.facts.map(f => [f.periodEnd, f.value]), [
    ["2026-09-30",120e6],["2026-09-30",-90e6],["2026-09-30",40e6]
  ]);
  assert.match(filingFullText(snapshot).content, /\[B\] Prior   \[C\] \(90\)/);
});
