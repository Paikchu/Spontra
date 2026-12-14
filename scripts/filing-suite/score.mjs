import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { digest } from "./source.mjs";
import { parseHtml, nodeText } from "../../src/foundation/publishing/artifact-runtime/html.ts";
import { computedDisplayIssue } from "../../src/lib/computed-units.ts";

export function loadSuite() {
  const raw = readFileSync(new URL("../../benchmarks/filing-suite/v1.json", import.meta.url));
  assert.equal(
    digest(raw),
    "be9a9cc38f1a901083574025488ee3557c5393bead953d08c5f2de43ea0eac60",
    "Fixed v1 changed. Add a version for new samples or answer keys.",
  );
  const suite = JSON.parse(raw);
  assert.equal(new Set(suite.cases.map((c) => c.id)).size, 12);
  for (const c of suite.cases) {
    assert.equal(c.facts.length, 3);
    assert.equal(c.risks.length, 2);
    assert.equal(c.prior.metric, c.facts[0].metric);
    assert.equal(c.prior.unit, c.facts[0].unit);
    assert.equal(c.prior.months, c.facts[0].months);
    assert.ok(
      c.prior.value > 0 &&
        Math.abs(Date.parse(c.reportDate) - Date.parse(c.prior.end) - 365 * 86400000) < 10 * 86400000,
    );
    assert.ok(c.sha256.match(/^[0-9a-f]{64}$/) && c.key.includes(c.sha256));
    for (const f of c.facts)
      assert.ok(
        f.end === c.reportDate && f.months === (c.form === "10-Q" ? 3 : 12) && Number.isFinite(f.value),
      );
  }
  const manifest = readFileSync(new URL("../../benchmarks/filing-suite/manifest.json", import.meta.url));
  assert.equal(
    digest(manifest),
    "970db441c049e596ff6b028211443b647d7926253b1161cf337acdb649352ca5",
    "Input manifest changed",
  );
  const locked = JSON.parse(manifest);
  assert.equal(locked.suite, suite.version);
  assert.deepEqual(
    locked.inputs.map((item) => item.file),
    suite.cases.map((c) => c.id + ".json"),
  );
  suite.cases.forEach((c, i) => {
    c.inputSha256 = locked.inputs[i].sha256;
  });
  return suite;
}

function numbers(blocks) {
  const all = [];
  function visit(nodes) {
    for (const n of nodes) {
      if (n.type === "text") continue;
      if (n.tag === "data") {
        const a = Object.fromEntries(n.attrs);
        all.push({
          ref: a["data-ref"],
          origin: a["data-origin"],
          value: a.value ?? null,
          unit: a["data-unit"] ?? null,
          text: nodeText(n.children).trim(),
        });
      }
      visit(n.children);
    }
  }
  for (const block of blocks) {
    const { nodes, errors } = parseHtml(block.html);
    assert.equal(errors.length, 0, errors.join(", "));
    visit(nodes);
  }
  return all;
}

function displays(row, fact) {
  if (!row.text || !row.value?.trim() || computedDisplayIssue(fact, row)) return false;
  // A plain number may have an external column heading. Check the shown digits too.
  const plain = row.text.replaceAll(",", "").replaceAll("−", "-");
  if (/^[+-]?\d+(\.\d+)?$/.test(plain)) return Number(plain) === fact.value;
  return /\d/.test(plain) && /[$¥€£%]|[A-Z]{3}|million|billion|trillion|thousand|\d[MBKT]\b/.test(plain);
}

