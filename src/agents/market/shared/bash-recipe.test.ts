import assert from "node:assert/strict";
import test from "node:test";
import type { SandboxExecutor } from "../../../ai/sandbox/contract.ts";
import { sha256 } from "../../../lib/sha256.ts";
import {
  buildPublicResearchWorkspaceSpec,
  runPublicResearchBashSubmitGate,
  type PublicResearchBashState,
} from "./bash-recipe.ts";
import type { MarketResearchStrategy, PublicResearchSessionSpec } from "./engine.ts";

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

function baseSpec(stage: PublicResearchSessionSpec["stage"]): PublicResearchSessionSpec {
  return {
    stage,
    run: {
      runId: "public-run-1",
      reportId: "macro-rates-2026",
      type: "macro",
      scope: { regions: ["US"], currency: "USD", industryId: null, description: "US rates outlook" },
      asOf: "2026-06-30T00:00:00.000Z",
      language: "en",
      question: "What is the policy rate and credit spread outlook?",
      model: "deepseek-flash",
      effort: "high",
      maxCalls: 48,
      maxTokens: 1_000_000,
      sourceUrls: [],
      allowedDomains: ["federalreserve.gov", "reuters.com"],
      filings: [],
      dependencies: [],
      inputFingerprint: "a".repeat(64),
      frozenFilings: [],
      frozenContext: [],
      startedAt: "2026-06-30T00:00:00.000Z",
    },
  };
}

function emptyState(): PublicResearchBashState {
  return {
    operationId: "public-run-1:research-demand",
    sandboxId: "public-research:public-run-1:research-demand",
    hits: [],
    used: { searches: 0, webReads: 0 },
    raw: {},
    sources: [],
    notes: null,
    draft: null,
    review: null,
    submitted: false,
  };
}

const strategy: Pick<MarketResearchStrategy, "domainDirective" | "reviewerNote" | "validateDraft"> = {
  domainDirective: "Analyze macro policy transmission.",
  reviewerNote: "Check every claim strictly.",
};

