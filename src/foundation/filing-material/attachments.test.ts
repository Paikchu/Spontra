import assert from "node:assert/strict";
import test from "node:test";
import { classifyFilingEntry, isSecDerivedNoise } from "./classify.ts";
import { archiveMaterialEntry, loadMaterialManifest } from "./archive.ts";
import { secArchiveRoot } from "../sec-archive/sec-sources.ts";
import { readCachedAttachmentSource, readFilingAttachment } from "./attachment.ts";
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

test("an oversized submission uses the SEC inventory without downloading embedded exhibits", async () => {
  const accession = "0000000011-26-000001", root = secArchiveRoot(11, accession) + "/";
  const filing = {
    ticker: "TEST", accession, cik: "0000000011", form: "424B4", companyName: "Example", reportDate: "",
    primaryDocument: "offer.htm", documentUrl: root + "offer.htm", indexUrl: root + accession + "-index.htm",
    filedAt: "2026-06-12",
  };
  const receipt = { first: async () => null, run: async () => ({}) };
  const makeEnv = () => ({
    SEC_FILINGS: mockR2().bucket, SEC_USER_AGENT: "test",
    DB: { prepare: () => ({ bind: () => receipt }) },
  }) as unknown as AnalysisEnv;
  const header = accession + "-index-headers.html";
  const names = ["offer.htm", "exhibit.jpg", accession + ".txt"];
  const rows = names.map((name, i) => '<tr><td></td><td>document</td><td><a href="' + name
    + '">' + name + '</a></td><td>' + ["424B4","GRAPHIC",""][i] + '</td><td>' + [142,30e6,42e6][i] + '</td></tr>');
  const requests: string[] = [];
  let count = 2;
  const fetcher: typeof fetch = async url => {
    const name = String(url).slice(root.length);
    requests.push(name);
    if (name === "index.json") return Response.json({ directory: { item: [...names, header].map(name => ({ name })) } });
    if (name.endsWith("-index.htm")) return new Response(rows.join(""));
    if (name === header) return new Response("<ACCESSION-NUMBER>" + accession + "\n<PUBLIC-DOCUMENT-COUNT>" + count
      + "\n&lt;FILENAME&gt;offer.htm\n&lt;FILENAME&gt;exhibit.jpg\n");
    if (name === "offer.htm") return new Response("<html>full offering</html>", { headers: { "content-type": "text/html" } });
    throw new Error("unexpected request " + name);
  };
  const env = makeEnv();
  const manifest = await loadMaterialManifest(env, filing, { fetcher, delayMs: 0 });
  assert.deepEqual(manifest.entries.map(e => e.filename), ["offer.htm"]);
  assert.equal(manifest.attachments?.[0]?.tier, "lazy-image");
  assert.equal(manifest.attachments?.[0]?.start, null);
  assert.equal(manifest.submission.filename, header);
  assert.equal(manifest.inventory.excluded.find(e => e.filename.endsWith(".txt"))?.reason, "indexed-as-individual-files");
  const primary = await archiveMaterialEntry(env, manifest, manifest.entries[0]!, async () => assert.fail(), { fetcher });
  assert.equal(await (await env.SEC_FILINGS.get(primary.rawKey))?.text(), "<html>full offering</html>");
  assert.deepEqual(requests, [accession + "-index.htm", "index.json", header, "offer.htm"]);
  count++;
  await assert.rejects(loadMaterialManifest(makeEnv(), filing, { fetcher, delayMs: 0 }), /SUBMISSION_INDEX_INCOMPLETE/);

  // Some SEC indexes omit the generated viewer pages and count an extra zip
  // in the public document tally. The header and directory still agree by name.
  let viewer = "R1.htm";
  const legacy: typeof fetch = async url => {
    const name = String(url).slice(root.length);
    if (name === "index.json") return Response.json({ directory: {
      item: [...names, header, accession + ".zip", accession + "-index.json", viewer].map(name => ({ name })),
    } });
    if (name === header) return new Response("<ACCESSION-NUMBER>" + accession + "\n<PUBLIC-DOCUMENT-COUNT>4\n"
      + ["offer.htm", "exhibit.jpg", "R1.htm"].map(f => "<DOCUMENT>\n<FILENAME>" + f + "\n</DOCUMENT>").join("\n")
      + "\n</SEC-DOCUMENT>");
    return fetcher(url);
  };
  const checked = await loadMaterialManifest(makeEnv(), filing, { fetcher: legacy, delayMs: 0 });
  assert.deepEqual(checked.entries.map(e => e.filename), ["offer.htm"]);
  assert.ok(checked.inventory.excluded.some(e => e.filename === "R1.htm"));
  viewer = "undisclosed-contract.htm";
  await assert.rejects(loadMaterialManifest(makeEnv(), filing, { fetcher: legacy, delayMs: 0 }), /SUBMISSION_INDEX_INCOMPLETE/);
});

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
