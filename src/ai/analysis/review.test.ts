import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import {
  createReviewAgent,
  planAnalysis,
  type ReviewDraft,
  type ReviewEvidence,
  type ReviewModel,
  type ReviewOptions,
  type ReviewState,
} from "./review.ts";

const env = {} as AnalysisEnv;
const sources = (): ReviewEvidence[] => [
  { id: "contracts", label: "Contracts", text: "Service contracts are cancellable until the order becomes firm." },
  { id: "credit", label: "Guarantees", text: "Credit support applies only if a partner defaults." },
  { id: "inventory", label: "Stock", text: "Inventory was counted at quarter end." },
];
function draft(text = "Service contracts are cancellable.", refs = ["contracts"]): ReviewDraft {
  return { fingerprint: "frozen-version", sections: [{ id: "summary", text, refs }] };
}
const issue = (severity: "P0" | "P1" | "P2") => ({
  severity,
  section: "summary",
  claim: "All service contracts are irrevocable.",
  problem: "The cancellation clause was omitted.",
  correction: "State the cancellation condition.",
  refs: ["contracts"],
});
const approval = () => ({
  verdict: "approve",
  issues: [],
  resolutions: [],
  tested: [{ claim: "The cancellation clause matches.", refs: ["contracts"] }],
});
const rejection = () => ({ ...approval(), verdict: "revise", issues: [issue("P0")] });
const resolution = (id: string, status = "resolved") => ({
  id,
  status,
  reason: "Checked against the clause.",
  refs: ["contracts"],
});
const reply = (id: string, action = "accept", refs = ["contracts"]) => ({
  responses: [{ id, action, message: "The paragraph states the cancellation condition.", refs }],
});
const defaults = () => planAnalysis({ kind: "filing", historyCount: 1, evidenceCount: 3, complex: false });
type Request = Parameters<ReviewModel>[0];

// Deterministic model, including the reviewer's own search. No network or author transcript.
function fixture(decide: (request: Request) => unknown = approval, extra: Partial<ReviewOptions> = {}) {
  const requests: Request[] = [];
  const options: ReviewOptions = {
    ticker: "ACME",
    runId: "r1",
    asOf: "2026-06-30",
    kind: "filing",
    evidence: sources,
    plan: defaults(),
    ...extra,
  };
  const model: ReviewModel = async (request) => {
    requests.push(request);
    const result = request.stage.startsWith("analysis-search-")
      ? { queries: ["service contracts", "credit support"] }
      : await decide(request);
    return { result, usage: { input: 80, cached: 50, output: 20 } };
  };
  return { reviewer: createReviewAgent(env, options, model), requests };
}

test("P0 correction is independently rechecked and only the corrected version can be reused", async () => {
  let id = "";
  const { reviewer, requests } = fixture(() => (id ? { ...approval(), resolutions: [resolution(id)] } : rejection()));
  const initial = draft("All service contracts are irrevocable.");
  assert.equal((await reviewer.review(initial)).ok, false);
  assert.equal(requests.length, 2);
  assert.equal(await reviewer.approved(initial), false);
  id = reviewer.state.rounds[0]!.issues[0]!.id;
  assert.equal((await reviewer.review(initial, reply(id))).ok, false);
  assert.equal(requests.length, 2);

  const corrected = draft();
  assert.equal((await reviewer.review(corrected, reply(id))).ok, true);
  assert.ok(requests.length > 2);
  const calls = requests.length;
  const receipt = reviewer.receipt()!;
  assert.equal(receipt.independentSemanticReview, true);
  assert.equal(receipt.verdict, "approve");
  assert.equal(receipt.rounds.length, 2);
  assert.equal(receipt.rounds[1]!.resolutions[0]!.id, id);
  assert.equal(receipt.rounds[1]!.replies[0]!.action, "accept");
  assert.equal(await reviewer.approved(initial), false);
  assert.equal(await reviewer.approved({ ...corrected, fingerprint: "changed-chart" }), false);
  assert.equal((await reviewer.review(structuredClone(corrected))).ok, true);
  assert.equal(requests.length, calls);
  assert.equal(reviewer.state.usedTokens, 100 * calls);
  receipt.rounds[1]!.verdict = "revise";
  assert.equal(await reviewer.approved(corrected), true);
});

