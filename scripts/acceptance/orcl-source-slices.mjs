/** Pinned public EDGAR smoke test. Pass a folder containing <accession>/<filename> for an offline replay. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { materialEdgarReader } from "../../src/foundation/sec-archive/index.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../src/foundation/sec-archive/sec-sources.ts";
import { decodeSourceText } from "../../src/foundation/filing-material/codec.ts";
import { verifyMaterialHtmlCoverage } from "../../src/foundation/filing-material/coverage.ts";
import { parseMaterialHtml } from "../../src/foundation/filing-material/runtime.ts";
import { buildSourceSlices } from "../../src/foundation/filing-material/slices.ts";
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
  ["10-Q", "0001193125-26-389274", "2026-09-11", "2026-08-31", "orcl-20260831.htm", 51],
  ["8-K", "0001193125-26-387905", "2026-09-10", "2026-09-10", "orcl-20260910.htm", 6],
  ["EX-99.1", "0001193125-26-387905", "2026-09-10", "2026-09-10", "orcl-ex99_1.htm", 11],
  ["10-Q", "0001193125-26-101045", "2026-03-11", "2026-02-28", "orcl-20260228.htm", 52],
  ["10-K", "0001193125-26-277521", "2026-06-22", "2026-05-31", "orcl-20260531.htm", 87],
];

for (const [type, accession, filedAt, reportDate, filename, tables] of documents) {
  const url = secArchiveDocumentUrl(secArchiveRoot(1341439, accession), filename);
  const bytes = folder ? await readFile(join(folder, accession, filename))
    : new Uint8Array(await (await reader.document(url)).arrayBuffer());
  const html = decodeSourceText(bytes);
  const source = { id: "d" + (await sha256(url)).slice(0, 24), filename, type, url, contentType: "text/html",
    rawKey: filename, bytes: bytes.length, sha256: await sha256(bytes), container: null };
  const filing = { ticker: "ORCL", accession, form: type === "EX-99.1" ? "8-K" : type, filedAt, reportDate,
    primaryDocument: type === "EX-99.1" ? "orcl-20260910.htm" : filename, documentUrl: url };
  const parsed = parseMaterialHtml(filing, source, html);
  verifyMaterialHtmlCoverage(html, parsed);
  assert.deepEqual(parsed.coverage.issues, [], filename);
  const snapshot = { ref: { ticker: filing.ticker, accession, version: source.sha256 }, documents: [source], filing,
    blocks: parsed.blocks.map(block => ({ ...block, storage: "inline", range: null })), facts: parsed.facts, tables: parsed.tables };
  const slices = buildSourceSlices(snapshot);
  const refs = new Set(slices.flatMap(s => s.refs));
  for (const block of parsed.blocks) assert.equal(refs.has(block.id), block.kind !== "code");
  assert.equal(slices.filter(slice => slice.kind === "table").length, tables);
  assert.equal((html.match(/<table\b/gi) ?? []).length, tables);
  const elements = [...html.matchAll(/<ix:nonFraction\b[^>]*>/gi)].filter(m => !/xsi:nil="(?:true|1)"/i.test(m[0]));
  const tagged = parsed.facts.filter(f => f.tagged);
  assert.deepEqual(tagged.map(f => f.sourceLocator.start), elements.map(m => m.index), filename);
  checkTaggedValues(html, tagged);
  const text = slices.map(s => s.content).join("\n");
  assert.doesNotMatch(text, /<ix:|<table\b|<xbrli:|<script\b/i);

  if (reportDate === "2026-08-31") {
    for (const [label, value] of [["Total revenues", 19345e6], ["Net cash provided by operating activities", 23103e6],
      ["Capital expenditures", 28499e6], ["prepayments with significant financing component", 11363e6]]) {
      const fact = tagged.find(f => f.label.endsWith(label) && f.value === value && f.periodMonths === 3 && f.periodEnd === reportDate);
      assert.ok(fact, label);
      assert.ok(slices.find(s => s.refs.includes(fact.passageId))?.content.includes(fact.shown));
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
  if (type === "EX-99.1") {
    assert.match(text, /FY2026\[1\]/);
    assert.match(text, /\$1\.85 and \$1\.93 in USD/);
    assert.ok(slices.some(s => s.kind === "table" && s.content.includes("1.56") && s.content.includes("1.92")));
  }
  console.log(JSON.stringify({ filename, tables, slices: slices.length, tagged: tagged.length, visibleCharacters: parsed.coverage.htmlBaseline.mappedTextChars }));
}