test("public research bash submit gate enforces domain/asOf policy, draft schema, and claim-by-claim review", async () => {
  const exec = new MemoryExec();
  const researchSpec = baseSpec("research-demand");
  const ws = buildPublicResearchWorkspaceSpec(researchSpec, strategy, []);
  assert.ok(ws.files.some((f) => f.path === "/workspace/in/run.json"));

  // 1. Out-of-scope or post-asOf sources are rejected
  await exec.writeFile(
    "/workspace/out/sources.json",
    JSON.stringify([
      {
        id: "s-bad",
        url: "https://example.org/blog",
        title: "Blog post",
        excerpt: "Disallowed domain excerpt text over twenty chars.",
        locator: "p.1",
        publishedAt: "2026-06-15T00:00:00.000Z",
        periodStart: "2026-06-01",
        periodEnd: "2026-06-15",
      },
    ]),
  );
  await exec.writeFile(
    "/workspace/out/notes.json",
    JSON.stringify({ conclusions: ["Growth decelerated modestly."], gaps: [] }),
  );
  const badDomain = await runPublicResearchBashSubmitGate(emptyState(), exec, {
    spec: researchSpec,
    strategy,
    nowIso: "2026-06-30T00:00:00.000Z",
  });
  assert.equal(badDomain.ok, false);

  // 2. Valid source within allowedDomains & asOf succeeds
  const validSourceId = "s-fed-1";
  const excerpt = "The committee maintained the target range for federal funds at 3.50 to 3.75 percent.";
  await exec.writeFile(
    "/workspace/out/sources.json",
    JSON.stringify([
      {
        id: validSourceId,
        url: "https://www.federalreserve.gov/newsevents/statement.htm",
        title: "FOMC Statement",
        excerpt,
        locator: "Paragraph 2",
        publishedAt: "2026-06-18T18:00:00.000Z",
        periodStart: "2026-06-01",
        periodEnd: "2026-06-18",
      },
    ]),
  );
  const researchState = emptyState();
  const researchOk = await runPublicResearchBashSubmitGate(researchState, exec, {
    spec: researchSpec,
    strategy,
    nowIso: "2026-06-30T00:00:00.000Z",
  });
  assert.equal(researchOk.ok, true);
  assert.equal(researchState.sources.length, 1);
  assert.equal(researchState.sources[0]?.contentHash, await sha256(excerpt));

  // 3. Synthesis validates full PublicResearchDraft
  const synthExec = new MemoryExec();
  const synthSpec = baseSpec("synthesis");
  const synthState: PublicResearchBashState = {
    ...emptyState(),
    sources: researchState.sources,
  };
  await synthExec.writeFile(
    "/workspace/out/draft.json",
    JSON.stringify({
      title: "US Rates & Credit Conditions Q2 2026",
      validUntil: "2026-09-30T00:00:00.000Z",
      coverage: "complete",
      missingInputs: [],
      changes: ["Policy rate held steady at 3.50-3.75%."],
      summary: "Rates held restrictive while inflation moderated gradually.",
      observations: [
        {
          id: "obs1",
          sourceId: validSourceId,
          label: "Policy Rate Upper Bound",
          status: "observed",
          value: 3.75,
          unit: "percent",
          currency: null,
          period: { start: "2026-06-01", end: "2026-06-18" },
          definition: "FOMC upper bound target rate",
          basis: "actual",
          missingReason: null,
        },
      ],
      claims: [
        {
          id: "c1",
          kind: "fact",
          title: "FOMC Held Target Range",
          statement: "FOMC kept the target range at 3.50-3.75%.",
          sourceIds: [validSourceId],
          observationIds: ["obs1"],
          premiseClaimIds: [],
          assumptions: [],
          impactChannels: ["discount_rate"],
          counterEvidence: ["Core services inflation persistence"],
          verification: "Check September SEP release",
          shockId: "shock-rates",
          financialVariable: "riskFree",
        },
      ],
      dependencies: [],
      scenarios: [
        { name: "downside", assumptions: ["Sticky inflation keeps cuts paused"], claimIds: ["c1"] },
        { name: "base", assumptions: ["Gradual disinflation resumes"], claimIds: ["c1"] },
      ],
      sections: [{ id: "sec1", title: "Monetary Policy", claimIds: ["c1"] }],
    }),
  );
  const synthOk = await runPublicResearchBashSubmitGate(synthState, synthExec, {
    spec: synthSpec,
    strategy,
    nowIso: "2026-06-30T00:00:00.000Z",
  });
  assert.equal(synthOk.ok, true);
  assert.equal(synthState.draft?.claims.length, 1);

  // 4. Review catches contradiction between approved=true and unsupported claim
  const revExec = new MemoryExec();
  const revSpec: PublicResearchSessionSpec = { ...baseSpec("review"), draft: synthState.draft! };
  const revState = { ...emptyState(), sources: researchState.sources };
  await revExec.writeFile(
    "/workspace/out/review.json",
    JSON.stringify({
      approved: true,
      claimChecks: [{ claimId: "c1", supported: false, notes: "Needs check" }],
      issues: [],
    }),
  );
  const badRev = await runPublicResearchBashSubmitGate(revState, revExec, { spec: revSpec, strategy });
  assert.equal(badRev.ok, false);

  await revExec.writeFile(
    "/workspace/out/review.json",
    JSON.stringify({
      approved: true,
      claimChecks: [{ claimId: "c1", supported: true, notes: "Directly supported by FOMC statement." }],
      issues: [],
    }),
  );
  const okRev = await runPublicResearchBashSubmitGate(revState, revExec, { spec: revSpec, strategy });
  assert.equal(okRev.ok, true);
  assert.equal(revState.review?.approved, true);
});
