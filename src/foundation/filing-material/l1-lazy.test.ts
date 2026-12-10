import assert from "node:assert/strict";
import test from "node:test";
import { classifyFilingEntry, isSecDerivedNoise } from "./classify.ts";
import { readFilingReadable } from "./readable.ts";
import { listFilingAttachments, readCachedAttachmentSource, readFilingAttachment } from "./attachment.ts";
import type { MaterialSnapshot } from "./contract.ts";
import type { AnalysisEnv } from "../../operations.ts";

function mockR2() {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const wrap = (bytes: Uint8Array) => ({
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
    text: async () => new TextDecoder("utf-8").decode(bytes),
  });
  return {
    store,
    bucket: {
      head: async (key: string) => (store.has(key) ? { key } : null),
      get: async (key: string, opts?: { range?: { offset: number; length: number } }) => {
        const entry = store.get(key);
        if (!entry) return null;
        if (opts?.range) {
          const slice = entry.bytes.subarray(opts.range.offset, opts.range.offset + opts.range.length);
          return wrap(slice);
        }
        return wrap(entry.bytes);
      },
      put: async (key: string, value: string | Uint8Array | ArrayBuffer, opts?: { httpMetadata?: { contentType?: string }; onlyIf?: { etagDoesNotMatch?: string } }) => {
        if (opts?.onlyIf?.etagDoesNotMatch === "*" && store.has(key)) return null;
        const bytes = typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
        store.set(key, { bytes, contentType: opts?.httpMetadata?.contentType });
        return { key };
      },
    },
  };
}

test("classifyFilingEntry & isSecDerivedNoise separate 10-Q/8-K hot files, lazy attachments, and SEC noise", () => {
  const tenQ = { form: "10-Q", primaryDocument: "acme-20260831.htm" };
  assert.equal(classifyFilingEntry(tenQ, { filename: "acme-20260831.htm", type: "10-Q" }), "eager");
  assert.equal(isSecDerivedNoise("R14.htm", "SEC-DIRECTORY", tenQ.primaryDocument), "sec-generated-xbrl-viewer");
  assert.equal(classifyFilingEntry(tenQ, { filename: "R56.htm", type: "SEC-DIRECTORY" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "FilingSummary.xml", type: "XML" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "report.css", type: "XML" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "Show.js", type: "XML" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "acme-20260831.xsd", type: "EX-101.SCH" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "0001-26-000001-xbrl.zip", type: "ZIP" }), "exclude");
  assert.equal(classifyFilingEntry(tenQ, { filename: "acme-ex10_07.htm", type: "EX-10.07" }), "lazy-exhibit");
  assert.equal(classifyFilingEntry(tenQ, { filename: "investor-deck.pdf", type: "EX-99.1" }), "lazy-pdf");
  assert.equal(classifyFilingEntry(tenQ, { filename: "campus-photo.png", type: "GRAPHIC" }), "lazy-image");
  assert.equal(classifyFilingEntry(tenQ, { filename: "supporting-schedules.zip", type: "ZIP" }), "lazy-archive");

  const eightK = { form: "8-K", primaryDocument: "acme-8k.htm" };
  assert.equal(classifyFilingEntry(eightK, { filename: "acme-8k.htm", type: "8-K" }), "eager");
  assert.equal(classifyFilingEntry(eightK, { filename: "acme-ex99_1.htm", type: "EX-99.1" }), "eager");
  assert.equal(classifyFilingEntry(eightK, { filename: "acme-ex99_2.pdf", type: "EX-99.2" }), "lazy-pdf");
  assert.equal(classifyFilingEntry(eightK, { filename: "acme-ex10_1.htm", type: "EX-10.1" }), "lazy-exhibit");
});