test("a substantiated contest may leave the draft unchanged, but only the reviewer can close it", async () => {
  let id = "";
  const { reviewer, requests } = fixture(() => (id ? { ...approval(), resolutions: [resolution(id)] } : rejection()));
  const item = draft();
  assert.equal((await reviewer.review(item)).ok, false);
  id = reviewer.state.rounds[0]!.issues[0]!.id;
  const response = reply(id, "contest", ["contracts", "credit"]);
  assert.equal((await reviewer.review(item, response)).ok, true);
  const decision = requests.at(-1)!.payload as { evidence: ReviewEvidence[]; replies: unknown[] };
  assert.deepEqual(decision.replies, response.responses);
  assert.ok(decision.evidence.some((row) => row.id === "credit"));
  assert.equal(await reviewer.approved(item), true);
});

test("accept and partial need changes in the disputed section, including after a wake", async () => {
  const item = draft("All service contracts are irrevocable.", ["contracts", "credit"]);
  item.sections.push({ id: "other", text: "Stock was counted.", refs: ["inventory"] });
  const first = fixture(rejection);
  assert.equal((await first.reviewer.review(item)).ok, false);
  const id = first.reviewer.state.rounds[0]!.issues[0]!.id;
  const { reviewer, requests } = fixture(() => ({ ...approval(), resolutions: [resolution(id)] }));
  Object.assign(reviewer.state, structuredClone(first.reviewer.state));
  const unrelated = structuredClone(item);
  unrelated.fingerprint = "changed-metadata";
  unrelated.sections[1]!.text = "Stock was counted on Friday.";
  unrelated.sections[0]!.text = "  All service   contracts are irrevocable. ";
  unrelated.sections[0]!.refs = ["credit", "contracts", "credit", "unknown"];
  for (const action of ["accept", "partial"]) {
    const blocked = await reviewer.review(unrelated, reply(id, action));
    assert.equal(blocked.ok, false);
    assert.match(blocked.feedback ?? "", /summary/);
    assert.equal(await reviewer.approved(unrelated), false);
  }
  assert.equal(requests.length, 0);
  unrelated.sections[0]!.text = "Service contracts are cancellable until the order is firm.";
  assert.equal((await reviewer.review(unrelated, reply(id, "partial"))).ok, true);
  assert.equal(requests.length, 1);
});

test("a genuine citation correction or removing the disputed section still requires a decision", async () => {
  for (const remove of [false, true]) {
    let id = "";
    const { reviewer, requests } = fixture(() => (id ? { ...approval(), resolutions: [resolution(id)] } : rejection()));
    const item = draft("Service contracts are cancellable.", ["credit"]);
    item.sections.push({ id: "other", text: "Other matters.", refs: ["credit"] });
    await reviewer.review(item);
    id = reviewer.state.rounds[0]!.issues[0]!.id;
    if (remove) item.sections.shift();
    else item.sections[0]!.refs = ["contracts"];
    assert.equal(await reviewer.approved(item), false);
    assert.equal((await reviewer.review(item, reply(id))).ok, true);
    assert.equal(requests.filter((r) => r.stage.startsWith("analysis-review-")).length, 2);
    if (remove) assert.equal(requests.filter((r) => r.stage.startsWith("analysis-search-")).length, 2);
  }
});

test("each resolution needs its own evidence, including new counterevidence supplied by the author", async () => {
  for (const crossIssue of [true, false]) {
    const { reviewer } = fixture(({ stage }) => {
      if (stage === "analysis-review-1")
        return {
          ...rejection(),
          issues: [issue("P0"), { ...issue("P1"), refs: ["inventory"] }],
        };
      return {
        ...approval(),
        resolutions: [
          { ...resolution("R1-1"), refs: [crossIssue ? "inventory" : "credit"] },
          { ...resolution("R1-2"), refs: ["inventory"] },
        ],
      };
    });
    const item = draft("Service contracts are cancellable. Stock was counted.", ["contracts", "inventory"]);
    assert.equal((await reviewer.review(item)).ok, false);
    const responses = [
      ...reply("R1-1", "contest", ["credit"]).responses,
      ...reply("R1-2", "contest", ["inventory"]).responses,
    ];
    const result = await reviewer.review(item, { responses });
    assert.equal(result.ok, !crossIssue);
    assert.equal(await reviewer.approved(item), !crossIssue);
    if (crossIssue) assert.match(result.feedback ?? "", /R1-1/);
  }
});

