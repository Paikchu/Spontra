import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { SecModelOutputError } from "../../../ai/model-stream.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { assembleInquiry, writeInquiry } from "./analyze.ts";
import type { InquiryRequest } from "./contract.ts";
import { privateInquiry } from "./state.ts";

const request: InquiryRequest = {
  owner: "a".repeat(24), id: "pr_" + "f".repeat(32), topic: "行业需求是否放缓？", scope: "industry", asOf: "2026-12-01T00:00:00Z",
};
const sources = ["DEMO", "TEST", "PEER"].map((ticker, i) => ({
  id: i + 1, ticker, blockId: "b" + i, form: "10-Q", filingDate: "2026-11-01", reportDate: "2026-09-30",
  accessionNumber: "0000000001-26-000001", url: secArchiveRoot(i + 1, "0000000001-26-000001") + "/report.htm", text: "Demand is growing.", offset: 0, nextOffset: null,
}));
const evidence = { sources, gaps: ["一项数据缺失"] };
const point = { heading: "需求", analysis: "收入增长不代表利用率提升。", refs: [1] };
const draft = {
  title: "需求的变化", summary: "证据不足，需要跟踪。", findings: [point, { ...point, refs: [2] }],
  counterpoint: point, unknowns: "缺利用率", watch: "看下一期收入",
};

test("industry reports require independent issuers and bind only to known excerpts", () => {
  const report = assembleInquiry(request, evidence, { ...draft, sources: [sources[2]] });
  assert.deepEqual(report.sources, sources.slice(0, 2));
  assert.deepEqual(report.gaps, evidence.gaps);
  assert.throws(() => assembleInquiry(request, evidence, { ...draft, findings: [point, point] }), /至少两家/);
  const sameIssuer = sources.map(s => ({ ...s, url: sources[0]!.url }));
  assert.throws(() => assembleInquiry(request, { ...evidence, sources: sameIssuer }, draft), /至少两家/);
  assert.throws(() => assembleInquiry({ ...request, scope: "company" }, { ...evidence, primaryTicker: "PEER" }, draft), /目标公司/);
  assert.throws(() => assembleInquiry(request, evidence, { ...draft, counterpoint: { ...point, refs: [77] } }), /未返回/);
  assert.throws(() => assembleInquiry(request, evidence, { ...draft, summary: "https://example.org" }));
});

test("a truncated draft retries writing only and a rejected report never gets a card", async () => {
  const calls: string[] = [];
  const result = await writeInquiry(request, evidence, async stage => {
    calls.push(stage);
    if (stage === "draft") throw new SecModelOutputError("output_token_limit", "short");
    return stage === "review" ? { approved: true, issues: [] } : draft;
  });
  assert.deepEqual(calls, ["draft", "revise", "review"]);
  assert.equal(result.summary, draft.summary);
  calls.length = 0;
  await assert.rejects(writeInquiry(request, evidence, async stage => {
    calls.push(stage);
    return stage === "review" ? { approved: true, issues: ["超出原文"] } : draft;
  }), /INQUIRY_UNSUPPORTED/);
  assert.deepEqual(calls, ["draft", "review", "revise", "review"]);
});

test("private research survives a cold start, refuses other owners, and expires without a new model request", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = { exec(query: string, ...params: SQLInputValue[]) {
    const rows = db.prepare(query).all(...params);
    return { toArray: () => rows };
  } } as unknown as SqlStorage;
  const now = { ...request, asOf: new Date().toISOString() };
  assert.equal(privateInquiry(sql).start(now).status, "pending");
  const cold = privateInquiry(sql);
  assert.equal(cold.start(now).status, "pending");
  const owner = "b".repeat(24);
  assert.equal(cold.status(owner), null);
  assert.equal(cold.report(owner), null);
  assert.throws(() => cold.start({ ...now, owner }), /unavailable/);
  db.prepare("UPDATE inquiry SET request=?").run(JSON.stringify({ ...request, asOf: "2001-01-01" }));
  assert.equal(cold.status(request.owner)?.status, "failed");
  await cold.execute({} as AnalysisEnv, request.owner);
  assert.equal(db.prepare("SELECT attempts FROM inquiry").get()?.attempts, 0);
  assert.equal(cold.report(request.owner), null);
});
