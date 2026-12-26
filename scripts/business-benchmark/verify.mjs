import { orderedLedger } from "./ledger.mjs";
// Check the stored artifacts against the provider responses, local ledger and frozen judge inputs.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evidenceDocuments } from "../../src/agents/research/skills/business/evidence.ts";
import {
  extractValuationDrivers,
  valuationDriversSchema,
} from "../../src/agents/research/skills/business/valuation.ts";

const dir = process.argv[2];
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const rows = read(join(dir, "summary.json"));
const costs = { research: 0, grading: 0 },
  tokens = { research: 0, grading: 0 };
const audits = [];
for (const row of rows) {
  for (const stats of row.cases) {
    const prefix = join(dir, row.stage, stats.ticker);
    const record = read(prefix + ".json");
    const grade = read(prefix + ".grade.json");
    assert.equal(record.ticker, stats.ticker);
    assert.equal(record.status, stats.success ? "completed" : "failed");
    assert.equal(record.verified, stats.success);
    const ledger = orderedLedger(record);
    const lateResponses = [];
    assert.equal(ledger.length, record.calls.length);
    for (const [i, c] of record.calls.entries()) {
      assert.equal(c.actualModel, ledger[i].model);
      assert.equal(c.n, i + 1);
      if (
        ledger[i].outcome === "timeout" &&
        c.ms >= ledger[i].duration_ms &&
        ledger[i].input_tokens === 0 &&
        ledger[i].output_tokens === 0 &&
        c.usage?.total_tokens > 0
      ) {
        // The application has already abandoned this request. Only the transport can see its final receipt.
        lateResponses.push({
          request: c.n,
          stage: ledger[i].stage,
          waitMs: ledger[i].duration_ms,
          endedMs: c.ms,
          tokens: c.usage.total_tokens,
          cost: c.usage.cost,
          finish: c.finish,
        });
        continue;
      }
      assert.equal(c.usage.prompt_tokens, ledger[i].input_tokens);
      assert.equal(c.usage.completion_tokens, ledger[i].output_tokens);
      assert.equal(c.usage.prompt_tokens_details?.cached_tokens ?? 0, ledger[i].cached_tokens);
    }
    assert.equal(stats.gross, stats.ledger + lateResponses.reduce((n, r) => n + r.tokens, 0));
    assert.equal(record.body, readFileSync(prefix + ".md", "utf8"));
    assert.ok(record.metrics.totalMs > 0 && record.metrics.executionMs > 0);
    const calls = record.calls;
    assert.ok(
      calls.length > 1 &&
        calls.every(
          (c) => c.status === 200 && c.usage.total_tokens === c.usage.prompt_tokens + c.usage.completion_tokens,
        ),
    );
    if (stats.success) assert.equal(grade.status, "completed");
    else {
      assert.equal(grade.status, "skipped");
      assert.equal(grade.score, null);
    }
    const lines = record.body.split("\n").filter((s) => s.trim());
    for (const line of [...(grade.checks ?? []), ...(grade.dimensions ?? [])]) {
      if (line.line === 0) assert.equal(line.score, 0);
      else assert.equal(line.quote, lines[line.line - 1]);
    }
    const reviews = record.usage.filter((r) => r.kind === "research-business-review");
    if (stats.success && record.drivers && !row.stage.startsWith("s5")) assert.ok(reviews.length);
    const issues = record.run.error_message;
    const signals = [];
    if (stats.success && (row.stage.startsWith("s5") || record.drivers)) {
      const drivers = valuationDriversSchema.parse(JSON.parse(record.drivers));
      assert.equal(drivers.reportSha256, createHash("sha256").update(record.body).digest("hex"));
      assert.equal(drivers.ticker, record.ticker);
      const sources = read("benchmarks/business-suite/v1/" + record.ticker + ".json").sources;
      // Replay only the sources actually read, plus text supplied at launch, against the latest extractor.
      const web = JSON.parse(record.run.sources_read_json)
        .filter((s) => s.sourceType === "web" && s.url && record.activity.some((a) => a.source && a.url === s.url))
        .map((s) => ({
          id: "w" + createHash("sha256").update(s.url).digest("hex").slice(0, 16),
          title: s.title,
          url: s.url,
          text: sources.find((d) => new URL(d.url).href === s.url)?.text ?? "",
        }));
      const docs = evidenceDocuments({ fetched: {} }, JSON.parse(record.run.reference_inputs_json), web);
      const replay = await extractValuationDrivers(record.body, record.ticker, drivers.dataAsOf, docs);
      assert.ok(replay.ok, replay.issue);
      const coreFields = ({ sources, counterSources, ...rest }) => rest;
      assert.deepEqual(replay.value.drivers.map(coreFields), drivers.drivers.map(coreFields));
      writeFileSync(prefix + ".revalidated.json", JSON.stringify(replay.value, null, 2) + "\n");
      for (const d of drivers.drivers) {
        for (const s of d.sources)
          if (s.url)
            assert.ok(
              sources.some((r) => r.url.split("#")[0] === s.url.split("#")[0]),
              s.url,
            );
        assert.ok(record.body.includes(d.hypothesis));
        signals.push({ variable: d.variable, confidence: d.confidence, sources: d.sources.length });
      }
      writeFileSync(prefix + ".valuation-drivers.json", record.drivers + "\n");
    }
    costs.research += stats.cost;
    costs.grading += grade.usage.costUsd;
    tokens.research += stats.gross;
    tokens.grading += grade.usage.totalTokens;
    audits.push({
      stage: row.stage,
      ticker: record.ticker,
      issues,
      lateResponses,
      published: stats.success,
      reviewOutcomes: reviews.map((r) => r.outcome),
      signals,
      reviewCalls: reviews.length,
      reviewTokens: reviews.reduce((n, c) => n + c.input_tokens + c.output_tokens, 0),
      planFinish: calls[0].finish,
      usageRows: calls.length,
    });
  }
}
writeFileSync(join(dir, "verification.json"), JSON.stringify({ costs, tokens, audits }, null, 2) + "\n");
console.log({ costs, tokens, verified: audits.length, requests: audits.reduce((n, c) => n + c.usageRows, 0) });
