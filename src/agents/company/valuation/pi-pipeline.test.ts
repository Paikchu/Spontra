import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../ai/computer/index.ts";
import type { PiRuns } from "../../../ai/pi/runs.ts";
import type { PiRuntimeOutcome } from "../../../ai/pi/runtime.ts";
import { packState, unpackState } from "../../../ai/pi/state.ts";
import type { WorkflowStepLike } from "../../../lib/workflow-core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { VALUATION_DIMENSIONS } from "./contract.ts";
import { verifyValuationDeliverables } from "./pi-pipeline.ts";
import type { ValuationState } from "./state.ts";
import { researchValuation } from "./workflow.ts";

function sampleValuationState(): ValuationState {
  const secId = "e1111111111";
  const evMap = new Map([
    [
      secId,
      {
        evidenceId: secId,
        kind: "sec" as const,
        title: "Acme Corp Form 10-Q Q3",
        url: "https://archive.example.test/acme-10q.htm",
        documentId: "0000001-26-000001",
        passageId: "b_mdna",
        form: "10-Q",
        publishedAt: "2026-10-30",
        fetchedAt: "2026-11-01T00:00:00Z",
        excerpt: "Acme Corp Q3 operating cash flow remained solid with zero going-concern doubt and $200M net cash.",
        contentSha256: "abc123",
        path: "Item 2 > Liquidity",
      },
    ],
  ]);

  return {
    input: {
      ticker: "ACME",
      cik: "0000000001",
      companyName: "Acme Corp",
      currency: "USD",
      financialPeriodEnd: "2026-09-30",
      incomeModel: "operating",
      facts: [
        {
          id: "revenue_ttm",
          label: "Revenue TTM",
          value: 4_800_000_000,
          unit: "USD",
          currency: "USD",
          periodType: "ttm",
          periodStart: "2025-10-01",
          periodEnd: "2026-09-30",
          basis: "reported",
          formula: null,
          sourceRefs: ["e1111111111"],
          rationale: null,
        },
        {
          id: "shares_diluted_weighted",
          label: "Diluted Shares",
          value: 100_000_000,
          unit: "shares",
          currency: null,
          periodType: "instant",
          periodStart: null,
          periodEnd: "2026-09-30",
          basis: "reported",
          formula: null,
          sourceRefs: ["e1111111111"],
          rationale: null,
        },
      ],
      distributions: [],
      diagnostics: [],
      documents: [],
      transcripts: [],
      missing: ["historical_capex_plan"],
      fingerprint: "fp-acme-1",
      rpo: null,
      lifecycle: "mature",
      peers: [],
      peerBasis: "curated",
      peerNotes: [],
      management: null,
      managementNotes: [],
      trailingQuarters: [],
    },
    researchAsOf: "2026-11-01T00:00:00Z",
    now: "2026-11-01T00:00:00Z",
    quote: null,
    riskFree: { value: 0.04, date: "2026-10-31", label: "10Y UST", sourceUrl: "https://archive.example.test/ust" },
    beta: null,
    macroPack: null,
    equityRiskPremium: null,
    peerMultiples: null,
    multipleHistory: null,
    evidence: evMap,
    hits: [],
    used: { finds: 0, reads: 0, searches: 0, webReads: 0, transcripts: 0 },
    dimensions: new Map(),
    researchDone: false,
    calc: null,
    modelGaps: [],
    insufficient: null,
    assumptionsDone: false,
    redTeam: null,
    redTeamResolution: null,
    revisedAfterReview: false,
    composed: null,
    cancelled: false,
  };
}

