// Combine isolated runs and emit a separate review sheet. No production writes or model calls.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { digest } from "./source.mjs";
import { loadSuite, evaluate } from "./score.mjs";

const [inputs, results, output] = process.argv.slice(2);
if (!output) throw new Error("collect.mjs INPUTS RUNS NEW_OUTPUT");
const suite = loadSuite();
const reviews = {},
  runs = [];
let build, model;
for (const c of suite.cases) {
  const path = join(results, c.id + ".json");
  if (!existsSync(path)) continue;
  const inputSha256 = digest(readFileSync(join(inputs, c.id + ".json")));
  assert.equal(inputSha256, c.inputSha256, c.id + " invalid input");
  const r = JSON.parse(readFileSync(path, "utf8"));
  build ??= r.build;
  model ??= r.model;
  assert.equal(r.build, build, "mixed builds");
  assert.equal(r.model, model, "mixed models");
  assert.equal(r.inputSha256, inputSha256, c.id + " wrong input receipt");
  assert.equal(r.id, c.id);
  const requests = r.requests ?? r.sdkUsage?.requests;
  runs.push({
    id: c.id,
    sha256: c.sha256,
    inputSha256,
    runId: r.runId,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    status: r.status,
    requests,
    result: r.result,
  });
  if (r.status !== "complete") continue;
  const item = { pass: null, reason: "", block: "", quote: "" };
  reviews[r.runId] = {
    reportHash: digest(JSON.stringify(r.result)),
    reviewer: "",
    explanation: { ...item, question: c.question, rubric: c.expectedExplanation },
    ...Object.fromEntries(
      c.risks.map((x) => [
        x.id,
        { ...item, anchor: "", allowed: x.anchors.map((a) => a.id), rubric: x.criterion, source: x.excerpt },
      ]),
    ),
  };
}
const batch = { suite: suite.version, model, build, runs };
const score = evaluate(batch);
mkdirSync(output, { recursive: true });
for (const [name, data] of Object.entries({ batch, reviews, provisional: score }))
  writeFileSync(join(output, name + ".json"), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify(score.summary, null, 2));
