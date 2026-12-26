// Read-only fixture and scorer checks. No model or storage access.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseGrade, summarizeUsage } from "./grade-lines.mjs";
const base = "benchmarks/business-suite/v1/";
const read = (file) => JSON.parse(readFileSync(base + file + ".json", "utf8"));
const lock = read("lock");
for (const [file, sha] of Object.entries(lock))
  assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), sha, file);
const [judgeHash, judgePath] = readFileSync(base + "judge.sha256", "utf8")
  .trim()
  .split(/\s+/);
assert.equal(createHash("sha256").update(readFileSync(judgePath)).digest("hex"), judgeHash);
const protocol = read("protocol");
for (const ticker of protocol.cases) {
  const item = read(ticker),
    rubric = read(ticker + "-rubric");
  assert.equal(item.ticker, ticker);
  assert.equal(item.asOf, protocol.asOf);
  const ids = new Set(item.sources.map((s) => s.id));
  assert.equal(ids.size, item.sources.length);
  for (const s of item.sources) {
    assert.ok(s.text.trim() && new URL(s.url).protocol === "https:" && (s.date === null || s.date <= item.asOf));
  }
  assert.equal(rubric.checks.length, 8);
  for (const c of rubric.checks)
    assert.ok(c.expected && c.question && c.sourceIds.length && c.sourceIds.every((id) => ids.has(id)));
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, score: 5, line: 1, reason: "测试" }));
  const mock = JSON.stringify({ checks: rows(8), dimensions: rows(6) });
  assert.equal(parseGrade(mock, "正文完全匹配", rubric).score, 70);
  assert.throws(() => parseGrade(mock, "", rubric), /invalid_quote/);
}
assert.equal(summarizeUsage([{ usage: null }]).complete, false);
console.log("Business suite v1 inputs and judge checks passed.");
