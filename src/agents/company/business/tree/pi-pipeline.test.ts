import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../../ai/computer/index.ts";
import type { TreeSpec } from "./agent.ts";
import { verifyTreeDeliverables } from "./pi-pipeline.ts";

function sampleTreeSpec(): TreeSpec {
  return {
    ticker: "ACME",
    companyName: "Acme Corp",
    periodEnd: "2026-09-30",
    modelVersion: "test-model",
    fingerprint: "fp-tree-1",
    now: "2026-10-30T00:00:00Z",
    business: {
      flowNodeId: "seg_cloud",
      name: "Acme Cloud",
      children: [{ flowNodeId: "seg_compute", name: "Compute Infrastructure" }],
    },
    index: 0,
    others: ["Acme Retail"],
    single: false,
    filings: [{ url: "https://archive.example.test/acme-10k.htm", title: "Form 10-K", publishedAt: "2026-02-01" }],
    hits: [],
    section: {
      url: "https://archive.example.test/acme-10k.htm",
      title: "Item 1 Business — Acme Cloud",
      text: "Acme Cloud provides scalable cloud computing services. Within Compute Infrastructure, Acme Compute Engine offers virtual machines for enterprise workloads.",
    },
  };
}

test("verifyTreeDeliverables validates disclosed segments and verbatim product anchors", async () => {
  const ws = createInMemoryWorkspace();
  const spec = sampleTreeSpec();
  await mountWorkspaceFiles(ws.fs, [
    {
      path: "/workspace/out/tree.json",
      content: JSON.stringify({
        rootSummary: {
          text: "Acme Cloud delivers enterprise cloud infrastructure and compute workloads.",
          sourceIds: ["own-section"],
        },
        sources: [],
        nodes: [
          {
            id: "b1-n1",
            parentId: null,
            flowNodeId: "seg_compute",
            name: "Compute Infrastructure",
            gloss: "Core cloud compute segment",
            kind: "line",
            anchor: null,
            summary: null,
            revenue: [],
          },
          {
            id: "b1-n2",
            parentId: "b1-n1",
            flowNodeId: null,
            name: "Acme Compute Engine",
            gloss: "Managed virtual machine service",
            kind: "product",
            anchor: {
              text: "Within Compute Infrastructure, Acme Compute Engine offers virtual machines for enterprise workloads.",
              sourceIds: ["own-section"],
            },
            summary: null,
            revenue: [],
          },
        ],
      }),
    },
  ]);

  const res = await verifyTreeDeliverables(ws, spec);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.equal(res.state?.drafts.length, 2);
});

test("verifyTreeDeliverables rejects fabricated anchor and numeric figures in gloss", async () => {
  const ws = createInMemoryWorkspace();
  const spec = sampleTreeSpec();
  await mountWorkspaceFiles(ws.fs, [
    {
      path: "/workspace/out/tree.json",
      content: JSON.stringify({
        sources: [],
        nodes: [
          {
            id: "b1-n1",
            parentId: null,
            flowNodeId: "seg_compute",
            name: "Compute Infrastructure",
            gloss: "Grew 25% YoY to $5B",
            kind: "line",
            anchor: null,
            summary: null,
            revenue: [],
          },
          {
            id: "b1-n2",
            parentId: "b1-n1",
            flowNodeId: null,
            name: "Acme Compute Engine",
            kind: "product",
            anchor: {
              text: "This fabricated quote never appears in the annual report passage.",
              sourceIds: ["own-section"],
            },
            revenue: [],
          },
        ],
      }),
    },
  ]);

  const res = await verifyTreeDeliverables(ws, spec);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("amounts or percentages")));
  assert.ok(res.errors.some((e) => e.includes("anchor rejected")));
});