test("unknown, duplicate, unevidenced and self-approved P0 responses never reach the reviewer", async () => {
  const { reviewer, requests } = fixture(rejection);
  await reviewer.review(draft("All service contracts are irrevocable."));
  const id = reviewer.state.rounds[0]!.issues[0]!.id;
  const valid = reply(id).responses[0]!;
  for (const bad of [
    undefined,
    reply("invented"),
    reply(id, "contest", ["fiction"]),
    reply(id, "accept", []),
    { responses: [valid, valid] },
    { responses: [{ ...valid, status: "resolved" }] },
    { responses: [valid], verdict: "approve" },
  ]) {
    assert.equal((await reviewer.review(draft(), bad)).ok, false);
    assert.equal(await reviewer.approved(draft()), false);
  }
  assert.equal(requests.length, 2);
  assert.equal(reviewer.state.rounds.length, 1);
});

test("reviewer must resolve every open issue, and upheld objections cannot accompany approval", async () => {
  for (const missing of [true, false]) {
    let id = "";
    const { reviewer } = fixture(() =>
      id ? { ...approval(), resolutions: missing ? [] : [resolution(id, "upheld")] } : rejection(),
    );
    await reviewer.review(draft("All service contracts are irrevocable."));
    id = reviewer.state.rounds[0]!.issues[0]!.id;
    assert.equal((await reviewer.review(draft(), reply(id))).ok, false);
    assert.equal(await reviewer.approved(draft()), false);
  }
});

test("P2 is recorded without blocking approval, P0 and P1 cannot be waved through", async () => {
  for (const severity of ["P2", "P1", "P0"] as const) {
    const { reviewer } = fixture(() => ({ ...approval(), issues: [issue(severity)] }));
    assert.equal((await reviewer.review(draft())).ok, severity === "P2");
    assert.equal(await reviewer.approved(draft()), severity === "P2");
    if (severity === "P2") assert.equal(reviewer.receipt()!.rounds[0]!.issues[0]!.severity, "P2");
  }
});

test("an unrelated search result cannot authorize a draft whose cited references are all unknown", async () => {
  const { reviewer } = fixture();
  const item = draft("A missing exhibit supports this conclusion.", ["missing-exhibit"]);
  assert.equal((await reviewer.review(item)).ok, false);
  assert.equal(await reviewer.approved(item), false);
});

test("a reviewer cannot cite unseen evidence, even when that ID exists in the original library", async () => {
  for (const ref of ["invented", "inventory"]) {
    const { reviewer, requests } = fixture(() => ({
      ...approval(),
      tested: [{ claim: "The issue was reviewed.", refs: [ref] }],
    }));
    assert.equal((await reviewer.review(draft())).ok, false);
    assert.equal(await reviewer.approved(draft()), false);
    const payload = requests.at(-1)!.payload as { evidence: ReviewEvidence[] };
    assert.ok(payload.evidence.every((item) => item.id !== ref));
  }
});

test("empty and conflicting evidence are rejected without sending a model request", async () => {
  const item = sources()[0]!;
  for (const evidence of [[], [item, { ...item, text: "Contradictory duplicate." }]]) {
    const { reviewer, requests } = fixture(approval, { evidence: () => evidence });
    assert.equal((await reviewer.review(draft())).ok, false);
    assert.equal(requests.length, 0);
  }
});

test("invalid decisions, empty checks, unknown sections and unavailable models fail closed", async () => {
  for (const response of [
    null,
    { verdict: "approve" },
    { ...approval(), tested: [] },
    { ...approval(), issues: [{ ...issue("P2"), section: "missing" }] },
    { ...approval(), verdict: "revise" },
  ]) {
    const { reviewer, requests } = fixture(() => response);
    assert.equal((await reviewer.review(draft())).ok, false);
    assert.equal(await reviewer.approved(draft()), false);
    assert.notEqual(reviewer.receipt()?.verdict, "approve");
    assert.ok(requests.length <= 3);
  }
  const { reviewer } = fixture(() => {
    throw Error("Reviewer unavailable");
  });
  assert.equal((await reviewer.review(draft())).ok, false);
  assert.equal(reviewer.receipt()?.verdict, "unavailable");
  assert.equal(await reviewer.approved(draft()), false);
  assert.ok(reviewer.state.usedTokens > 100);
});

