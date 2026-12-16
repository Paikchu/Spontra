/** Pinned public EDGAR smoke test. Pass a folder containing <accession>/<filename> for an offline replay. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { materialEdgarReader } from "../../src/foundation/sec-archive/index.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../src/foundation/sec-archive/sec-sources.ts";
import { decodeSourceText } from "../../src/foundation/filing-material/codec.ts";
import { verifyMaterialHtmlCoverage } from "../../src/foundation/filing-material/coverage.ts";
import { parseMaterialHtml } from "../../src/foundation/filing-material/runtime.ts";
import { filingFullText } from "../../src/foundation/filing-material/fulltext.ts";
import { readingPages } from "../../src/ai/pi/reading.ts";
import { readFilingOriginal } from "../../src/foundation/filing-material/original.ts";
import { sha256 } from "../../src/lib/sha256.ts";

// Independent checks for the transforms and dates actually used by these filings.
// Parse the literal tags a second way so matching counts alone cannot hide sign or period mistakes.
function checkTaggedValues(html, tagged) {
  const attribute = (text, key) => text.match(new RegExp('\\b' + key + '="([^"]+)"', "i"))?.[1];
  const contexts = new Map([...html.matchAll(/<xbrli:context\b[^>]*>[\s\S]*?<\/xbrli:context>/gi)]
    .map(([xml]) => [attribute(xml, "id"), xml]));
  const words = new Map([["no", 0], ["none", 0], ["one", 1], ["three", 3]]);
  for (const fact of tagged) {
    const xml = html.slice(fact.sourceLocator.start, fact.sourceLocator.end);
    assert.match(xml, /^<ix:nonFraction\b[\s\S]*<\/ix:nonFraction>$/i);
    assert.equal(fact.concept, attribute(xml, "name"));
    const context = contexts.get(attribute(xml, "contextRef"));
    assert.ok(context);
    assert.equal(fact.periodStart, context.match(/<xbrli:startDate>([^<]+)/i)?.[1] ?? null);
    assert.equal(fact.periodEnd, context.match(/<xbrli:(?:endDate|instant)>([^<]+)/i)?.[1] ?? null);
    const raw = xml.replace(/<[^>]*>/g, "").trim();
    const format = attribute(xml, "format");
    const number = format === "ixt:fixed-zero" ? 0
      : format === "ixt-sec:numwordsen" ? words.get(raw.toLowerCase())
        : Number(raw.replace(/[,\s]/g, ""));
    assert.ok(Number.isFinite(number), raw);
    const signed = attribute(xml, "sign") === "-" ? -number : number;
    const expected = signed * 10 ** Number(attribute(xml, "scale") ?? 0);
    assert.ok(Math.abs(fact.value - expected) <= Math.max(Math.abs(expected), 1) * 1e-12, fact.factId);
  }
}

const folder = process.argv[2];
const config = await readFile(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
const contact = process.env.SEC_USER_AGENT || /"SEC_USER_AGENT":\s*"([^"]+)"/.exec(config)?.[1];
const reader = folder ? null : materialEdgarReader(contact ?? "");
const documents = [
  ["10-Q", "0001193125-26-497485", "2026-12-15", "2026-11-30", "orcl-20261130.htm", 52],
  ["8-K", "0001193125-26-495937", "2026-12-14", "2026-12-14", "orcl-20261214.htm", 6],
  ["EX-99.1", "0001193125-26-495937", "2026-12-14", "2026-12-14", "orcl-ex99_1.htm", 16],
  ["10-Q", "0001193125-26-389274", "2026-09-11", "2026-08-31", "orcl-20260831.htm", 51],
  ["8-K", "0001193125-26-387905", "2026-09-10", "2026-09-10", "orcl-20260910.htm", 6],
  ["EX-99.1", "0001193125-26-387905", "2026-09-10", "2026-09-10", "orcl-ex99_1.htm", 11],
  ["10-Q", "0001193125-26-101045", "2026-03-11", "2026-02-28", "orcl-20260228.htm", 52],
  ["10-K", "0001193125-26-277521", "2026-06-22", "2026-05-31", "orcl-20260531.htm", 87],
];

const selected = new Set(process.argv.slice(3));
for (const id of selected) assert.ok(documents.some(d => d[1] === id), "Unrecognized fixture " + id);
for (const [type, accession, filedAt, reportDate, filename, tables] of documents) {
  if (selected.size && !selected.has(accession)) continue;
  const url = secArchiveDocumentUrl(secArchiveRoot(1341439, accession), filename);
  const bytes = folder ? await readFile(join(folder, accession, filename))
    : new Uint8Array(await (await reader.document(url)).arrayBuffer());
  const html = decodeSourceText(bytes);
  const source = { id: "d" + (await sha256(url)).slice(0, 24), filename, type, url, contentType: "text/html",
    rawKey: filename, bytes: bytes.length, sha256: await sha256(bytes), container: null };
  const filing = { ticker: "ORCL", accession, form: type === "EX-99.1" ? "8-K" : type, filedAt, reportDate,
    primaryDocument: type === "EX-99.1" ? "orcl-" + filedAt.replaceAll("-", "") + ".htm" : filename, documentUrl: url };
  const parsed = parseMaterialHtml(filing, source, html);
  verifyMaterialHtmlCoverage(html, parsed);
  assert.deepEqual(parsed.coverage.issues, [], filename);
  const snapshot = { ref: { ticker: filing.ticker, accession, version: source.sha256 }, documents: [source], filing,
    blocks: parsed.blocks.map(block => ({ ...block, storage: "inline", range: null })), facts: parsed.facts, tables: parsed.tables };
  const { content: text, refs } = filingFullText(snapshot);
  const pages = readingPages(text);
  assert.equal(pages.join(""), text);
  let offset = 0;
  for (const b of snapshot.blocks) {
    if (b.kind === "code") continue;
    const start = text.indexOf("[" + b.id + "]", offset);
    assert.ok(start >= offset, b.id);
    offset = start + b.id.length + 2;
    const original = b.readingText ?? b.text;
    assert.equal(text.indexOf(original, offset), offset + (b.kind === "table" ? 2 : 1));
    offset += original.length;
  }
  for (const block of parsed.blocks) assert.equal(refs.has(block.id), block.kind !== "code");
  assert.equal(snapshot.blocks.filter(b => b.kind === "table").length, tables);
  assert.equal((html.match(/<table\b/gi) ?? []).length, tables);
  const elements = [...html.matchAll(/<ix:nonFraction\b[^>]*>/gi)].filter(m => !/xsi:nil="(?:true|1)"/i.test(m[0]));
  const tagged = parsed.facts.filter(f => f.tagged);
  assert.deepEqual(tagged.map(f => f.sourceLocator.start), elements.map(m => m.index), filename);
  checkTaggedValues(html, tagged);
  assert.doesNotMatch(text, /<ix:|<table\b|<xbrli:|<script\b/i);

  if (reportDate === "2026-11-30") {
    for (const [label, months, amount] of [["Total revenues", 3, 22089e6], ["Net cash provided by operating activities", 6, 29510e6], ["Capital expenditures", 6, 59324e6]]) {
      assert.ok(tagged.some(f => f.label.endsWith(label) && f.value === amount && f.periodMonths === months && f.periodEnd === reportDate), label);
    }
    assert.match(text, /\$638 billion/);
  }
  if (reportDate === "2026-08-31") {
    for (const [label, value] of [["Total revenues", 19345e6], ["Net cash provided by operating activities", 23103e6],
      ["Capital expenditures", 28499e6], ["prepayments with significant financing component", 11363e6]]) {
      const fact = tagged.find(f => f.label.endsWith(label) && f.value === value && f.periodMonths === 3 && f.periodEnd === reportDate);
      assert.ok(fact, label);
      assert.ok(snapshot.blocks.find(b => b.id === fact.passageId)?.readingText.includes(fact.shown));
      const original = await readFilingOriginal({ SEC_FILINGS: { get: async key => {
        assert.equal(key, filename);
        return new Response(bytes);
      } } }, [snapshot], { ref: fact.factId });
      assert.ok(original.text.includes(fact.shown));
      assert.match(original.text, /scale="6"/);
    }
    assert.match(text, /\$664 billion/);
    assert.match(text, /\$11\.4 billion of prepayments/);
  }
  if (type === "EX-99.1" && filedAt === "2026-12-14") {
    assert.match(text, /approximately negative \$5 billion/);
    assert.equal(snapshot.blocks.filter(b => b.kind === "image").length, 3);
  }
  if (type === "EX-99.1" && filedAt === "2026-09-10") {
    assert.match(text, /FY2026\[1\]/);
    assert.match(text, /\$1\.85 and \$1\.93 in USD/);
    assert.ok(snapshot.blocks.some(s => s.kind === "table" && s.readingText.includes("1.56") && s.readingText.includes("1.92")));
  }
  console.log(JSON.stringify({ accession, filename, tables, pages: pages.length, characters: text.length, tagged: tagged.length, visibleCharacters: parsed.coverage.htmlBaseline.mappedTextChars }));
}