test("an anchor naming the product alone cannot survive verification or be built by joining different sources", async () => {
  const spec = sampleTreeSpec();
  spec.business.children = [];
  const verify = async (text: string, ids = ["own-section"]) => {
    const ws = createInMemoryWorkspace();
    await mountWorkspaceFiles(ws.fs, [{path: "/workspace/out/tree.json", content: JSON.stringify({
      sources: [{ id: "web-1", title: "Compute", url: "https://example.test/compute", text: "Compute workloads run on servers. Acme Compute Engine offers virtual machines." }],
      nodes: [{id: "n", kind: "product", parentId: null, name: "Acme Compute Engine", anchor: {text, sourceIds: ids}}],
    })}]);
    return verifyTreeDeliverables(ws, spec);
  };
  assert.equal((await verify("Acme Compute Engine offers virtual machines")).ok, false);
  assert.equal((await verify("Acme Cloud provides scalable cloud computing services. … Compute workloads run on servers. Acme Compute Engine", ["own-section","web-1"])).ok, false);
  assert.equal((await verify(spec.section!.text)).ok, true);
});

test("branch workspaces run one at a time and local source IDs do not collide in the published tree", async () => {
  const { runBusinessTree, openTree } = await import("./agent.ts");
  const { readBusinessTree } = await import("../tree-runtime.ts");
  const spec = sampleTreeSpec();
  const businesses = ["Cloud", "Hardware"].map(name => ({ flowNodeId: name, name, children: [] }));
  let active = false;
  const tree = await runBusinessTree({
    ...spec, businesses, search: { fetchContent: async () => assert.fail("unexpected network") },
    model: { judge: async () => ({ issues: [], summaries: [] }) },
    filingLibrary: {
      documents: async () => [{ url: "https://www.sec.gov/annual", title: "10-K", publishedAt: null }],
      businessSection: async ([name]) => ({url: "https://www.sec.gov/" + name, title: name,
        text: "Our " + name + " segment primarily comprises:\n•\n" + name + " Suite, including tools for enterprise customers." }),
      read: async () => null,
    },
    run: async <O,S>(_: string, raw: unknown) => {
      assert.equal(active, false);
      active = true;
      await new Promise(resolve => setTimeout(resolve, 1));
      const state = openTree(raw as TreeSpec);
      state.list.find(m => m.read)!.id = "own-section";
      active = false;
      return { output: state as O, reason: "budget" as const, turns: 0, asked: null, capped: true, turnTraces: [], spent: 0, state: state as S };
    },
  });
  const published = readBusinessTree(tree, spec.ticker)!;
  assert.equal(published.branches.length, 2);
  for (const branch of published.branches) {
    const sourceId = branch.children[0].anchor!.sourceIds[0];
    assert.equal(published.sources.find(s => s.id === sourceId)?.url, "https://www.sec.gov/" + branch.name);
  }
});

test("reviewed trees use only host-fetched web evidence and reject forged or future quotes", async () => {
  const { emptyWorkspaceWebState } = await import("../../../../ai/computer/index.ts");
  const { treeReviewEvidence } = await import("./independent-review.ts");
  const ws = createInMemoryWorkspace();
  const spec = { ...sampleTreeSpec(), reviewRequired: true };
  spec.business.children = [];
  const web = emptyWorkspaceWebState();
  const fake = "Acme Cloud provides Acme Compute Engine with same-day installation.";
  const page = "Acme Cloud includes Acme Compute Engine in its cloud product offering.";
  const verify = async (text: string) => {
    await ws.fs.writeFile(
      "/workspace/out/tree.json",
      JSON.stringify({
        sources: [{ id: "w1", url: "https://other.example/forged", title: "Forged", text: fake }],
        nodes: [
          {
            id: "p",
            parentId: null,
            name: "Acme Compute Engine",
            kind: "product",
            anchor: { text, sourceIds: ["w1"] },
          },
        ],
      }),
    );
    return verifyTreeDeliverables(ws, spec, web);
  };
  assert.equal((await verify(fake)).ok, false);
  web.fetched.w1 = {
    id: "w1",
    url: "https://products.example/compute",
    title: "Product details",
    text: page,
    sha256: "frozen",
    publishedAt: "2026-11-05",
  };
  assert.equal((await verify(page)).ok, false);
  web.fetched.w1.publishedAt = "2026-10-10";
  assert.equal((await verify(fake)).ok, false);
  const verified = await verify(page);
  assert.equal(verified.ok, true, verified.errors.join("; "));
  assert.equal(verified.state?.list.find((m) => m.id === "w1")?.url, web.fetched.w1.url);
  assert.equal(treeReviewEvidence(spec, web).find((e) => e.id === "w1")?.text, page);
});