test("the reviewer cannot race a second round or a simultaneous challenge", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { reviewer, requests } = fixture(async () => {
    await wait;
    return approval();
  });
  const first = reviewer.review(draft());
  try {
    assert.equal((await reviewer.review(draft())).ok, false);
    assert.equal((await reviewer.challenge({ query: "service contracts" })).ok, false);
    assert.equal(await reviewer.approved(draft()), false);
  } finally {
    release();
  }
  assert.equal((await first).ok, true);
  assert.equal(requests.length, 2);
});

test("a preflight challenge cannot issue approval or consume the final review decision", async () => {
  const { reviewer, requests } = fixture((r) =>
    r.stage === "analysis-challenge" ? { answer: "Check the cancellation clause.", refs: ["contracts"] } : approval(),
  );
  const input = { query: "service contracts" };
  assert.equal((await reviewer.challenge(input)).ok, true);
  assert.equal(await reviewer.approved(draft()), false);
  assert.equal((await reviewer.challenge(input)).ok, false);
  assert.equal((await reviewer.review(draft())).ok, true);
  assert.equal(requests.length, 3);
});

test("review allowance is reserved separately and bounded before spending", async () => {
  const small = planAnalysis({ kind: "filing", evidenceCount: 1, historyCount: 0, complex: false });
  const large = planAnalysis({ kind: "filing", evidenceCount: 80, historyCount: 4, complex: true });
  assert.ok(large.totalTokens > small.totalTokens && large.reviewTokens > small.reviewTokens);
  for (const plan of [small, large]) {
    assert.equal(plan.maxTokens + plan.reviewTokens, plan.totalTokens);
    for (const [override, expected] of [
      [{ reviewTokens: 1 }, 0],
      [{ maxCalls: 1 }, 1],
    ] as const) {
      const { reviewer, requests } = fixture(approval, { kind: "filing", plan: { ...plan, ...override } });
      assert.equal((await reviewer.review(draft())).ok, false);
      assert.equal(await reviewer.approved(draft()), false);
      assert.equal(requests.length, expected);
    }
  }
});

test("restoring a prior approval requires the same subject, cutoff, run, domain and evidence", async () => {
  const original = fixture();
  assert.equal((await original.reviewer.review(draft())).ok, true);
  const prior = structuredClone(original.reviewer.state);
  const recovered = fixture();
  Object.assign(recovered.reviewer.state, structuredClone(prior));
  assert.equal(await recovered.reviewer.approved(draft()), true);
  assert.equal((await recovered.reviewer.review(draft())).ok, true);
  assert.equal(recovered.requests.length, 0);
  for (const change of [
    { ticker: "OTHER" },
    { asOf: "2026-07-01" },
    { runId: "r2" },
    { instructions: "Use updated definitions." },
    { history: ["Another prior hypothesis."] },
    {
      evidence: () => sources().map((s) => (s.id === "contracts" ? { ...s, text: "Cancellation rights expired." } : s)),
    },
  ]) {
    const { reviewer } = fixture(approval, change);
    Object.assign(reviewer.state, structuredClone(prior));
    assert.equal(await reviewer.approved(draft()), false, JSON.stringify(Object.keys(change)));
  }
});

test("approval rechecks the full async evidence snapshot without invalidating a reordered index", async () => {
  let rows = sources();
  const { reviewer, requests } = fixture(approval, { evidence: async () => rows });
  assert.equal((await reviewer.review(draft())).ok, true);
  const packet = requests[1]!.payload as { sections: ReviewDraft["sections"]; evidence: ReviewEvidence[] };
  assert.deepEqual(packet.sections[0]!.refs, ["contracts"]);
  assert.ok(packet.evidence.some((row) => row.id === "contracts"));
  rows = rows.toReversed();
  assert.equal(await reviewer.approved(draft()), true);
  rows.push({ id: "new", label: "Amendment", text: "An amendment changed the cancellation clause." });
  assert.equal(await reviewer.approved(draft()), false);
  assert.equal((await reviewer.review(draft())).ok, true);
  assert.ok(requests.length > 2);
});

