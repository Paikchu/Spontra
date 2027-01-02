import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { SecModelHttpError } from "../../../../ai/model-recovery.ts";
import { SecModelOutputError } from "../../../../ai/model-stream.ts";
import { initializeRequestMeter, readMeterStatus } from "../../../../ai/pi/request-budget.ts";
import { callPiJsonModel } from "../../../../ai/pi/json-model.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { ResearchSkillConfig } from "../../contract.ts";
import type { EvidenceEntry, SourceDocument } from "./evidence.ts";
import { buildDefaultSkillConfig } from "../../store/skills.ts";
import { citationIssue, linkedSources } from "./citations.ts";
import {
  challengeFeedback,
  finalizeBusinessReviewResult,
  prepareBusinessReviewPlan,
  reviewBatches,
  verifyBusinessReviewBatch,
  withInferenceChecks,
  reviewInput,
  parseReview,
  reviewHash,
  pendingReviewIssue,
  nextReviewRound,
  type BusinessReview,
  type StoredReview,
} from "./review.ts";

async function reviewBusiness(
  opts: {
    env: AnalysisEnv;
    sql: SqlStorage;
    runId: string;
    ticker: string;
    skill: ResearchSkillConfig;
    remainingMs: number;
    body: string;
    docs: SourceDocument[];
    entries: EvidenceEntry[];
    prior?: StoredReview;
    cancelled?: () => boolean;
  },
  call: typeof callPiJsonModel = callPiJsonModel,
): Promise<BusinessReview> {
  const plan = await prepareBusinessReviewPlan({
    remainingMs: opts.remainingMs,
    body: opts.body,
    docs: opts.docs,
    entries: opts.entries,
    prior: opts.prior,
  });
  if (!plan.ok) {
    return finalizeBusinessReviewResult({
      expectedChecks: plan.expectedChecks,
      failure: plan.failure,
      decisions: [],
      challenges: [],
      requests: 0,
      tokens: 0,
    });
  }
  const deadline = Date.now() + opts.remainingMs;
  const decisions = [...plan.reusable];
  const challenges: BusinessReview["challenges"] = [];
  let requests = 0;
  let tokens = 0;
  let failure: "budget" | "unavailable" | undefined;
  for (let i = 0; i < plan.batches.length && !failure; i += 1) {
    const out = await verifyBusinessReviewBatch(
      {
        env: opts.env,
        sql: opts.sql,
        runId: opts.runId,
        ticker: opts.ticker,
        skill: opts.skill,
        deadline,
        batchIndex: i,
        batch: plan.batches[i]!,
        signatures: plan.signatures,
        cancelled: opts.cancelled,
      },
      call,
    );
    requests += out.requests;
    tokens += out.tokens;
    decisions.push(...out.decisions);
    challenges.push(...out.challenges);
    if (out.failure) failure = out.failure;
  }
  return finalizeBusinessReviewResult({
    expectedChecks: plan.expectedChecks,
    failure,
    decisions,
    challenges,
    requests,
    tokens,
  });
}

const docs = [{ id: "d1", url: "https://demo.test/price", title: "价格说明", text: "试行月费按月收取，可能调整。" }];
const body = "# 测试\n\n这是永久月费。[说明](https://demo.test/price)";
test("tracking parameters do not change a source, document selectors still do", () => {
  const source = { ...docs[0]!, url: "https://demo.test/price?edition=2&utm_source=feed&utm_medium=email" };
  assert.deepEqual(linkedSources("月费[价格](https://demo.test/price?edition=2#plans)", [source]),
    [{ id: source.id, url: source.url }]);
  assert.equal(linkedSources("月费[价格](https://demo.test/price?edition=1)", [source]), null);
  assert.equal(linkedSources("月费[价格](https://demo.test/price)", [source]), null);
  const bad = body + "[错误来源](https://demo.test/other)";
  const message = citationIssue(bad, docs, []);
  assert.match(message!, /错误来源/);
  assert.doesNotMatch(message!, /demo\.test\/price/);
});
test("late figures and qualifications from a long cited document reach the independent reviewer", () => {
  const text = "Introduction. ".repeat(450) + "Usage grew by 146% in the pilot only. Not a forecast.";
  const draft = "# 业务\n\n试点用量增加 146%，保证持续增长。[数据](https://demo.test/price)";
  const input = reviewInput(draft, [{ ...docs[0]!, text }], []);
  const source = input.sources[0]!;
  assert.match(JSON.stringify(source), /146% in the pilot only\. Not a forecast/);
  assert.doesNotMatch(JSON.stringify(source), /保证持续增长/);
  for (const p of source.passages) assert.equal(text.slice(p.start, p.start + p.text.length), p.text);
});

