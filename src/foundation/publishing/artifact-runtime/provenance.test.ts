import assert from "node:assert/strict";
import test from "node:test";
import { SEC_DOMAIN } from "../../sec-archive/sec-sources.ts";
import type { ArtifactDocument } from "../artifact-contract.ts";
import { checkBlock } from "./html.ts";
import { extractArtifactTranslation } from "./localization.ts";

const DOC_URL = `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`;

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
