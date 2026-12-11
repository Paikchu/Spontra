import assert from "node:assert/strict";
import test from "node:test";
import type { SandboxExecutor } from "../../../ai/sandbox/contract.ts";
import { SEC_DOMAIN } from "../../../foundation/sec-archive/sec-sources.ts";
import { buildValuationWorkspaceSpec, runValuationBashSubmitGate, type ValuationBashState } from "./bash-recipe.ts";
import { VALUATION_DIMENSIONS, type ValuationModelResult } from "./contract.ts";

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

function sampleState(): ValuationBashState {
  return {
    operationId: "val-op-1",
    sandboxId: "valuation:val-op-1",
    input: {
      ticker: "TEST",
      cik: "0009999999",
      companyName: "Test Corp",
      currency: "USD",
      financialPeriodEnd: "2026-03-31",
      incomeModel: "subscription",
      facts: [
        {
          id: "revenue_ttm",
          label: "Revenue TTM",
          value: 1_200_000_000,
          unit: "USD",
          periodType: "ttm",
          periodEnd: "2026-03-31",
          basis: "reported",
          source: "10-Q",
          evidenceIds: ["e1"],
        },
      ],
      distributions: [],
      diagnostics: [],
      documents: [],
      filings: [],
      transcripts: [],
      reports: [],
      lifecycle: "mature",
      fiscalFocus: { fiscalYear: 2026, fiscalPeriod: "Q1", periodEnd: "2026-03-31" } as never,
      rpo: null,
      management: null,
      leaseFinancing: null,
      peers: [],
      peerWeights: null,
      fingerprint: "a".repeat(64),
    } as never,
    researchAsOf: "2026-05-01T00:00:00.000Z",
    now: "2026-05-01T00:00:00.000Z",
    quote: {
      price: 100,
      currency: "USD",
      priceDate: "2026-05-01",
      source: "quote",
      sourceUrl: "https://market.example.com/TEST",
      fetchedAt: "2026-05-01T00:00:00.000Z",
      usable: true,
      limitations: [],
    },
    riskFree: null,
    beta: null,
    peerMultiples: null,
    multipleHistory: null,
    evidence: new Map([
      [
        "e1",
        {
          evidenceId: "e1",
          kind: "sec",
          title: "10-Q Revenue",
          url: `https://www.${SEC_DOMAIN}/Archives/edgar/data/9999999/000999999926000001/filing.htm`,
          documentId: "d1",
          passageId: "b1",
          form: "10-Q",
          publishedAt: "2026-05-01",
          fetchedAt: "2026-05-01T00:00:00.000Z",
          excerpt: "Total revenue reached $1,200 million in the trailing period.",
          contentSha256: "b".repeat(64),
          path: "Income Statement",
        },
      ],
    ]),
    hits: [],
    used: { finds: 0, reads: 0, searches: 0, webReads: 0, transcripts: 0 },
    dimensions: new Map(),
    researchDone: false,
    calc: null,
    modelGaps: [],
    insufficient: null,
    assumptionsDone: false,
    redTeam: null,
    composed: null,
    cancelled: false,
  };
}

test("valuation bash submit gate validates dimensions, calculator invocation, revise redteam resolution, and compose caps", async () => {
  const exec = new MemoryExec();
  const state = sampleState();

  const spec = buildValuationWorkspaceSpec(state, "model", "val-op-1");
  assert.ok(spec.files.some((f) => f.path === "/workspace/in/valuation-input.json"));
  assert.match(spec.contractMarkdown, /Valuation Agent Deliverable Contract/);

  const dims = VALUATION_DIMENSIONS.map((key) => ({
    key,
    score: 7.5,
    confidence: "medium" as const,
    rationale: "Supported by primary revenue and balance sheet evidence.",
    supportingEvidenceIds: ["e1"],
    counterEvidenceIds: [],
    gaps: [],
    nextCheck: "Verify next quarter margins",
  }));

  await exec.writeFile("/workspace/out/dimensions.json", JSON.stringify(dims));
  await exec.writeFile("/workspace/out/model-request.json", JSON.stringify({ modelType: "fcff" }));

  // 1. Calculator error rejects model and writes /workspace/review/issues.json
  const calcFail = await runValuationBashSubmitGate(state, exec, "model", {
    calculate: () => {
      throw Object.assign(new Error("discountRate must exceed terminalGrowth"), {
        name: "ValuationCalcError",
        code: "rate_order",
      });
    },
  });
  assert.equal(calcFail.ok, false);
  const issueFile = JSON.parse(await exec.readFile("/workspace/review/issues.json")) as { stage: string };
  assert.equal(issueFile.stage, "calculator");

  // 2. Valid calculator result passes model stage
  const fakeResult = { range: { base: 112 } } as unknown as ValuationModelResult;
  const modelPass = await runValuationBashSubmitGate(state, exec, "model", {
    calculate: () => fakeResult,
  });
  assert.equal(modelPass.ok, true);
  assert.equal(state.researchDone, true);
  assert.equal(state.assumptionsDone, true);
  assert.equal(state.calc?.result, fakeResult);

  // 3. Revise stage requires redteam-resolution.json
  const reviseMissing = await runValuationBashSubmitGate(state, exec, "revise", {
    calculate: () => fakeResult,
  });
  assert.equal(reviseMissing.ok, false);

  await exec.writeFile(
    "/workspace/out/redteam-resolution.json",
    JSON.stringify({ revised: false, resolutionSummary: "Confirmed margin assumption holds under conservative sensitivity." }),
  );
  const reviseOk = await runValuationBashSubmitGate(state, exec, "revise", {
    calculate: () => fakeResult,
  });
  assert.equal(reviseOk.ok, true);

  // 4. Compose stage rejects oversized summary and accepts valid composed.json
  await exec.writeFile(
    "/workspace/out/composed.json",
    JSON.stringify({
      sections: {
        summary: "X".repeat(800),
        thesis: "A".repeat(40),
        expectationsGap: "B".repeat(40),
        catalysts: ["Product cycle launch"],
        counterEvidence: ["Input cost inflation"],
        nextChecks: ["Monitor Q2 backlog"],
        modelNotes: "Standard 10-year FCFF base path.",
      },
    }),
  );
  const composeTooLong = await runValuationBashSubmitGate(state, exec, "compose");
  assert.equal(composeTooLong.ok, false);

  await exec.writeFile(
    "/workspace/out/composed.json",
    JSON.stringify({
      sections: {
        summary: "Base value $112/sh supported by durable recurring cash generation [e1].",
        thesis: "Recurring cash flows support intrinsic valuation above current price [e1].",
        expectationsGap: "Market discounts margin expansion beyond near-term capex cycle [e1].",
        catalysts: ["Q2 operating leverage inflection [e1]"],
        counterEvidence: ["Slower enterprise seat additions [e1]"],
        nextChecks: ["Track Q2 net retention"],
        modelNotes: "Uses base FCFF model with peer multiple triangulation.",
      },
      coreLogicFailed: false,
      decisiveCounterEvidence: false,
    }),
  );
  const composeOk = await runValuationBashSubmitGate(state, exec, "compose");
  assert.equal(composeOk.ok, true);
  assert.ok(state.composed?.sections.summary.includes("$112/sh"));
});