test("review uses the spare batch space for a full cited source, without reusing a changed qualification", async () => {
  const page = { ...docs[0]!, text: "说明。".repeat(2000) + "续约时才会调整月费。" };
  const input = reviewInput(body, [page], []);
  const batch = await reviewBatches(input, undefined, [page]);
  assert.equal(batch.batches[0]?.payload.sources[0]?.excerpt, page.text);
  const other = { ...page, text: page.text + "不含服务费。" };
  const revised = await reviewBatches(input, undefined, [other]);
  assert.notEqual(batch.signatures[0], revised.signatures[0]);
  const oversized = await reviewBatches(input, undefined, [{ ...page, text: page.text.repeat(30) }]);
  assert.deepEqual(oversized.batches[0]?.payload.sources, input.sources);
});

test("review is evidence-only, refers to actual lines and settles cached input once", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      const results = db.prepare(query).all(...args);
      return { toArray: () => results };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const skill = buildDefaultSkillConfig({} as never, "business");
  const opts = {
    env: {} as never,
    sql,
    runId: "test",
    ticker: "TEST",
    skill,
    remainingMs: 120_000,
    body,
    docs,
    entries: [],
  };
  const review = await reviewBusiness(opts, async (_env, _fetch, stage, _prompt, input, _model, limit, tuning) => {
    const expected = reviewInput(body, docs, []);
    assert.deepEqual(input, { ...expected, lines: expected.lines.slice(1) });
    assert.equal(stage, "business-challenge");
    assert.ok(limit! > 55000 && limit! <= 60_000);
    tuning!.onMetrics!({
      usage: { prompt_tokens: 140, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } },
    });
    return { verdicts: [[1, "X", "试行价不支持永久承诺"]], extra: [] };
  });
  assert.equal(review.status, "reviewed");
  assert.match(challengeFeedback(review, body)!, /这是永久月费/);
  assert.equal(review.tokens, 70);
  assert.equal(readMeterStatus(sql, "test", skill.maxTokens).spent, 170);
  const invalid = await reviewBusiness(opts, async () => ({
    verdicts: [[99, "S"]],
    extra: [],
  }));
  assert.equal(invalid.status, "unavailable");
  assert.equal(challengeFeedback(invalid, body), null);
  assert.ok(readMeterStatus(sql, "test", skill.maxTokens).spent > 170);
  for (const patch of [{ remainingMs: 1000 }, { skill: { ...skill, maxTokens: 100 } }]) {
    const skipped = await reviewBusiness({ ...opts, ...patch }, async () => assert.fail("no review budget"));
    assert.equal(skipped.called, false);
    assert.equal(skipped.status, "budget");
  }
});

test("author statements are claims to be tested, never raw source material", () => {
  const input = reviewInput(body, docs, [
    { sourceId: "d1", quote: "试行月费", offset: 0, claim: "这是永久月费", scope: "所有客户" },
  ]);
  assert.doesNotMatch(JSON.stringify(input.sources), /所有客户|永久月费/);
  assert.equal(input.checks[1]!.claim, "这是永久月费");
  assert.equal(input.checks[1]!.line, 2);
  assert.match(input.sources[0]!.excerpt, /试行月费/);
  const review = parseReview(
    {
      verdicts: [
        [1, "U", "缺少期限依据"],
        [2, "X", "不支持永久"],
      ],
      extra: [],
    },
    input,
  )!;
  assert.equal(review.challenges.length, 2);
});

test("a valid quote with an unrelated claim is not proof, and an unused rejected note cannot certify a report", async () => {
  const entry = { sourceId: "d1", quote: "试行月费", offset: 0, claim: "产品取得市场第一", scope: "本地" };
  const input = reviewInput(body + "\n产品取得市场第一", docs, [entry]);
  const response = {
    verdicts: [
      [1, "S"],
      [2, "U", "定价文件不支持份额"],
    ],
    extra: [],
  };
  const verdict = parseReview(response, input)!;
  assert.equal(verdict.challenges[0]!.line, 3);
  const unused = parseReview(response, reviewInput(body, docs, [entry]))!;
  assert.equal(unused.challenges.length, 0);
  assert.equal(unused.decisions[1]!.verdict, "U");
  assert.equal(parseReview({ verdicts: [[1, "S"]], extra: [] }, input), null);
  assert.equal(
    parseReview(
      {
        verdicts: [
          [1, "S"],
          [1, "S"],
        ],
        extra: [],
      },
      input,
    ),
    null,
  );
  assert.equal(parseReview({ verdicts: [], extra: [] }, reviewInput("# 只有标题", docs, [entry])), null);
});