async function seedValidValuationOut(ws: ReturnType<typeof createInMemoryWorkspace>, evId: string) {
  const dims = VALUATION_DIMENSIONS.map((key) => ({
    key,
    score: key === "valuationSafety" ? null : 7.5,
    confidence: "medium",
    rationale: `Grounded assessment of ${key} using primary Q3 filing disclosures [${evId}] and cash conversion metrics.`,
    supportingEvidenceIds: [evId],
    counterEvidenceIds: [],
    gaps: key === "valuationSafety" ? ["Historical capex detail incomplete"] : [],
    nextCheck: "Verify FY2027 capex guidance in upcoming annual report.",
    ...(key === "financialResilience"
      ? {
          goingConcern: {
            status: "resolved",
            rationale: "Cash liquidity comfortably covers short-term maturities with zero going-concern notice.",
            evidence: [{ evidenceId: evId, quote: "zero going-concern doubt and $200M net cash." }],
          },
        }
      : {}),
  }));

  await mountWorkspaceFiles(ws.fs, [
    { path: "/workspace/out/dimensions.json", content: JSON.stringify(dims) },
    {
      path: "/workspace/out/insufficient.json",
      content: JSON.stringify({
        reason: "Missing historical multi-year capital plan prevents full FCFF projection.",
        missingFactIds: ["historical_capex_plan"],
      }),
    },
    {
      path: "/workspace/out/redteam.json",
      content: JSON.stringify({
        weakestAssumptions: [
          { factor: "Working capital normalization", why: "Customer concentration could lengthen DSO.", evidenceIds: [evId] },
        ],
        decisiveCounterEvidence: false,
        counterEvidenceIds: [evId],
      }),
    },
    {
      path: "/workspace/out/redteam-resolution.json",
      content: JSON.stringify({
        revised: true,
        resolutionSummary: `Verified liquidity cushion and customer mix in Q3 report [${evId}].`,
      }),
    },
    {
      path: "/workspace/out/composed.json",
      content: JSON.stringify({
        sections: {
          summary: `Valuation stays incomplete while balance-sheet resilience remains solid per [${evId}].`,
          thesis: `PUBLIC FACTS: Liquidity stands at $200M net cash per [${evId}]. WHERE THE VALUE COMES FROM: Pending capital plan disclosure.`,
          expectationsGap: `Market pricing cannot be benchmarked without capital schedule [${evId}].`,
          catalysts: ["Q4 annual filing release with full capital schedule."],
          counterEvidence: [`Working capital swing risk noted in [${evId}].`],
          nextChecks: ["Inspect full annual cash flow table."],
          modelNotes: `Red-team audit reviewed working capital exposure per [${evId}].`,
        },
        coreLogicFailed: false,
        decisiveCounterEvidence: false,
      }),
    },
    {
      path: "/workspace/out/calc.mjs",
      content: `export default async function () {
        return {
          computations: [
            {
              id: "calc_rev_per_share",
              label: "Revenue per diluted share",
              codeSnippet: "round(revenue_ttm / shares_diluted_weighted, 2)",
              value: 48,
              unit: "USD_per_share",
              inputs: [{ ref: "revenue_ttm" }, { ref: "shares_diluted_weighted" }],
            },
          ],
        };
      }`,
    },
  ]);
}

test("verifyValuationDeliverables validates single-agent dimensions, redteam, memo, and calc.mjs", async () => {
  const ws = createInMemoryWorkspace();
  const base = sampleValuationState();
  await seedValidValuationOut(ws, "e1111111111");

  const res = await verifyValuationDeliverables(ws, base);
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.equal(res.state?.researchDone, true);
  assert.equal(res.state?.assumptionsDone, true);
  assert.equal(res.state?.redTeamResolution?.revised, true);
  assert.ok(res.state?.composed?.sections.summary.includes("[e1111111111]"));
});

test("verifyValuationDeliverables rejects unknown evidence citations", async () => {
  const ws = createInMemoryWorkspace();
  const base = sampleValuationState();
  await seedValidValuationOut(ws, "e1111111111");

  await ws.fs.writeFile(
    "/workspace/out/redteam-resolution.json",
    JSON.stringify({
      revised: false,
      resolutionSummary: "Maintained thesis citing non-existent passage [e9999999999].",
    }),
  );

  const bad = await verifyValuationDeliverables(ws, base);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("e9999999999")));
});

