import assert from "node:assert/strict";
import test from "node:test";
import { readEarningsCard, reportLines, validateEarningsCard } from "./card.ts";

const lines = reportLines("# 季报\n\n收入同比增长 12.0%，订单期延长。\n经营现金流同比减少 8%，营运资本占用上升。");
const highlights = [
  { signal: "positive", text: "收入同比增长 12.0%", sourceLines: [3] },
  { signal: "risk", text: "营运资本占用上升", sourceLines: [4] },
];

test("seven grades preserve the signed intensity and keep neutral distinct from a missing card", () => {
  for (const grade of [-3, -2, -1, 0, 1, 2, 3]) {
    const overallSignal = grade ? { direction: grade < 0 ? "down" : "up", strength: Math.abs(grade) } : null;
    const input = { overallSignal, highlights };
    assert.equal(validateEarningsCard(input, lines).ok, true);
    assert.deepEqual(readEarningsCard(JSON.stringify(input)), {
      overallSignal, highlights: highlights.map(({ signal, text }) => ({ signal, text })),
    });
  }
  for (const raw of [null, "{}", "invalid"]) assert.equal(readEarningsCard(raw), undefined);
  for (const direction of ["up", "down", "neutral", "bad"]) {
    for (const strength of [0, -1, 4, 1.2, "1", null]) {
      const input = { overallSignal: { direction, strength }, highlights };
      assert.equal(validateEarningsCard(input, lines).ok, false);
      assert.equal(readEarningsCard(JSON.stringify(input)), undefined);
    }
  }
  assert.equal(validateEarningsCard({ overallSignal: { direction: "bad", strength: 1 }, highlights }, lines).ok, false);
  assert.equal(validateEarningsCard({ highlights }, lines).ok, false);
});

test("cards require 2–4 distinct, concise highlights with numbers on the cited non-empty lines", () => {
  const validate = (items: unknown[]) => validateEarningsCard({ overallSignal: null, highlights: items }, lines).ok;
  for (const change of [
    { text: " " }, { text: "多".repeat(121) }, { text: "营收\n增长" }, { text: "见 /workspace/out/report.md" },
    { text: "增长 2.0%" }, { text: "增长 12.0 个百分点" }, { text: "增长 8%" }, { text: "参考 https://example.com" },
    { sourceLines: [] }, { sourceLines: [2] }, { sourceLines: [3, 6] }, { signal: "buy" },
  ]) {
    assert.equal(validate([{ ...highlights[0], ...change }, highlights[1]]), false, JSON.stringify(change));
  }
  assert.equal(validate(highlights.slice(0, 1)), false);
  assert.equal(validate([...highlights, highlights[0]]), false);
  const four = [...highlights, { signal: "neutral", text: "订单期延长", sourceLines: [3] },
    { signal: "negative", text: "经营现金流减少 8%", sourceLines: [4] }];
  assert.equal(validate(four), true);
  assert.equal(validate([...four, { signal: "neutral", text: "经营现金流", sourceLines: [4] }]), false);
});

test("financial figures retain the reported sign, magnitude and units and cannot be borrowed from a URL", () => {
  const source = reportLines("自由现金流为 −1,240 万美元。\n订单增加，详见 [原件](https://example.org/8899)");
  const validate = (text: string) => validateEarningsCard({ overallSignal: null, highlights: [
    { signal: "negative", text, sourceLines: [1, 2] },
    { signal: "positive", text: "订单增加", sourceLines: [2] },
  ] }, source).ok;
  assert.ok(validate("自由现金流 -1240 万美元"));
  for (const text of ["自由现金流 1240 万美元", "现金流 -1240 亿美元", "新增订单 8899 个"]) assert.equal(validate(text), false);
});

test("a balance-sheet change cannot be called a half-year move without a matching period", () => {
  const source = reportLines("| 项目 | 2026-09-30 | 2025-12-31 | 变化 |\n| 长期借款 | 120 | 60 | +100% |\n利息支出增加。");
  const check = (text: string) => validateEarningsCard({
    overallSignal: { direction: "down", strength: 1 },
    highlights: [{ signal: "risk", text, sourceLines: [1, 2] }, { signal: "negative", text: "利息支出增加", sourceLines: [3] }],
  }, source);
  const invalid = check("长期借款半年增长100%");
  assert.equal(invalid.ok, false);
  assert.match(invalid.issue ?? "", /时间跨度/);
  assert.equal(check("长期借款较上年末增长100%").ok, true);
});

test("retries can find a different evidence line without accepting an unsupported number or hiding counterevidence", () => {
  const bad = { signal: "negative", text: "现金流同比减少 8%", sourceLines: [3] };
  const issue = validateEarningsCard({ overallSignal: null, highlights: [bad, ...highlights] }, lines);
  assert.equal(issue.ok, false);
  assert.match(issue.issue ?? "", /第 4 行/);
  assert.equal(issue.shorter, undefined);
  const missingRisk = validateEarningsCard({ overallSignal: null, highlights: [
    highlights[0], { signal: "neutral", text: "订单期延长", sourceLines: [3] }, bad,
  ] }, lines);
  assert.equal(missingRisk.ok, false);
  assert.equal(missingRisk.shorter, undefined);
});