const normalized = (text) => text.replace(/\s+/g, " ").trim();
function reviewed(review, key, blocks, risk) {
  const item = review?.[key];
  if (!item || item.pass === null) return null;
  assert.ok(
    review.reviewer?.trim() && item.reason?.trim() && typeof item.pass === "boolean",
    "reviewer, pass and rationale required",
  );
  if (!item.pass) return false;
  const block = blocks.find((b) => b.id === item.block);
  const quote = normalized(item.quote ?? "");
  assert.ok(
    block && quote.length >= 10 && normalized(nodeText(parseHtml(block.html).nodes)).includes(quote),
    "review quote absent in cited block",
  );
  if (risk) {
    assert.ok(
      risk.anchors.some((a) => a.id === item.anchor),
      "review used wrong risk source",
    );
    const tags = parseHtml(block.html).nodes;
    const hasAnchor = (nodes) =>
      nodes.some(
        (n) =>
          n.type === "element" &&
          (n.attrs.some(([k, v]) => k === "data-source" && v === item.anchor) || hasAnchor(n.children)),
      );
    assert.ok(hasAnchor(tags), "risk anchor absent in cited block");
  }
  return true;
}

function quality(c, run, review) {
  if (run.status !== "complete")
    return { facts: [false, false, false], growth: false, explanation: false, risks: [false, false] };
  const { doc, computed = {} } = run.result;
  assert.ok(doc.ticker === c.ticker && doc.blocks.length > 0, "wrong company or empty report");
  assert.equal(new Set(doc.blocks.map((b) => b.id)).size, doc.blocks.length, "duplicate report block");
  const rows = numbers(doc.blocks);
  const facts = c.facts.map((f) => {
    const hits = rows.filter((n) => n.ref === f.ref);
    return hits.length > 0 && hits.every((n) => n.origin === "source" && displays(n, f));
  });
  const now = c.facts[0];
  const expected = (now.value / c.prior.value - 1) * 100;
  const rates = rows.filter((n) => {
    const inputs = computed[n.ref]?.inputRefs;
    return (
      n.origin === "computed" &&
      inputs?.length === 2 &&
      inputs.includes(now.ref) &&
      inputs.includes(c.prior.ref) &&
      computed[n.ref].unit === "percent"
    );
  });
  const growth =
    rates.length > 0 &&
    rates.every((n) => {
      const calc = computed[n.ref];
      return Math.abs(calc.value - expected) <= 0.0050001 && /%|percent/i.test(n.text) && displays(n, calc);
    });
  return {
    facts,
    growth,
    explanation: reviewed(review, "explanation", doc.blocks),
    risks: c.risks.map((r) => reviewed(review, r.id, doc.blocks, r)),
  };
}

function performance(run) {
  const { requests, startedAt, endedAt } = run;
  assert.ok(Array.isArray(requests), "missing request ledger");
  const start = Date.parse(startedAt),
    end = Date.parse(endedAt);
  assert.ok(Number.isFinite(start) && end > start, "invalid timing");
  if (run.result?.status === "partial_data_insufficient")
    assert.notEqual(run.status, "complete", "partial output counted as complete");
  const ids = new Set();
  let input = 0,
    cached = 0,
    output = 0,
    unknown = 0;
  for (const r of requests) {
    assert.ok(Number.isSafeInteger(r.id) && !ids.has(r.id), "duplicate or missing request ID");
    ids.add(r.id);
    if (r.input == null || r.output == null || r.cached == null) {
      unknown++;
      continue;
    }
    assert.ok(
      [r.input, r.cached, r.output].every((n) => Number.isSafeInteger(n) && n >= 0) && r.cached <= r.input,
      "invalid usage",
    );
    input += r.input;
    cached += r.cached;
    output += r.output;
    if (!r.input && !r.output) unknown++;
  }
  if (!requests.length) unknown++;
  return { calls: requests.length, input, cached, output, unknown, elapsedMs: end - start };
}

const percentage = (n, total) => (total ? Number(((100 * n) / total).toFixed(2)) : null);
function percentile(ms, p) {
  const ordered = [...ms].sort((a, b) => a - b);
  if (!ordered.length) return null;
  if (p === 0.5 && ordered.length % 2 === 0)
    return (ordered[ordered.length / 2] + ordered[ordered.length / 2 - 1]) / 2;
  return ordered[Math.ceil(p * ms.length) - 1];
}