test("verifyValuationDeliverables ignores untrusted model workspace evidence on cold start", async () => {
  const ws = createInMemoryWorkspace();
  const full = sampleValuationState();
  const persistedEvidence = [...full.evidence.values()];
  await seedValidValuationOut(ws, "e1111111111");
  await mountWorkspaceFiles(ws.fs, [
    { path: "/workspace/review/registered-evidence.json", content: JSON.stringify(persistedEvidence) },
  ]);

  // Simulate cold DO reload where baseState.evidence only has pre-registered non-SEC items.
  const coldBase: ValuationState = { ...full, evidence: new Map() };
  const res = await verifyValuationDeliverables(ws, coldBase);
  assert.equal(res.ok, false);
  await ws.fs.writeFile("/workspace/out/new-evidence.json", JSON.stringify([{...persistedEvidence[0],publishedAt:"2030-10-30"}]));
  assert.equal((await verifyValuationDeliverables(ws,full)).ok,false);
});

test("researchValuation preserves Map fields (evidence, dimensions) across PiRuntime outcome persistence", async () => {
  const ws = createInMemoryWorkspace();
  const base = sampleValuationState();
  await seedValidValuationOut(ws, "e1111111111");
  const verified = await verifyValuationDeliverables(ws, base);
  assert.equal(verified.ok, true, verified.errors.join("; "));
  assert.ok(verified.state);

  // Mirror PiRuntime SQLite persistence (packState on write, unpackState on poll).
  const storedOutcome = packState({
    output: verified.state,
    reason: "finished" as const,
    turns: 4,
    asked: null,
    capped: false,
    turnTraces: [],
    spent: 10_000,
    state: verified.state,
  });

  const pi: PiRuns = {
    start: async (_kind, _spec, _opening, options) => ({ operationId: options.operationId, session: "sess-1" }),
    poll: async <O>() => unpackState<PiRuntimeOutcome<O>>(storedOutcome),
  };

  // Mirror durable-runs engine JSON journaling on step.do / step.waitFor.
  const step: WorkflowStepLike = {
    do: async (_name, callback) => JSON.parse(JSON.stringify(await callback())),
    waitFor: async (_name, check) => {
      const value = await check();
      assert.notEqual(value, null);
      return JSON.parse(JSON.stringify(value));
    },
  };

  const env = { PI: pi } as unknown as AnalysisEnv;
  const researched = await researchValuation({
    input: base.input,
    market: {
      quote: base.quote,
      riskFree: base.riskFree,
      beta: base.beta,
      macroPack: base.macroPack,
      equityRiskPremium: base.equityRiskPremium,
      peerMultiples: base.peerMultiples,
      multipleHistory: base.multipleHistory,
    },
    now: base.now,
    step,
    env,
    mode: { kind: "live", generation: 1 },
    runId: "valuation-ACME-test",
  });

  assert.ok(researched);
  assert.equal(researched.publication.dimensions.length, VALUATION_DIMENSIONS.length);
  assert.equal(researched.publication.dimensions.find((d) => d.key === "businessQuality")?.score, 7.5);
  assert.ok(researched.evidence.some((e) => e.evidenceId === "e1111111111"));
  assert.ok(researched.registeredEvidence.some((e) => e.evidenceId === "e1111111111"));
});

test("model receives the actual calculation schema and can fix independent review files in one pass", async () => {
  const { buildValuationWorkspaceFiles } = await import("./pi-pipeline.ts");
  const base = sampleValuationState();
  const mounted = buildValuationWorkspaceFiles({state: base});
  const schema = mounted.find(f => f.path.endsWith("/schemas/model-request.json"));
  assert.equal(schema?.readOnly, true);
  assert.ok(JSON.parse(String(schema?.content)).required.includes("scenarioProbabilities"));
  const ws = createInMemoryWorkspace();
  await seedValidValuationOut(ws, "e1111111111");
  await ws.fs.writeFile("/workspace/out/redteam.json", JSON.stringify({ weakestAssumptions: Array(4).fill({factor: "pricing", why: "Pricing could be too optimistic.", evidenceIds: ["e1111111111"]}), counterEvidenceIds: [] }));
  await ws.fs.writeFile("/workspace/out/going-concern.json", JSON.stringify({ status: "unknown", rationale: "Pending additional evidence", evidence: ["e1111111111"] }));
  const result = await verifyValuationDeliverables(ws, base);
  assert.equal(result.ok, false);
  for (const field of ["redteam.json.weakestAssumptions", "redteam.json.decisiveCounterEvidence", "going-concern.json.evidence.0"]) {
    assert.ok(result.errors.some(e => e.includes(field)), result.errors.join(" | "));
  }
});
