import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../ai/computer/index.ts";
import { verifyPublicResearchDeliverables } from "./pi-pipeline.ts";
import type { PublicResearchSessionSpec } from "./engine.ts";

function sampleSessionSpec(): PublicResearchSessionSpec {
  return {
    stage: "single",
    run: {
      reportId: "macro-us-rates",
      runId: "public-0000000000000000000000000000000000000001",
      inputFingerprint: "a".repeat(64),
      type: "macro",
      scope: { regions: ["US"], currency: "USD", industryId: null, description: "US Treasury curve & discount rate anchors" },
      asOf: "2026-11-01T00:00:00.000Z",
      language: "en",
      question: "Establish current risk-free and implied ERP discount anchors.",
      model: "deepseek-v4-pro",
      effort: "high",
      maxCalls: 48,
      maxTokens: 1_000_000,
      sourceUrls: [],
      allowedDomains: ["treasury.gov", "federalreserve.gov"],
      filings: [],
      dependencies: [],
      frozenFilings: [],
      frozenContext: [],
      startedAt: "2026-11-01T00:00:00.000Z",
    },
  };
}

async function seedValidMarketOut(ws: ReturnType<typeof createInMemoryWorkspace>) {
  await mountWorkspaceFiles(ws.fs, [
    {
      path: "/workspace/out/sources.json",
      content: JSON.stringify([
        {
          id: "src_ust",
          url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates",
          title: "Daily Treasury Par Yield Curve Rates",
          excerpt: "As of 2026-10-30, the 10-year US Treasury par yield stood at 4.10% and 2-year stood at 3.85%.",
          locator: "Par Yield Table 2026-10-30",
          publishedAt: "2026-10-30T20:00:00Z",
          periodStart: "2026-10-30",
          periodEnd: "2026-10-30",
        },
      ]),
    },
    {
      path: "/workspace/out/calc.mjs",
      content: `export default async function () {
        return {
          computations: [
            {
              id: "calc_spread_bps",
              label: "2s10s Yield Curve Spread",
              codeSnippet: "round((4.10 - 3.85) * 100, 0)",
              value: 25,
              unit: "bps",
              inputs: [{ ref: "src_ust" }],
            },
          ],
        };
      }`,
    },
    {
      path: "/workspace/out/draft.json",
      content: JSON.stringify({
        title: "Yield Curve Remains Positively Sloped at 25bps",
        validUntil: "2026-12-01T00:00:00.000Z",
        coverage: "limited",
        missingInputs: ["High-yield OAS live series not included in minimal fixture"],
        changes: ["10Y par yield 4.10%, +25bps 2s10s slope"],
        summary: "Treasury 2s10s curve slopes positively at +25bps with 10Y at 4.10%.",
        observations: [
          {
            id: "obs_ust_10y",
            sourceId: "src_ust",
            label: "10Y US Treasury yield",
            status: "observed",
            value: 4.1,
            unit: "percent",
            currency: "USD",
            period: { start: "2026-10-30", end: "2026-10-30" },
            definition: "Constant-maturity 10Y Treasury yield",
            basis: "actual",
            missingReason: null,
          },
        ],
        claims: [
          {
            id: "macro_rates_curve",
            kind: "fact",
            title: "2s10s steepened to +25bps with 10Y at 4.10%",
            statement: "Treasury curve stands positively sloped (+25bps) anchored by a 4.10% 10Y yield.",
            sourceIds: ["src_ust"],
            observationIds: ["obs_ust_10y"],
            premiseClaimIds: [],
            assumptions: [],
            impactChannels: ["Sets risk-free discount anchor in FCFF valuations."],
            counterEvidence: ["Re-inversion remains possible if inflation surprises lower."],
            verification: "Track 2s10s close over 30 days.",
            shockId: "shock_ust_10y",
            financialVariable: "riskFreeRate",
          },
        ],
        dependencies: [],
        scenarios: [
          {
            name: "base",
            assumptions: ["Yields remain range-bound near 4.10%"],
            claimIds: ["macro_rates_curve"],
          },
        ],
        sections: [
          {
            id: "rates",
            title: "Treasury Yield Curve",
            claimIds: ["macro_rates_curve"],
          },
        ],
      }),
    },
    {
      path: "/workspace/out/review.json",
      content: JSON.stringify({
        approved: true,
        claimChecks: [{ claimId: "macro_rates_curve", supported: true, notes: "Matches src_ust verbatim." }],
        issues: [],
      }),
    },
  ]);
}

test("verifyPublicResearchDeliverables validates sources, calc.mjs, draft, and review", async () => {
  const ws = createInMemoryWorkspace();
  const spec = sampleSessionSpec();
  await seedValidMarketOut(ws);

  const res = await verifyPublicResearchDeliverables(ws, {
    spec,
    strategy: {},
    initialSources: [],
    nowIso: "2026-11-01T00:00:00.000Z",
  });
  assert.equal(res.ok, true, res.errors.join("; "));
  assert.equal(res.state?.draft?.claims.length, 1);
  assert.equal(res.state?.review?.approved, true);
});

test("verifyPublicResearchDeliverables rejects disallowed domain and post-asOf timestamps", async () => {
  const ws = createInMemoryWorkspace();
  const spec = sampleSessionSpec();
  await seedValidMarketOut(ws);
  await ws.fs.writeFile(
    "/workspace/out/sources.json",
    JSON.stringify([
      {
        id: "src_bad",
        url: "https://unapproved.example.test/rates",
        title: "Unapproved Mirror",
        excerpt: "Treasury 10Y yield reported on third-party aggregator.",
        locator: "p.1",
        publishedAt: "2026-12-15T00:00:00Z",
        periodStart: "2026-12-15",
        periodEnd: "2026-12-15",
      },
    ]),
  );

  const bad = await verifyPublicResearchDeliverables(ws, {
    spec,
    strategy: {},
    initialSources: [],
    nowIso: "2026-11-01T00:00:00.000Z",
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("allowedDomains")));
});

test("reject conflicting observations, require archived excerpts and use the full page hash", async () => {
  const ws=createInMemoryWorkspace();
  const spec=sampleSessionSpec();
  await seedValidMarketOut(ws);
  const path="/workspace/out/draft.json";
  const draft=JSON.parse(await ws.fs.readFile(path, "utf8"));
  const [entry]=JSON.parse(await ws.fs.readFile("/workspace/out/sources.json","utf8"));
  const page={id:"w1",url:entry.url,sha256:"a".repeat(64),text:"start "+entry.excerpt+" end",publishedAt:null,title:"Document"};
  const opts={spec,strategy:{},initialSources:[],webState:{hits:[],used:{searches:0,webReads:1},fetched:{w1:page}}};
  const result=await verifyPublicResearchDeliverables(ws,opts);
  assert.equal(result.ok,true,result.errors.join("; "));
  assert.equal(result.state?.sources[0]?.revision,page.sha256);
  draft.observations[0].value=9.9;
  await ws.fs.writeFile(path,JSON.stringify(draft));
  const wrong=await verifyPublicResearchDeliverables(ws,opts);
  assert.ok(wrong.errors.some(s=>s.includes("Observed value")));
  page.text="Different document";
  assert.ok((await verifyPublicResearchDeliverables(ws,opts)).errors.some(s=>s.includes("archived text")));
});