test("readFilingReadable opens with primary content and compact attachments-index (no archive-file spam)", async () => {
  const r2 = mockR2();
  const snapshot: MaterialSnapshot = {
    format: "filing-material.index.v2",
    ref: { ticker: "ACME", accession: "0001-26-000001", version: "v1" },
    filing: {
      ticker: "ACME", accession: "0001-26-000001", cik: "0000000001", form: "10-Q",
      filedAt: "2026-09-11", reportDate: "2026-08-31", companyName: "Acme Corp",
      primaryDocument: "acme-20260831.htm", documentUrl: "https://example.sec/acme.htm", indexUrl: "https://example.sec/index.htm",
    },
    createdAt: "2026-09-11T00:00:00.000Z",
    documents: [
      { id: "dsub", filename: "0001-26-000001.txt", type: "SUBMISSION", url: "https://example.sec/sub.txt", contentType: "text/plain", rawKey: "sec-materials/v1/sources/sub", sha256: "subsha", bytes: 500, container: null },
      { id: "dprim", filename: "acme-20260831.htm", type: "10-Q", url: "https://example.sec/acme.htm", contentType: "text/html", rawKey: "sec-materials/v1/sources/prim", sha256: "primsha", bytes: 200, container: null },
    ],
    blocks: [
      { id: "bprim1", documentId: "dprim", filename: "acme-20260831.htm", sourceUrl: "https://example.sec/acme.htm", title: "Revenue Overview", path: ["MD&A"], kind: "paragraph", storage: "inline", text: "Total revenue increased 18% YoY to $12.4 billion.", tableId: null, locator: { start: 0, end: 48, page: null }, range: null },
    ],
    tables: [],
    facts: [],
    markdown: { key: "sec-materials/v1/ACME/0001-26-000001/v1/filing.md", bytes: 48, chars: 48 },
    toc: [{ anchor: "bprim1", title: "Revenue Overview", chars: 48, offset: 0, kind: "primary" }],
    coverage: { expectedDocuments: 2, archivedDocuments: 2, documents: [], sourceBlocks: 1, retainedBlocks: 1, duplicates: [], excluded: [], tableCells: 0, checkedCells: 0, issues: [] },
    attachments: [
      { id: "att_1234567890abcdef", filename: "acme-ex10_07.htm", type: "EX-10.07", description: "Revolving Credit Agreement", contentType: "text/html", url: "https://example.sec/ex10.htm", bytes: 2048, start: 100, end: 500, container: null, tier: "lazy-exhibit" },
    ],
  };

  const page = await readFilingReadable({ SEC_FILINGS: r2.bucket }, snapshot);
  const kinds = page.entries.map(e => ("kind" in e ? e.kind : "text"));
  assert.equal(kinds.includes("archive-file"), false);
  assert.equal(kinds.includes("attachments-index"), true);
  assert.equal(page.entries.some(e => e.kind === "paragraph" && e.text.includes("$12.4 billion")), true);
  assert.equal(listFilingAttachments(snapshot).length, 1);
});

test("readFilingAttachment slices submission R2 range lazily, extracts HTML/tables, caches result, and supports source reconstruction", async () => {
  const r2 = mockR2();
  const prefix = "HEADER_PADDING_";
  const exhibitHtml = "<html><body><h1>Exhibit 10.7</h1><p>Facility size is $4,500 million maturing in 2030.</p></body></html>";
  const fullSubmission = new TextEncoder().encode(prefix + exhibitHtml);
  await r2.bucket.put("sec-materials/v1/sources/sub", fullSubmission);

  const snapshot: MaterialSnapshot = {
    format: "filing-material.index.v2",
    ref: { ticker: "ACME", accession: "0001-26-000001", version: "v1" },
    filing: {
      ticker: "ACME", accession: "0001-26-000001", cik: "0000000001", form: "10-Q",
      filedAt: "2026-09-11", reportDate: "2026-08-31", companyName: "Acme Corp",
      primaryDocument: "acme-20260831.htm", documentUrl: "https://example.sec/acme.htm", indexUrl: "https://example.sec/index.htm",
    },
    createdAt: "2026-09-11T00:00:00.000Z",
    documents: [
      { id: "dsub", filename: "0001-26-000001.txt", type: "SUBMISSION", url: "https://example.sec/sub.txt", contentType: "text/plain", rawKey: "sec-materials/v1/sources/sub", sha256: "subsha", bytes: fullSubmission.byteLength, container: null },
    ],
    blocks: [],
    tables: [],
    facts: [],
    markdown: { key: "m", bytes: 0, chars: 0 },
    toc: [],
    coverage: { expectedDocuments: 1, archivedDocuments: 1, documents: [], sourceBlocks: 0, retainedBlocks: 0, duplicates: [], excluded: [], tableCells: 0, checkedCells: 0, issues: [] },
    attachments: [
      { id: "att_ex1007", filename: "acme-ex10_07.htm", type: "EX-10.07", description: "Credit Facility", contentType: "text/html", url: "https://example.sec/ex10_07.htm", bytes: exhibitHtml.length, start: prefix.length, end: fullSubmission.byteLength, container: null, tier: "lazy-exhibit" },
    ],
  };

  const env = { SEC_FILINGS: r2.bucket } as unknown as AnalysisEnv;
  const result = await readFilingAttachment(env, snapshot, { filename: "acme-ex10_07.htm" });
  assert.equal(result.mode, "html");
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0]!.sourceId, "att_ex1007#c1");
  assert.match(result.text, /\$4,500 million/);

  const reconstructed = await readCachedAttachmentSource(env, result.cacheKey, "att_ex1007#c1");
  assert.ok(reconstructed);
  assert.match(reconstructed.text, /Facility size is \$4,500 million/);
});
