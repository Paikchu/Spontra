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