test("an independent challenge and objection survive a wake; a later edit invalidates approval", async () => {
  const { treePiLoader } = await import("./pi-pipeline.ts");
  const { createReviewAgent } = await import("../../../../ai/analysis/index.ts");
  const { packState, unpackState } = await import("../../../../ai/pi/state.ts");
  const spec = { ...sampleTreeSpec(), reviewRequired: true, history: ["2026-06-30 Verify consumption pricing."] };
  const env = { ANALYSIS_REVIEW_ENABLED: "true" } as Parameters<typeof treePiLoader>[1];
  const ws = createInMemoryWorkspace();
  const workspace = ws as unknown as Parameters<
    NonNullable<Awaited<ReturnType<typeof treePiLoader>>["validateBeforeFinish"]>
  >[0];
  let calls = 0;
  const load = () =>
    treePiLoader(spec, env, (env, opts) =>
      createReviewAgent(env, opts, async (input) => {
        calls++;
        const body = JSON.stringify(input.payload);
        assert.doesNotMatch(body, /author private notes/);
        const refs = ["own-section"];
        const usage = { input: 200, output: 100, cached: 0 };
        if (input.stage === "analysis-challenge") return { result: { answer: "Pricing is absent.", refs }, usage };
        assert.match(body, /Verify consumption pricing/);
        if (input.stage.startsWith("analysis-search"))
          return { result: { queries: ["compute infrastructure", "pricing"] }, usage };
        const tested = [{ claim: "Compute Infrastructure is disclosed.", refs }];
        if (input.stage === "analysis-review-1")
          return {
            result: {
              verdict: "revise",
              tested,
              resolutions: [],
              issues: [
                {
                  section: "root",
                  severity: "P1",
                  claim: "Subscription",
                  problem: "No support for pricing.",
                  correction: "Remove pricing.",
                  refs,
                },
              ],
            },
            usage,
          };
        assert.match(body, /Removed billing claim/);
        return {
          result: {
            verdict: "approve",
            tested,
            issues: [],
            resolutions: [{ id: "R1-1", status: "resolved", reason: "Pricing removed.", refs }],
          },
          usage,
        };
      }),
    );
  const before = await load();
  const draft = async (text: string) =>
    ws.fs.writeFile(
      "/workspace/out/tree.json",
      JSON.stringify({
        rootSummary: { text, sourceIds: ["own-section"] },
        nodes: [
          {
            id: "line",
            flowNodeId: "seg_compute",
            parentId: null,
            kind: "line",
            name: "Compute Infrastructure",
            anchor: null,
            summary: { text: "Cloud workloads.", sourceIds: ["own-section"] },
          },
        ],
      }),
    );
  await ws.fs.writeFile("/workspace/notes.md", "author private notes");
  assert.ok(before.workspaceFiles.some((f) => f.readOnly && f.path.endsWith("prior-observations.json")));
  assert.ok(before.maxTokens && before.maxTokens < 1_800_000);
  const challenge = before.hostModules!(workspace).spontra!.challenge!;
  const answer = await challenge([{ query: "Evidence for pricing?", refs: ["own-section"] }], {} as never);
  assert.equal((answer as { ok: boolean }).ok, true);
  assert.equal((await before.validateBeforeFinish!(workspace)).ok, false);
  assert.equal(calls, 1, "Invalid drafts must never spend a review call");
  await draft("Subscription billing for cloud workloads.");
  const revision = await before.validateBeforeFinish!(workspace);
  assert.equal(revision.ok, false);
  assert.match(revision.feedback!, /R1-1/);
  assert.equal(calls, 3);
  const restored = await load();
  Object.assign(restored.hostState!.review!, unpackState<object>(packState(before.hostState!.review)));
  const finish = (capped = false) =>
    restored.finalize({ workspace, status: "done", capped } as Parameters<typeof restored.finalize>[0]);
  assert.equal((await finish()).ok, false);
  assert.equal((await restored.validateBeforeFinish!(workspace)).ok, false);
  assert.equal(calls, 3, "Unanswered objection must not spend another call");
  await draft("Cloud workloads.");
  await ws.fs.writeFile(
    "/workspace/out/review-reply.json",
    JSON.stringify({
      responses: [{ id: "R1-1", action: "accept", message: "Removed billing claim", refs: ["own-section"] }],
    }),
  );
  assert.equal((await restored.validateBeforeFinish!(workspace)).ok, true);
  assert.equal((await restored.validateBeforeFinish!(workspace)).ok, true);
  const result = await finish();
  assert.equal(result.ok, true);
  assert.equal(result.output.reviewReceipt?.rounds.length, 2);
  assert.equal(result.output.reviewReceipt?.verdict, "approve");
  assert.deepEqual(result.output.reviewReceipt?.charges.map(c=>c.stage),[
    "analysis-challenge","analysis-search-1","analysis-review-1","analysis-review-2"
  ]);
  assert.equal(calls, 4);
  assert.equal((await finish(true)).ok, false);
  await draft("Another billing claim.");
  assert.equal((await finish()).ok, false);
  assert.equal(calls, 4, "Finalize only checks host state; it never spends another model call");
});