test("every inline source is anchored even if the bibliography or a second link is valid", () => {
  const wrong = body + " [未读取](https://wrong.test)\n## 参考资料\n[已读](https://demo.test/price)";
  assert.match(citationIssue(wrong, docs, [])!, /wrong.test/);
  assert.ok(citationIssue("# 只有目录\n## 参考资料\n[已读](https://demo.test/price)", docs, []));
  assert.equal(citationIssue(body, docs, []), null);
  assert.ok(citationIssue(body + " [ref-77]", docs, []));
});

test("revisions require a fresh review, missing checks and interrupted reviews fail closed", async () => {
  const materials = { docs, entries: [] };
  const hash = await reviewHash(body, docs, []);
  const edited = body + "\n其他段落的改动";
  const started = { status: "started" as const, draftHash: hash, round: 1, requests: 1 };
  assert.ok(await pendingReviewIssue(undefined, body, materials));
  assert.ok(await pendingReviewIssue(started, body, materials));
  const review = {
    ...started,
    status: "reviewed" as const,
    called: true,
    tokens: 10,
    ...parseReview({ verdicts: [[1, "X", "未说明试行期"]], extra: [] }, reviewInput(body, docs, []))!,
  };
  assert.ok(await pendingReviewIssue(review, body + "\n", materials));
  assert.ok(await pendingReviewIssue(review, edited, materials));
  assert.equal(nextReviewRound(review, hash), null);
  assert.equal(nextReviewRound(review, await reviewHash(edited, docs, [])), 2);
  assert.equal(nextReviewRound({ ...review, round: 5 }, await reviewHash(edited, docs, [])), null);
  assert.equal(nextReviewRound(started, hash), 2);
  assert.equal(nextReviewRound({ ...started, round: 5 }, hash), null);
  assert.equal(nextReviewRound({ ...review, status: "budget" }, hash), null);
  for (const status of ["unavailable", "budget"] as const)
    assert.ok(await pendingReviewIssue({ ...review, status }, body, materials));
  const corrected = body.replace("永久", "试行");
  const clean = {
    ...review,
    draftHash: await reviewHash(corrected, docs, []),
    ...parseReview({ verdicts: [[1, "S"]], extra: [] }, reviewInput(corrected, docs, []))!,
  };
  assert.equal(await pendingReviewIssue(clean, corrected, materials), null);
  assert.ok(await pendingReviewIssue(clean, body, materials));
});

test("multi-batch review matches every line and reuses only unchanged positive evidence", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const draft = Array.from(
    { length: 13 },
    (_, i) => `第${i + 1}款按月收取试用费。[合同](https://demo.test/price)`,
  ).join("\n");
  const skill = buildDefaultSkillConfig({} as never, "business");
  const materials = { docs, entries: [] };
  const opts = {
    env: {} as never,
    sql,
    runId: "case",
    ticker: "TEST",
    skill,
    remainingMs: 200_000,
    body: draft,
    ...materials,
  };
  const ids: number[] = [];
  const check: NonNullable<Parameters<typeof reviewBusiness>[1]> = async (_env, _fetch, _stage, _prompt, raw) => {
    const input = raw as ReturnType<typeof reviewInput>;
    assert.ok(input.checks.length <= 6);
    ids.push(...input.checks.map((c) => c.line));
    return { verdicts: input.checks.map((c) => [c.id, "S"]), extra: [] };
  };
  const first = await reviewBusiness(opts, check);
  assert.equal(first.requests, 3);
  assert.equal(first.decisions?.length, 13);
  assert.deepEqual(
    ids.sort((a, b) => a - b),
    Array.from({ length: 13 }, (_, i) => i + 1),
  );
  const prior = { ...first, round: 1, draftHash: await reviewHash(draft, docs, []) };
  assert.equal(await pendingReviewIssue(prior, draft, materials), null);
  ids.length = 0;
  const revised = await reviewBusiness({ ...opts, prior, body: draft.replace("第12款", "第十二款") }, check);
  assert.equal(revised.requests, 1);
  assert.deepEqual(ids, [12]);
  const changed = [{ ...docs[0]!, text: "该合同已经到期" }];
  assert.ok(await pendingReviewIssue(prior, draft, { docs: changed, entries: [] }));
  const rechecked = await reviewBusiness({ ...opts, prior, docs: changed }, check);
  assert.equal(rechecked.requests, 3);
  const cancelled = await reviewBusiness({ ...opts, cancelled: () => true }, check);
  assert.equal(cancelled.requests, 0);
  assert.equal(cancelled.status, "budget");
});

