import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactDocument } from "../artifact-contract.ts";
import { localizeBoundFigure } from "./chart-localization.ts";
import { extractArtifactTranslation } from "./localization.ts";

function report(html: string): ArtifactDocument {
  return {
    schema: "analysis-artifact.v1", kind: "filing-report", ticker: "TEST", subject: "quarter",
    version: 1, lang: "en", title: "TEST", sources: [], charts: [],
    blocks: [{ id: "summary", title: "TEST", html, state: "passed", sources: [] }],
  };
}

const cash = '<data data-ref="fact" data-unit="USD" data-origin="source" value="-34972000000">-$34.97B</data>';
const rate = '<data value="25" data-origin="computed" data-ref="calc" data-unit="percent">25%</data>';

test("typed figures are indivisible, preserve audit attributes and format from exact values", () => {
  const source = report(`<p>Cash was ${cash} and margin was ${rate}.</p>`);
  const plan = extractArtifactTranslation(source);
  const unit = plan.units[0]!;
  assert.equal(unit.text, "Cash was {x0} and margin was {x1}.");
  assert.deepEqual(unit.values, { "{x0}": "-$34.97B", "{x1}": "25%" });
  const html = plan.apply(new Map([[unit.id, "现金为{x0}，利润率为{x1}。"]])).blocks[0]!.html;
  assert.equal(html, `<p>现金为${cash.replace("-$34.97B", "−349.72亿美元")}，利润率为${rate}。</p>`);
  assert.ok(source.blocks[0]!.html.includes("-$34.97B"));
});

test("reject changed order, lost amounts, injected currency, sign, multiplier or numeric text", () => {
  const plan = extractArtifactTranslation(report(`<p>Cash was ${cash} and margin was ${rate}.</p>`));
  for (const text of [
    "现金为{x1}，利润率为{x0}。", "现金为{x0}。", "现金为{x0}，利润率为{x1}{x1}。",
    "现金为－{x0}，利润率为{x1}。", "现金为{x0}万美元，利润率为{x1}。", "现金为{x0}，利润率为负{x1}。",
    "现金为{x0}美元，利润率为{x1}。", "现金为{x0}，利润率为{x1}%。", "现金为{x0}，利润率为{x1}，另增９亿美元。",
    "现金为{x0}，利润率为{x1}，另增一亿美元。", "现金为（{x0}），利润率为{x1}。",
  ]) assert.throws(() => plan.apply(new Map([[plan.units[0]!.id, text]])), /figure|placeholder|scale|amounts|inline structure/, text);
});

test("legacy labels, accounting negatives, durations and trillion scales remain unambiguous", () => {
  const doc = report('<p>9M free cash flow was <data data-ref="f" value="-34972000000">$(34,972)M</data> at a $1T target.</p>');
  doc.charts.push({ id: "a", title: "9M FCF", points: [], svg: '<svg><text>$(34,972)M</text><text>$1T</text></svg>' });
  const plan = extractArtifactTranslation(doc);
  const translated = plan.apply(new Map(plan.units.map(u => [u.id, u.text.replace("free cash flow was", "自由现金流为").replace("at a", "对比").replace("target", "目标")])));
  assert.match(translated.blocks[0]!.html, /前9个月 自由现金流为 .*−349\.72亿美元.*1万亿美元/);
  assert.equal(translated.charts[0]!.title, "前9个月 FCF");
  assert.equal(translated.charts[0]!.svg, "<svg><text>−349.72亿美元</text><text>1万亿美元</text></svg>");
  const textPlan = extractArtifactTranslation(report("<p>9M free cash flow $(34,972)M, ARR $1T, capex $90–95B, reversal ($475M), $9M.</p>"));
  const text = textPlan.apply(new Map(textPlan.units.map(u => [u.id, u.text]))).blocks[0]!.html;
  assert.equal(text, "<p>前9个月 free cash flow −349.72亿美元, ARR 1万亿美元, capex 900亿美元–950亿美元, reversal −4.75亿美元, 900万美元.</p>");
});

test("unit-based rendering covers percentage points, dollars per share and other units", () => {
  for (const [raw, unit, formatted] of [
    ["1234", "USDm", "12.34亿美元"], ["-4.5", "USD/shares", "−4.5美元/股"], ["3.25", "EURb", "32.5亿欧元"],
    ["3", "weeks", "3周"], ["9", "sharesM", "900万股"], ["0.0045", "percent", "0.0045%"],
    ["-75", "bps", "−75个基点"], ["-2.37", "percentagepoints", "−2.37个百分点"], ["1.25", "ratio", "1.25倍"],
  ] as const) assert.equal(localizeBoundFigure(raw, unit, ""), formatted);
  assert.throws(() => localizeBoundFigure("NaN", "USD", "$1T"), /non-finite/);
});
