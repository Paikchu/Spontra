import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../ai/computer/index.ts";
import { VALUATION_DIMENSIONS } from "./contract.ts";
import { verifyValuationDeliverables } from "./pi-pipeline.ts";
import type { ValuationState } from "./state.ts";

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
