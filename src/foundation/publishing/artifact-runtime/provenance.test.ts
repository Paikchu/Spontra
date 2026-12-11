import assert from "node:assert/strict";
import test from "node:test";
import { exportMaterialWorkspaceFiles } from "../../filing-material/export.ts";
import type { MaterialSnapshot } from "../../filing-material/contract.ts";
import { SEC_DOMAIN } from "../../sec-archive/sec-sources.ts";
import type { ArtifactDocument } from "../artifact-contract.ts";
import { checkBlock } from "./html.ts";
import { extractArtifactTranslation } from "./localization.ts";

const DOC_URL = `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`;

function sampleSnapshot(): MaterialSnapshot {
  return {
    format: "filing-material.index.v2",
    ref: { ticker: "TEST", accession: "0009999999-26-000001", version: "1" },
    filing: {
      ticker: "TEST",
      accession: "0009999999-26-000001",
      cik: "0009999999",
      form: "10-Q",
      filedAt: "2026-05-01",
      reportDate: "2026-03-31",
      companyName: "Test Corp",
      primaryDocument: "filing.htm",
      documentUrl: DOC_URL,
      indexUrl: `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/index.json`,
    },
    createdAt: "2026-05-02T00:00:00.000Z",
    documents: [],
    blocks: [
      {
        id: "b1",
        documentId: "d1",
        filename: "filing.htm",
        sourceUrl: DOC_URL,
        title: "Consolidated Statements of Operations",
        path: ["Financial Statements", "Income Statement"],
        kind: "table",
        tableId: "t1",
        locator: { start: 0, end: 100, page: 4 },
        range: null,
        storage: "inline",
        text: "Revenue 1200; Operating Income 300",
      },
    ],
    tables: [
      {
        tableId: "t1",
        documentId: "d1",
        title: "Consolidated Statements of Operations",
        description: "Quarterly income statement",
        filename: "filing.htm",
        csvKey: "csv/t1.csv",
        csv: "Line Item,Q1 2026\nRevenue,1200\nOperating Income,300\n",
        sha256: "abc",
        sourceUrl: `${DOC_URL}#income`,
        anchor: "income",
        form: "10-Q",
        filedAt: "2026-05-01",
        reportDate: "2026-03-31",
        table: {
          unit: "USDm",
          columns: ["Q1 2026"],
          rows: [
            { label: "Revenue", path: [], cells: [{ text: "$1,200", value: 1200 }] },
            { label: "Operating Income", path: [], cells: [{ text: "$300", value: 300 }] },
          ],
          notes: [],
          xbrlBlock: null,
        },
      },
    ],
    facts: [
      {
        factId: "f1",
        passageId: "b1",
        ordinal: 0,
        row: 0,
        col: 0,
        label: "Total Revenue",
        concept: "Revenues",
        dimensions: "",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        periodMonths: 3,
        value: 1200,
        shown: "$1,200m",
        unit: "USDm",
        tagged: true,
      },
      {
        factId: "f2",
        passageId: "b1",
        ordinal: 1,
        row: 1,
        col: 0,
        label: "Operating Income",
        concept: "OperatingIncomeLoss",
        dimensions: "",
        periodStart: "2026-01-01",
        periodEnd: "2026-03-31",
        periodMonths: 3,
        value: 300,
        shown: "$300m",
        unit: "USDm",
        tagged: true,
      },
    ],
    markdown: { key: "md/1.md", bytes: 40, chars: 40 },
    toc: [{ anchor: "income", title: "Income Statement", chars: 40, offset: 0 }],
    coverage: {
      expectedDocuments: 1,
      archivedDocuments: 1,
      documents: [],
      sourceBlocks: 1,
      retainedBlocks: 1,
      duplicates: [],
      excluded: [],
      tableCells: 2,
      checkedCells: 2,
      issues: [],
    },
  };
}

test("exportMaterialWorkspaceFiles builds deterministic filing workspace and SEC provenance records", () => {
  const exported = exportMaterialWorkspaceFiles(sampleSnapshot());
  assert.deepEqual(exported.validSourceRefs, ["f1", "f2", "t1", "b1"]);

  const f1 = exported.sourceProvenance.f1!;
  assert.equal(f1.origin, "source");
  assert.equal(f1.url, `${DOC_URL}#income`);
  assert.equal(f1.valueBase, 1_200_000_000);
  assert.equal(f1.statement, "Consolidated Statements of Operations");

  const paths = exported.files.map((f) => f.path);
  assert.ok(paths.includes("/workspace/in/filing/manifest.json"));
  assert.ok(paths.includes("/workspace/in/filing/facts.jsonl"));
  assert.ok(paths.includes("/workspace/in/filing/sources.json"));
  assert.ok(paths.some((p) => p.startsWith("/workspace/in/filing/tables/") && p.endsWith(".csv")));
  assert.ok(paths.some((p) => p.startsWith("/workspace/in/filing/sections/") && p.endsWith(".md")));
});