test("budget checkpoint precedes the model call and survives interruption before settlement", async () => {
  const options: ReviewOptions = {
    kind: "filing",
    ticker: "ACME",
    runId: "r1",
    asOf: "2026-06-30",
    plan: { ...defaults(), maxCalls: 1 },
    evidence: sources,
  };
  const events: string[] = [];
  const checkpoints: ReviewState[] = [];
  const reviewerRef: { current?: ReturnType<typeof createReviewAgent> } = {};
  const reviewer = createReviewAgent(
    env,
    {
      ...options,
      onCheckpoint: () => {
        if (reviewerRef.current) checkpoints.push(structuredClone(reviewerRef.current.state));
        events.push("save");
      },
    },
    async () => {
      events.push("send");
      throw Error("connection lost");
    },
  );
  reviewerRef.current = reviewer;
  assert.equal((await reviewer.review(draft())).ok, false);
  assert.ok(events.indexOf("send") > events.indexOf("save"));
  const pending = checkpoints.find((state) => state.calls === 1)!;
  assert.ok(pending.usedTokens > 0);
  assert.equal(pending.usedTokens, pending.charges[0]!.reserved);
  const recovered = fixture(approval, options);
  Object.assign(recovered.reviewer.state, pending);
  assert.equal((await recovered.reviewer.review(draft())).ok, false);
  assert.equal(recovered.requests.length, 0);
});

test("completion limit triggers a bounded compact verdict on the same evidence and bills the failed attempt once", async () => {
  const { reviewer, requests } = fixture((request) => {
    if (!request.compact) {
      request.onUsage?.({ input: 200, output: 1500, cached: 40 });
      throw Error("stream hit the output token limit");
    }
    return approval();
  });
  assert.equal((await reviewer.review(draft())).ok, true);
  assert.equal(requests.length, 3);
  assert.equal(requests[1]?.compact, false);
  assert.equal(requests[2]?.compact, true);
  assert.equal(reviewer.state.usedTokens, 1900);
  assert.equal(reviewer.state.usage.output, 1540);
  assert.equal(reviewer.state.charges[1]?.failed, true);
  assert.deepEqual(
    (requests[1]?.payload as { evidence: unknown }).evidence,
    (requests[2]?.payload as { evidence: unknown }).evidence,
  );
});

test("long source ids round-trip through short review aliases and a detailed list of checks", async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: "immutable-source-of-revenue-and-cashflows-" + i,
    label: "Revenue",
    text: "Dated quarterly cash flow " + i,
  }));
  const { reviewer } = fixture(
    (request) => {
      const { evidence } = request.payload as { evidence: ReviewEvidence[] };
      assert.equal(evidence.length, 9);
      assert.ok(evidence.every((r) => /^E\d+$/.test(r.id)));
      return { ...approval(), tested: evidence.map((r) => ({ claim: r.text, refs: evidence.map((e) => e.id) })) };
    },
    { evidence: () => rows },
  );
  assert.equal(
    (
      await reviewer.review(
        draft(
          "Cash conversion",
          rows.map((r) => r.id),
        ),
      )
    ).ok,
    true,
  );
  assert.deepEqual(
    reviewer.receipt()?.rounds[0]?.tested[0]?.refs,
    rows.map((r) => r.id),
  );
});

test("budget refusal ends a review without sending smaller substitute drafts to evade the limit", async () => {
  const { reviewer, requests } = fixture(approval, { plan: { ...defaults(), reviewTokens: 100 } });
  assert.equal((await reviewer.review(draft())).ok, false);
  assert.equal((await reviewer.review(draft("Short"))).ok, false);
  assert.equal(requests.length, 0);
  assert.equal(reviewer.receipt()?.verdict, "unavailable");
});

test("recheck reuses the independent search but never drops changed or disputed sections", async () => {
  let id = "";
  const { reviewer, requests } = fixture(() => (id ? { ...approval(), resolutions: [resolution(id)] } : rejection()));
  const item = draft("All contracts irrevocable.");
  item.sections.push(
    { id: "unchanged", text: "The company holds inventory.", refs: ["inventory"] },
    { id: "financing", text: "Limited guarantees", refs: ["credit"] },
  );
  assert.equal((await reviewer.review(item)).ok, false);
  id = reviewer.state.rounds[0]!.issues[0]!.id;
  item.sections[0]!.text = "The order can be cancelled.";
  item.sections[2]!.text = "Contingent guarantees";
  assert.equal((await reviewer.review(item, reply(id))).ok, true);
  assert.deepEqual(
    requests.map((r) => r.stage),
    ["analysis-search-1", "analysis-review-1", "analysis-review-2"],
  );
  const packet = requests.at(-1)!.payload as { sections: { id: string }[] };
  assert.deepEqual(
    packet.sections.map((s) => s.id),
    ["summary", "financing"],
  );
  assert.equal(await reviewer.approved(item), true);
  item.sections[1]!.text = "Inventory increased";
  assert.equal(await reviewer.approved(item), false);
});
