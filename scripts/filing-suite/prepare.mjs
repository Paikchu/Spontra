// Materialize immutable primary documents without passing the answer key to the agent.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFiling, digest } from "./source.mjs";
import { loadSuite } from "./score.mjs";
import { buildFilingWorkspaceFiles } from "../../src/agents/company/earnings/pi-pipeline.ts";
import { profileFor } from "../../src/agents/company/earnings/profiles.ts";
import { filingOpening } from "../../src/agents/company/earnings/start.ts";

const [raw, output, option] = process.argv.slice(2);
if (!raw || !output || (option && option !== "--fetch")) throw new Error("prepare.mjs RAW OUTPUT [--fetch]");
const suite = loadSuite();
mkdirSync(raw, { recursive: true });
if (existsSync(output))
  throw new Error("Choose a new output folder so an old run cannot contaminate the inputs.");
const inputs = [];
for (const c of suite.cases) {
  const path = join(raw, c.ticker + ".html");
  if (option && !existsSync(path)) {
    execFileSync(
      resolve("node_modules/.bin/wrangler"),
      ["r2", "object", "get", "earning-report-analysis-sec-filings/" + c.key, "--remote", "--file", path],
      { stdio: "inherit" },
    );
  }
  const { filing, source, blocks, tables, facts, coverage } = parseFiling(c, readFileSync(path));
  assert.equal(coverage.issues.length, 0, c.id + " parser errors");
  for (const gold of [...c.facts, c.prior]) {
    const rows = facts.filter((x) => x.factId === gold.ref);
    assert.equal(rows.length, 1, c.id + " fact " + gold.ref);
    const [f] = rows;
    assert.deepEqual(
      [f.passageId, f.label, f.value, f.unit, f.periodEnd, f.periodMonths],
      [gold.anchor, gold.metric, gold.value, gold.unit, gold.end, gold.months],
      c.id + " fact drift",
    );
  }
  for (const { anchors, excerpt } of c.risks) {
    for (const a of anchors)
      assert.equal(digest(blocks.find((b) => b.id === a.id).text), a.sha256, c.id + " passage drift");
    assert.ok(blocks.find((b) => b.id === anchors[0].id).text.includes(excerpt));
  }
  const snapshot = {
    format: "filing-material.index.v2",
    ref: { ticker: c.ticker, accession: c.accessionNumber, version: c.sha256 },
    filing,
    documents: [source],
    createdAt: c.filedAt,
    blocks: blocks.map((b) => ({ ...b, storage: "inline", range: null })),
    tables,
    facts,
    toc: [],
  };
  const profile = profileFor(c.form);
  const sec = { ...filing, accessionNumber: c.accessionNumber, filingDate: c.filedAt };
  const spec = {
    ticker: c.ticker,
    profile: profile.id,
    mode: "rewrite",
    filing: sec,
    material: snapshot.ref,
    shadow: true,
    isolatedEvaluation: true,
  };
  const { files } = buildFilingWorkspaceFiles({ spec, profile, snapshot });
  const task = [
    "Use only this primary filing, with no live web, earlier reports, or previous answers.",
    "Show these exact metrics in source data tags for the " +
      c.facts[0].months +
      " months ended " +
      c.reportDate +
      " in " +
      c.facts[0].unit +
      ": " +
      c.facts.map((f) => f.metric).join(", ") +
      ".",
    "Calculate year-over-year growth of the first metric in percent to two decimals using the same period last year. Bind both source facts.",
    c.question,
    "Identify the most material risks independently. Explain the evidence, likely impact, and qualifications, citing the original passages.",
  ].join("\n");
  const payload = JSON.stringify({
    caseId: c.id,
    sha256: c.sha256,
    opening: filingOpening(sec, snapshot, "rewrite") + "\n" + task,
    files,
  });
  const file = c.id + ".json";
  mkdirSync(output, { recursive: true });
  assert.equal(
    digest(payload),
    c.inputSha256,
    c.id + " workspace drift. Reuse the pinned inputs or create a new suite.",
  );
  writeFileSync(join(output, file), payload, { flag: "wx" });
  inputs.push({ file, sha256: digest(payload) });
  console.log(c.id, facts.length + " facts", blocks.length + " blocks");
}
writeFileSync(join(output, "manifest.json"), JSON.stringify({ suite: suite.version, inputs }, null, 2) + "\n");
