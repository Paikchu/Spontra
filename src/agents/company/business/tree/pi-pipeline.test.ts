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