test("a missing judgement in one batch prevents approval of the entire revision", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(q: string, ...args: SQLInputValue[]) {
      const rows = db.prepare(q).all(...args);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const skill = buildDefaultSkillConfig({} as never, "business");
  const result = await reviewBusiness(
    {
      env: {} as never,
      sql,
      runId: "test",
      ticker: "TEST",
      skill,
      remainingMs: 210_000,
      docs,
      entries: [],
      body: Array.from({ length: 10 }, (_, i) => `企业${i}[价格](https://demo.test/price)`).join("\n"),
    },
    async (_env, _fetch, _stage, _prompt, raw) => {
      const input = raw as ReturnType<typeof reviewInput>;
      return { verdicts: input.checks.slice(0, input.checks.length === 4 ? 1 : 6).map((c) => [c.id, "S"]), extra: [] };
    },
  );
  assert.equal(result.status, "unavailable");
  assert.equal(result.requests, 3);
  assert.equal(result.decisions, undefined);
});

test("a supported inline fact cannot approve its own downstream inference", async () => {
  const report =
    "# 示例标题\n" +
    body.split("\n").at(-1)!.replace("永久", "试行") +
    " 这说明每个客户都会接受永久涨价。\n## 参考资料\n这是所有人都只能使用的计费方式。";
  const raw = reviewInput(report, docs, []);
  const input = withInferenceChecks(raw);
  const { batches } = await reviewBatches(input);
  assert.equal(batches.length, 2);
  assert.equal(batches[1]!.inference, true);
  assert.deepEqual(batches[1]!.payload.checks, [{ id: 1, line: 2, sourceIds: [] }]);
  assert.equal(parseReview({ verdicts: [[1, "S"]] }, batches[0]!.payload)!.challenges.length, 0);
  assert.equal(parseReview({ verdicts: [] }, batches[1]!.payload), null);
  const result = parseReview({ verdicts: [[1, "U", "报价不能证明用户愿意续费"]] }, batches[1]!.payload)!;
  assert.deepEqual(result.challenges, [{ line: 2, sourceId: "整行推断", objection: "报价不能证明用户愿意续费" }]);
});

// Capacity and payment failures cannot be repaired by increasing the requested output.
test("business review only retries recoverable output failures and never discards explicit objections", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = { exec(query: string, ...args: SQLInputValue[]) {
    const rows = db.prepare(query).all(...args);
    return { toArray: () => rows };
  } } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const skill = buildDefaultSkillConfig({} as never, "business");
  const opts = { env: {} as never, sql, ticker: "TEST", skill, remainingMs: 210_000,
    body: "第一项试行月费。[价格](https://demo.test/price)\n第二项试行月费。[价格](https://demo.test/price)", docs, entries: [] };
  const scenarios = [
    { name: "capacity", error: new SecModelHttpError(402, "in-flight budget exhausted", "in_flight_budget_exhausted") },
    { name: "rate", error: new SecModelHttpError(429, "rate limited") },
    { name: "transport", error: new TypeError("connection error") },
    { name: "stall", error: new SecModelOutputError("stream_stall", "stalled") },
    { name: "partial objection", response: { verdicts: [[1, "X", "原文不支持"]], extra: [] } },
    { name: "extra objection", response: { verdicts: [[1, "S"]], extra: [[1, "原文不支持"]] } },
  ];
  for (const scenario of scenarios) {
    const caps: number[] = [];
    const review = await reviewBusiness({ ...opts, runId: scenario.name }, async (_env, _fetch, _stage, _prompt, raw, _m, _ms, tuning) => {
      caps.push(tuning!.maxTokens!);
      const input = raw as ReturnType<typeof reviewInput>;
      if (caps.length > 1) return { verdicts: input.checks.map(c => [c.id, "S"]), extra: [] };
      if (scenario.error) throw scenario.error;
      return scenario.response!;
    });
    assert.deepEqual(caps, [12_288], scenario.name);
    assert.equal(review.status, "unavailable", scenario.name);
    assert.equal(review.decisions, undefined);
  }
  for (const mode of ["output_token_limit", "invalid_json", "stream_incomplete", "partial-positive"] as const) {
    const caps: number[] = [];
    const result = await reviewBusiness({ ...opts, runId: mode }, async (_env, _fetch, _stage, _prompt, raw, _m, _ms, tuning) => {
      caps.push(tuning!.maxTokens!);
      if (caps.length === 1) {
        if (mode === "partial-positive") return { verdicts: [[1, "I"]], extra: [] };
        throw new SecModelOutputError(mode, "output incomplete");
      }
      const input = raw as ReturnType<typeof reviewInput>;
      return { verdicts: input.checks.map(c => [c.id, "S"]), extra: [] };
    });
    assert.deepEqual(caps, [12_288, 16_384], mode);
    assert.equal(result.status, "reviewed", mode);
    assert.equal(result.decisions?.length, 2);
  }
});