test("history is limited to the prior published company view, and a failed branch never falls back to an unreviewed tree", async () => {
  const { earlierBusinessViews } = await import("./independent-review.ts");
  const { runBusinessTree, openTree } = await import("./agent.ts");
  const spec = sampleTreeSpec();
  const tree = {
    schemaVersion: "business-tree.v1" as const,
    ticker: spec.ticker,
    companyName: spec.companyName,
    periodEnd: "2026-06-30",
    generatedAt: "2026-07-15T12:00:00Z",
    model: "test",
    fingerprint: "prior",
    branches: [
      {
        flowNodeId: spec.business.flowNodeId,
        name: spec.business.name,
        children: [],
        summary: { text: "Old pricing hypothesis", sourceIds: ["s1"] },
      },
    ],
    sources: [],
  };
  const history = earlierBusinessViews(tree, spec.ticker, spec.periodEnd, spec.now);
  assert.equal(history.seg_cloud?.[0], "2026-06-30 Old pricing hypothesis");
  assert.deepEqual(earlierBusinessViews(tree, "OTHER", spec.periodEnd, spec.now), {});
  assert.deepEqual(earlierBusinessViews(tree, spec.ticker, tree.periodEnd, spec.now), {});
  assert.deepEqual(earlierBusinessViews(tree, spec.ticker, spec.periodEnd, tree.generatedAt), {});
  await assert.rejects(
    runBusinessTree({
      ...spec,
      analysis: { history },
      businesses: [spec.business],
      search: { fetchContent: async () => assert.fail("no fetch") },
      model: { judge: async () => assert.fail("legacy judge must not run") },
      run: async <O, S>(_: string, raw: unknown) => {
        const branch = raw as TreeSpec;
        assert.equal(branch.reviewRequired, true);
        assert.deepEqual(branch.history, history.seg_cloud);
        const state = openTree(branch);
        return {
          output: state as O,
          state: state as S,
          reason: "failed" as const,
          turns: 0,
          capped: false,
          asked: null,
          turnTraces: [],
          spent: 0,
        };
      },
    }),
    /did not pass independent review/,
  );
});