test("checkBlock enforces data-origin when requireDataOrigin=true and separates source vs computed refs", () => {
  const ctx = {
    sourceUrl: (id: string) => (id === "f1" ? DOC_URL : undefined),
    isComputedRef: (id: string) => id === "calc_op_margin",
    charts: new Set<string>(),
    requireDataOrigin: true,
  };

  const valid = checkBlock(
    `<p>Revenue was <data value="1200" data-ref="f1" data-origin="source">\$1,200m</data> with operating margin of <data value="25" data-ref="calc_op_margin" data-origin="computed">25.0%</data>.</p>`,
    ctx,
  );
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(valid.sources, ["f1"]);
  assert.equal(valid.claims.length, 2);
  assert.deepEqual(valid.claims[0], { kind: "figure", ref: "f1", value: 1200, shown: "$1,200m", origin: "source" });
  assert.deepEqual(valid.claims[1], { kind: "figure", ref: "calc_op_margin", value: 25, shown: "25.0%", origin: "computed" });

  const missingOrigin = checkBlock(`<p><data value="1200" data-ref="f1">\$1,200m</data></p>`, ctx);
  assert.match(missingOrigin.errors[0] ?? "", /needs data-origin="source" or "computed"/);

  const missingComputed = checkBlock(`<p><data value="25" data-ref="calc_unknown" data-origin="computed">25%</data></p>`, ctx);
  assert.match(missingComputed.errors[0] ?? "", /no verified computation record found/);
});

test("extractArtifactTranslation localizes reader labels in dataProvenance without mutating audit fields", () => {
  const doc: ArtifactDocument = {
    schema: "spontra.artifact.v2" as ArtifactDocument["schema"],
    kind: "filing-report",
    ticker: "TEST",
    subject: "0009999999-26-000001",
    version: 1,
    lang: "en",
    title: "Quarterly Filing Summary",
    blocks: [
      {
        id: "summary",
        title: "Summary",
        html: `<p>Revenue reached <data value="1200" data-ref="f1" data-origin="source">\$1,200m</data> with margin <data value="25" data-ref="calc_margin" data-origin="computed">25.0%</data>.</p>`,
        sources: ["f1"],
        state: "passed",
      },
    ],
    charts: [],
    sources: [{ id: "f1", title: "10-Q Filing", url: DOC_URL, kind: "sec" }],
    dataProvenance: {
      f1: {
        origin: "source",
        ref: "f1",
        label: "Total Revenue",
        filingLabel: "10-Q (2026-05-01)",
        statement: "Consolidated Statements of Operations",
        period: "3 months to 2026-03-31",
        shown: "$1,200m",
        unit: "USDm",
        valueBase: 1_200_000_000,
        url: DOC_URL,
        locator: "#income",
      },
      calc_margin: {
        origin: "computed",
        ref: "calc_margin",
        label: "Operating Margin",
        value: 25,
        unit: "percent",
        codeSnippet: "round((f2 / f1) * 100, 2)",
        scriptPath: "out/calc.py",
        verified: true,
        inputs: [{ ref: "f2", label: "Operating Income", shown: "$300m", url: DOC_URL }],
      },
    },
  };

  const plan = extractArtifactTranslation(doc);
  const provUnitIds = plan.units.filter((u) => u.id.startsWith("prov:")).map((u) => u.id);
  assert.ok(provUnitIds.some((id) => id.startsWith("prov:f1:label:")));
  assert.ok(provUnitIds.some((id) => id.startsWith("prov:calc_margin:label:")));
  assert.ok(provUnitIds.some((id) => id.startsWith("prov:calc_margin:in:0:label:")));

  const map = new Map<string, string>();
  for (const unit of plan.units) {
    map.set(unit.id, `ZH(${unit.text})`);
  }
  const translated = plan.apply(map);
  assert.equal(translated.lang, "zh-CN");
  const tf1 = translated.dataProvenance?.f1;
  assert.ok(tf1 && tf1.origin === "source");
  assert.equal(tf1.label, "ZH(Total Revenue)");
  assert.equal(tf1.url, DOC_URL);
  assert.equal(tf1.shown, "$1,200m");
  assert.equal(tf1.valueBase, 1_200_000_000);

  const tCalc = translated.dataProvenance?.calc_margin;
  assert.ok(tCalc && tCalc.origin === "computed");
  assert.equal(tCalc.label, "ZH(Operating Margin)");
  assert.equal(tCalc.codeSnippet, "round((f2 / f1) * 100, 2)");
  assert.equal(tCalc.value, 25);
  assert.equal(tCalc.verified, true);
  assert.equal(tCalc.inputs[0]?.label, "ZH(Operating Income)");
  assert.equal(tCalc.inputs[0]?.url, DOC_URL);
});