export function evaluate(batch, reviews = {}, suite = loadSuite()) {
  assert.equal(batch.suite, suite.version);
  assert.ok(
    typeof batch.build === "string" &&
      typeof batch.model === "string" &&
      batch.build.trim() &&
      batch.model.trim() &&
      Array.isArray(batch.runs) &&
      batch.runs.length,
    "identify build, model and runs",
  );
  const ids = new Set(),
    runs = new Map(),
    valid = new Set(suite.cases.map((c) => c.id));
  for (const r of batch.runs) {
    assert.ok(
      valid.has(r.id) && !runs.has(r.id) && r.runId && !ids.has(r.runId),
      "unknown case, duplicate case or run",
    );
    assert.ok(["complete", "failed", "timeout", "partial"].includes(r.status));
    runs.set(r.id, r);
    ids.add(r.runId);
  }
  for (const id of Object.keys(reviews)) assert.ok(ids.has(id), "review from another run");
  const rows = suite.cases.map((c) => {
    const r = runs.get(c.id);
    if (!r) return { id: c.id, sector: c.sector, status: "not_run" };
    assert.equal(r.sha256, c.sha256, c.id + " filing changed");
    if (!batch.calibration) assert.equal(r.inputSha256, c.inputSha256, c.id + " workspace changed");
    const review = Object.hasOwn(reviews, r.runId) ? reviews[r.runId] : undefined;
    if (review)
      assert.equal(review.reportHash, digest(JSON.stringify(r.result)), "report changed since review");
    const q = quality(c, r, review);
    const checks = [...q.facts, q.growth, q.explanation];
    return {
      id: c.id,
      sector: c.sector,
      runId: r.runId,
      status: r.status,
      ...q,
      accuracyHits: checks.includes(null) ? null : checks.filter(Boolean).length,
      riskHits: q.risks.includes(null) ? null : q.risks.filter(Boolean).length,
      ...performance(r),
    };
  });
  const attempted = rows.filter((r) => r.status !== "not_run");
  const completed = attempted.filter((r) => r.status === "complete");
  const total = (k) => attempted.reduce((n, r) => n + r[k], 0);
  const times = completed.map((r) => r.elapsedMs);
  const judged = attempted.every((r) => r.accuracyHits !== null && r.riskHits !== null);
  const ready =
    completed.length > 0 &&
    judged &&
    attempted.length === rows.length &&
    !total("unknown") &&
    !batch.calibration;
  const input = total("input"),
    cached = total("cached"),
    output = total("output");
  return {
    suite: batch.suite,
    build: batch.build,
    model: batch.model,
    calibration: !!batch.calibration,
    summary: {
      fullComparisonReady: ready,
      cases: rows.length,
      attempted: attempted.length,
      completed: completed.length,
      unreviewed: attempted.filter((r) => r.accuracyHits === null || r.riskHits === null).length,
      numericPct: percentage(
        attempted.reduce((n, r) => n + r.facts.filter(Boolean).length + Number(r.growth), 0),
        attempted.length * 4,
      ),
      accuracyPct: attempted.every((r) => r.accuracyHits !== null)
        ? percentage(total("accuracyHits"), 5 * attempted.length)
        : null,
      riskRecallPct: attempted.every((r) => r.riskHits !== null)
        ? percentage(total("riskHits"), 2 * attempted.length)
        : null,
      requests: total("calls"),
      missingUsage: total("unknown"),
      input,
      cached,
      output,
      allTokens: total("unknown") ? null : input + output,
      uncachedPlusOutput: total("unknown") ? null : input - cached + output,
      tokensPerCompletion:
        !total("unknown") && completed.length ? Math.round((input + output) / completed.length) : null,
      elapsedMsIncludingFailures: total("elapsedMs"),
      medianMs: percentile(times, 0.5),
      p95Ms: percentile(times, 0.95),
    },
    rows,
  };
}