test("approved business branches stay unchanged through publication without a second author or legacy judge", async () => {
  const { treePiLoader } = await import("./pi-pipeline.ts");
  const { readBusinessTree } = await import("../tree-runtime.ts");
  const { runBusinessTree } = await import("./agent.ts");
  const { treeFingerprint, BUSINESS_TREE_VERSION } = await import("./workflow.ts");
  const { createReviewAgent } = await import("../../../../ai/analysis/index.ts");
  const { sha256 } = await import("../../../../lib/sha256.ts");
  const spec = sampleTreeSpec();
  const businesses = [spec.business];
  const normal = await treeFingerprint(spec.ticker, businesses);
  const original = await sha256(
    JSON.stringify({
      version: BUSINESS_TREE_VERSION,
      ticker: spec.ticker,
      businesses: businesses.map((b) => [b.flowNodeId, b.name, b.children.map((c) => [c.flowNodeId, c.name])]).sort(),
    }),
  );
  assert.equal(normal, original);
  assert.notEqual(
    await treeFingerprint(spec.ticker, businesses, spec.periodEnd),
    await treeFingerprint(spec.ticker, businesses, "2026-06-30"),
  );
  const off = await treePiLoader(spec, {} as Parameters<typeof treePiLoader>[1], () =>
    assert.fail("review must be off"),
  );
  assert.equal(off.hostState?.review, undefined);
  const tree = await runBusinessTree({
    ...spec,
    analysis: { history: {} },
    businesses,
    search: { fetchContent: async () => assert.fail("no fetch") },
    model: { judge: async () => assert.fail("legacy judge must not change approved content") },
    filingLibrary: {
      documents: async () => spec.filings,
      businessSection: async () => spec.section,
      read: async () => null,
    },
    run: async <O, S>(_: string, raw: unknown) => {
      const ws = createInMemoryWorkspace();
      const env = { ANALYSIS_REVIEW_ENABLED: "true" } as Parameters<typeof treePiLoader>[1];
      const agent = await treePiLoader(raw as TreeSpec, env, (env, opts) =>
        createReviewAgent(env, opts, async (input) => ({
          result: input.stage.startsWith("analysis-search")
            ? { queries: ["cloud pricing", "Compute Infrastructure"] }
            : {
                verdict: "approve",
                issues: [],
                tested: [{ claim: "Anchored in own filing", refs: ["own-section"] }],
                resolutions: [],
              },
          usage: { input: 100, output: 50, cached: 0 },
        })),
      );
      const workspace = ws as unknown as Parameters<NonNullable<typeof agent.validateBeforeFinish>>[0];
      await ws.fs.writeFile(
        "/workspace/out/tree.json",
        JSON.stringify({
          nodes: [
            {
              id: "line",
              flowNodeId: "seg_compute",
              parentId: null,
              name: "Compute Infrastructure",
              kind: "line",
              anchor: null,
            },
            {
              id: "product",
              parentId: "line",
              name: "Acme Compute Engine",
              kind: "product",
              anchor: { text: spec.section!.text, sourceIds: ["own-section"] },
              summary: { text: "Virtual machines for enterprise workloads.", sourceIds: ["own-section"] },
            },
          ],
        }),
      );
      assert.equal((await agent.validateBeforeFinish!(workspace)).ok, true);
      const result = await agent.finalize({ workspace, status: "done", capped: false } as Parameters<
        typeof agent.finalize
      >[0]);
      assert.equal(result.ok, true);
      return {
        output: result.output as O,
        state: result.state as S,
        reason: "finished" as const,
        turns: 0,
        capped: false,
        asked: null,
        turnTraces: [],
        spent: 0,
      };
    },
  });
  const published = readBusinessTree(tree, spec.ticker);
  assert.ok(published);
  assert.equal(JSON.stringify(published.branches), JSON.stringify(tree.branches));
  assert.equal(published.research, undefined);
  assert.equal(
    published.branches[0]?.children[0]?.children[0]?.summary?.text,
    "Virtual machines for enterprise workloads.",
  );
  assert.match(tree.research![0]!.steps.at(-1)!.observation, /independent-review/);
  assert.doesNotMatch(JSON.stringify(tree), /Anchored in own filing/);
});
