import assert from "node:assert/strict";
import test from "node:test";
import type { SandboxExecutor } from "../../../../ai/sandbox/contract.ts";
import { SEC_DOMAIN } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { TreeSpec } from "./agent.ts";
import { buildTreeWorkspaceSpec, runTreeBashSubmitGate, type TreeBashState } from "./bash-recipe.ts";

class MemoryExec implements SandboxExecutor {
  readonly files = new Map<string, string | Uint8Array>();
  async exec() {
    return { exitCode: 0, stdout: "", stderr: "", durationMs: 1 };
  }
  async writeFile(p: string, c: string | Uint8Array) {
    this.files.set(p, c);
  }
  async readFile(p: string) {
    const v = this.files.get(p);
    if (v === undefined) throw new Error(`ENOENT: ${p}`);
    return typeof v === "string" ? v : new TextDecoder().decode(v);
  }
  async mkdir() {}
  async destroy() {}
}

function sampleTreeSpec(): TreeSpec {
  const secUrl = `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`;
  return {
    ticker: "TEST",
    companyName: "Test Corp",
    periodEnd: "2026-03-31",
    modelVersion: "deepseek-flash",
    fingerprint: "f".repeat(64),
    now: "2026-05-01T00:00:00.000Z",
    business: {
      flowNodeId: "seg-cloud",
      name: "Test Cloud",
      children: [{ flowNodeId: "line-compute", name: "Test Compute" }],
    },
    index: 0,
    others: [],
    single: true,
    filings: [{ url: secUrl, title: "Test Corp 10-K", publishedAt: "2026-03-01" }],
    hits: [],
    section: {
      url: secUrl,
      title: "Test Corp 10-K Item 1",
      text: "Our Test Cloud segment includes Test Compute, which offers the Test Compute Engine workload platform on a usage-based billing basis.",
    },
  };
}

function openState(): TreeBashState {
  return {
    operationId: "tree-op-1",
    sandboxId: "tree:tree-op-1",
    drafts: [],
    rootSummary: null,
    counter: 0,
    used: { searches: 0, reads: 0 },
    refused: new Map(),
    refusedFinish: false,
    askedDepth: false,
    turn: 0,
    finished: false,
    list: [],
  };
}

test("business tree bash submit gate enforces disclosed child preservation and verbatim anchor verification", async () => {
  const exec = new MemoryExec();
  const spec = sampleTreeSpec();
  const ws = buildTreeWorkspaceSpec(spec, "tree-op-1");
  assert.ok(ws.files.some((f) => f.path === "/workspace/in/annual-report-section.md"));

  // 1. Non-verbatim fabricated anchor must be rejected
  await exec.writeFile(
    "/workspace/out/tree.json",
    JSON.stringify({
      rootSummary: { text: "Cloud infrastructure segment.", sourceIds: ["own-section"] },
      nodes: [
        {
          id: "b1-n1",
          parentId: null,
          flowNodeId: "line-compute",
          name: "Test Compute",
          gloss: "Cloud compute services",
          kind: "line",
          anchor: null,
          summary: null,
          revenue: [{ type: "consumption", label: "Usage-based", text: "Charged per compute hour consumed.", sourceIds: ["own-section"] }],
        },
        {
          id: "b1-n2",
          parentId: "b1-n1",
          flowNodeId: null,
          name: "Test Compute Engine",
          gloss: "Managed VM workloads",
          kind: "product",
          anchor: { text: "Completely fabricated sentence not found anywhere.", sourceIds: ["own-section"] },
          summary: null,
          revenue: [],
        },
      ],
    }),
  );

  const rejected = await runTreeBashSubmitGate(openState(), exec, spec);
  assert.equal(rejected.ok, false);
  const issues = JSON.parse(await exec.readFile("/workspace/review/issues.json")) as { errors: string[] };
  assert.match(issues.errors[0] ?? "", /anchor rejected/i);

  // 2. Verbatim quote passes validation and populates TreeState
  await exec.writeFile(
    "/workspace/out/tree.json",
    JSON.stringify({
      rootSummary: { text: "Cloud infrastructure segment.", sourceIds: ["own-section"] },
      nodes: [
        {
          id: "b1-n1",
          parentId: null,
          flowNodeId: "line-compute",
          name: "Test Compute",
          gloss: "Cloud compute services",
          kind: "line",
          anchor: null,
          summary: null,
          revenue: [{ type: "consumption", label: "Usage-based", text: "Charged per usage billing.", sourceIds: ["own-section"] }],
        },
        {
          id: "b1-n2",
          parentId: "b1-n1",
          flowNodeId: null,
          name: "Test Compute Engine",
          gloss: "Workload platform",
          kind: "product",
          anchor: {
            text: "Test Compute, which offers the Test Compute Engine workload platform on a usage-based billing basis.",
            sourceIds: ["own-section"],
          },
          summary: null,
          revenue: [],
        },
      ],
    }),
  );

  const state = openState();
  const accepted = await runTreeBashSubmitGate(state, exec, spec);
  assert.equal(accepted.ok, true);
  assert.equal(state.finished, true);
  assert.equal(state.drafts.length, 2);
  assert.equal(state.drafts[1]?.name, "Test Compute Engine");
});
