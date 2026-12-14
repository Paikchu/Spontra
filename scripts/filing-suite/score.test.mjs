import assert from "node:assert/strict";
import test from "node:test";
import { digest } from "./source.mjs";
import { evaluate, loadSuite } from "./score.mjs";

// This is a scoring control only. No generated answers or measurements from it are published.
function control() {
  const suite = loadSuite(),
    reviews = {};
  const runs = suite.cases.map((c, i) => {
    const runId = "control-" + i;
    const growth = Number(((c.facts[0].value / c.prior.value - 1) * 100).toFixed(2));
    const data = c.facts
      .map(
        (f) =>
          '<data data-origin="source" data-ref="' + f.ref + '" value="' + f.value + '">' + f.value + "</data>",
      )
      .join(" ");
    const links = c.risks
      .map((r) => '<a data-source="' + r.anchors[0].id + '">risk ' + r.id + " example</a>")
      .join(" ");
    const html =
      "<p>Example explanation " +
      data +
      ' <data data-origin="computed" data-ref="growth" value="' +
      growth +
      '">' +
      growth +
      "%</data> " +
      links +
      "</p>";
    const result = {
      doc: { ticker: c.ticker, blocks: [{ id: "summary", html }] },
      computed: { growth: { value: growth, unit: "percent", inputRefs: [c.facts[0].ref, c.prior.ref] } },
    };
    const yes = { pass: true, reason: "scoring control", block: "summary", quote: "Example explanation" };
    reviews[runId] = { reportHash: digest(JSON.stringify(result)), reviewer: "control", explanation: yes };
    for (const risk of c.risks)
      reviews[runId][risk.id] = { ...yes, quote: "risk " + risk.id + " example", anchor: risk.anchors[0].id };
    return {
      id: c.id,
      runId,
      inputSha256: c.inputSha256,
      sha256: c.sha256,
      status: "complete",
      startedAt: new Date(0).toISOString(),
      endedAt: new Date((i + 1) * 1000).toISOString(),
      result,
      requests: [
        { id: 1, input: 100, cached: 80, output: 10 },
        { id: 2, input: 50, cached: 0, output: 20 },
      ],
    };
  });
  return { batch: { suite: suite.version, build: "fixture", model: "control", runs }, reviews };
}

test("all locked cases score, cache hits count once, p50 and p95 use wall time", () => {
  const { batch, reviews } = control();
  const { summary: s } = evaluate(batch, reviews);
  assert.equal(s.fullComparisonReady, true);
  assert.equal(s.accuracyPct, 100);
  assert.equal(s.riskRecallPct, 100);
  assert.equal(s.allTokens, 2160);
  assert.equal(s.uncachedPlusOutput, 1200);
  assert.equal(s.medianMs, 6500);
  assert.equal(s.p95Ms, 12000);
});

test("reject bad signs, deceptive visible amounts, the wrong denominator and empty figures", () => {
  const { batch } = control();
  const { result: r } = batch.runs[0];
  const [x, y, z] = loadSuite().cases[0].facts;
  r.doc.blocks[0].html = r.doc.blocks[0].html
    .replaceAll(String(x.value), String(-x.value))
    .replace(">" + y.value + "<", ">999<")
    .replace(">" + z.value + "<", "><");
  r.computed.growth.inputRefs[1] = "unrelated";
  const row = evaluate(batch).rows[0];
  assert.deepEqual(row.facts, [false, false, false]);
  assert.equal(row.growth, false);
});

test("reviews bind the exact artifact, quoted text, and original anchor", () => {
  const { batch, reviews } = control(),
    review = reviews["control-0"];
  review.risk1.quote = "words absent from the report";
  assert.throws(() => evaluate(batch, reviews), /quote absent/);
  review.risk1.quote = "risk risk1 example";
  review.risk1.anchor = "unrelated";
  assert.throws(() => evaluate(batch, reviews), /wrong risk/);
  batch.runs[0].result.doc.blocks[0].html += " ";
  assert.throws(() => evaluate(batch, reviews), /changed since review/);
});

test("missing judgments, absent cases and missing usage cannot pass as a complete result", () => {
  const { batch, reviews } = control();
  batch.runs.pop();
  delete reviews["control-11"];
  const scored = evaluate(batch, reviews);
  assert.equal(scored.rows.at(-1).status, "not_run");
  assert.equal(scored.summary.fullComparisonReady, false);
  const verdict = evaluate(batch).summary;
  assert.equal(verdict.accuracyPct, null);
  assert.equal(verdict.riskRecallPct, null);
  batch.runs[0].requests[0].output = null;
  assert.equal(evaluate(batch, reviews).summary.allTokens, null);
});

test("timeouts cost tokens and lose points, duplicate or mismatched evidence is rejected", () => {
  const { batch, reviews } = control();
  const r = batch.runs[0];
  r.status = "timeout";
  delete r.result;
  delete reviews[r.runId];
  const s = evaluate(batch, reviews).summary;
  assert.equal(s.completed, 11);
  assert.equal(s.accuracyPct, 91.67);
  assert.equal(s.riskRecallPct, 91.67);
  assert.equal(s.allTokens, 2160);
  batch.runs.push(r);
  assert.throws(() => evaluate(batch), /duplicate/);
  batch.runs.pop();
  r.requests[1].id = 1;
  assert.throws(() => evaluate(batch), /request ID/);
  r.sha256 = "current";
  assert.throws(() => evaluate(batch), /filing changed/);
});

test("changed agent inputs block comparison even when the primary source is unchanged", () => {
  const { batch, reviews } = control();
  batch.runs[0].inputSha256 = "other";
  assert.throws(() => evaluate(batch, reviews), /workspace changed/);
  batch.calibration = true;
  assert.equal(evaluate(batch, reviews).summary.fullComparisonReady, false);
});
