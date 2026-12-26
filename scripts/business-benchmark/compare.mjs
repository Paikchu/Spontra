import { orderedLedger } from "./ledger.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";

const root = process.argv[2];
const names = ["原版基线", "按业务选研究方法", "专项证据工具", "独立反方审查", "估值假设交接"];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const suite = read("benchmarks/business-suite/v1/protocol.json");
const lock = read("benchmarks/business-suite/v1/lock.json");
const rows = [];
const explicit = process.argv[3] === "--stages" ? process.argv.slice(4) : null;
if (explicit) assert(explicit.length && explicit.every((id) => /^[A-Za-z0-9_-]+$/.test(id)));
const n = explicit ? names.length : Number(process.argv[3] || names.length);
assert(Number.isInteger(n) && n >= 1 && n <= names.length);
const fmt = (x, d = 0) =>
  x == null ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const avg = (list, fn) =>
  list.every((r) => Number.isFinite(fn(r))) ? list.reduce((s, r) => s + fn(r), 0) / list.length : null;
const sum = (list, fn) => (list.every((r) => Number.isFinite(fn(r))) ? list.reduce((s, r) => s + fn(r), 0) : null);
const delta = (a, b, percent = false) => {
  if (a == null || b == null || (percent && !b)) return "—";
  const diff = percent ? (a / b - 1) * 100 : a - b;
  return (diff > 0 ? "+" : "") + fmt(diff, 1) + (percent ? "%" : "");
};
const lines = [
  "# 公司业务研究评测",
  "",
  "每轮各公司各跑一次。带 b 的轮次是修订复测，初测完整保留。耗时从发起任务到本地存储完成，包含规划、研究、修订和发布。三家公司并发，表内耗时是单家公司平均值。输入包含缓存，评分消耗单列。",
  "",
  "| 阶段 | 成功 | 质量 / 100 | 较上轮 | 总 Token | 较上轮 | 平均秒 | 较上轮 | 研究费用（美元） |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
];
const stages =
  explicit ??
  names.slice(0, n).flatMap((_, i) => {
    const base = "s" + (i + 1);
    return existsSync(join(root, base + "b", suite.cases.at(-1) + ".grade.json")) ? [base, base + "b"] : [base];
  });
for (const stage of stages) {
  const i = parseInt(stage.slice(1), 10);
  const dir = join(root, stage);
  const manifest = read(join(dir, "manifest.json"));
  assert.deepEqual(manifest.lock, lock);
  const cases = suite.cases.map((ticker) => {
    const rec = read(join(dir, ticker + ".json"));
    const grade = read(join(dir, ticker + ".grade.json"));
    assert.equal(rec.ticker, ticker);
    assert.equal(grade.ticker, ticker);
    const m = rec.metrics;
    const calls = rec.calls;
    const wire = sum(calls, (c) => c.usage?.total_tokens);
    const ledger = orderedLedger(rec);
    const gross = wire ?? (m.tokenCoverage ? m.total : null);
    const aligned =
      calls.length > 0 &&
      calls.length === ledger.length &&
      calls.every(
        (c, j) =>
          c.n === j + 1 &&
          c.status === 200 &&
          c.actualModel === suite.model &&
          c.usage?.prompt_tokens === ledger[j].input_tokens &&
          c.usage?.completion_tokens === ledger[j].output_tokens &&
          (c.usage?.prompt_tokens_details?.cached_tokens ?? 0) === ledger[j].cached_tokens,
      );
    if (!aligned) console.warn(stage, ticker, "Cross-check request log against usage ledger");
    const success = rec.status === "completed" && rec.verified;
    const score = success && grade.status === "completed" ? grade.score : null;
    const body = rec.body || "";
    return {
      ticker,
      success,
      score,
      dimensions: grade.dimensions?.map((d) => d.score),
      fact: grade.factScore,
      input: sum(calls, (c) => c.usage?.prompt_tokens) ?? (m.tokenCoverage ? m.input : null),
      output: sum(calls, (c) => c.usage?.completion_tokens) ?? (m.tokenCoverage ? m.output : null),
      cached: sum(calls, (c) => c.usage?.prompt_tokens_details?.cached_tokens) ?? (m.tokenCoverage ? m.cached : null),
      gross,
      ledger: m.total,
      ledgerMatches: aligned && wire === m.total,
      requests: calls.length,
      providerCount: new Set(calls.map((c) => c.provider)).size,
      seconds: m.totalMs / 1000,
      executionSeconds: m.executionMs == null ? null : m.executionMs / 1000,
      cost: m.cost,
      replayHits: new Set(rec.activity.map((a) => a.source).filter(Boolean)).size,
      lengthStops: calls.filter((c) => c.finish === "length").length,
      cited: new Set(Array.from(body.matchAll(/\]\((https:\/\/[^\s)]+)\)/g), (m) => m[1])).size,
      judgeSeconds: grade.durationMs / 1000,
      judgeTokens: grade.usage.totalTokens,
      judgeCost: grade.usage.costUsd,
    };
  });
  const row = {
    stage,
    cases,
    success: cases.filter((r) => r.success).length,
    score: avg(cases, (r) => r.score),
    gross: sum(cases, (r) => r.gross),
    seconds: avg(cases, (r) => r.seconds),
    cost: sum(cases, (r) => r.cost),
    judgeTokens: sum(cases, (r) => r.judgeTokens),
    judgeCost: sum(cases, (r) => r.judgeCost),
  };
  const last = rows.at(-1);
  const prev = row.success === cases.length && last?.success === cases.length ? last : null;
  lines.push(
    `| ${explicit ? stage : stage + " · " + names[i - 1]} | ${row.success}/${cases.length} | ${fmt(row.score, 1)} | ${delta(row.score, prev?.score)} | ${fmt(row.gross)} | ${delta(row.gross, prev?.gross, true)} | ${fmt(row.seconds, 1)} | ${delta(row.seconds, prev?.seconds, true)} | ${fmt(row.cost, 5)} |`,
  );
  rows.push(row);
}
lines.push(
  "",
  "## 每家公司",
  "",
  "| 阶段 | 公司 | 事实 / 40 | 总分 | 输入 | 其中缓存 | 输出 | 总 Token | 秒 | 模型请求 | 评分 Token |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
);
for (const row of rows)
  for (const c of row.cases) {
    lines.push(
      `| ${row.stage} | [${c.ticker}](./${row.stage}/${c.ticker}.md) | ${fmt(c.fact, 1)} | [${fmt(c.score, 1)}](./${row.stage}/${c.ticker}.grade.json) | ${fmt(c.input)} | ${fmt(c.cached)} | ${fmt(c.output)} | ${fmt(c.gross)} | ${fmt(c.seconds, 1)} | ${c.requests} | ${fmt(c.judgeTokens)} |`,
    );
  }
lines.push(
  "",
  "## 计量说明",
  "",
  "优先用服务商逐请求返回的总 Token，与 ai_usage 对照。失败、漏记、截断和缓存量详见 summary.json。费用使用服务商返回的 cost。空白分数表示评分未成功，未把失败算成零分。",
  "",
  "冻结公开资料摘记，通过本地检索回放。该实验衡量同样资料下的研究和写作，无法证明开放互联网搜索效果。评分由独立模型按固定题目打分，未提供阶段信息。底层供应商、缓存命中和网络延迟可能不同，单轮差异只作观察。",
);
writeFileSync(join(root, "summary.json"), JSON.stringify(rows, null, 2) + "\n");
writeFileSync(join(root, "comparison.md"), lines.join("\n") + "\n");
console.log(lines.slice(4, 6 + rows.length).join("\n"));
