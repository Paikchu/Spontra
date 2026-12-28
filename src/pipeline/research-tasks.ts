import { readCompletePublicationForTicker } from "../foundation/financials/data/publication.ts";
import { D1SecRepository } from "../foundation/sec-filings/index.ts";
import { companyPolicyEnvironment, featureEnabled, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import { sha256 } from "../lib/sha256.ts";
import {
  earningsTarget,
  findActiveRunBySubject,
  hasCompletedRunForFingerprint,
  launchResearchRun,
} from "../agents/research/index.ts";
import { valuationTask } from "./valuation.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";

const BUSINESS_VERSION = "research-business.v4";

export const RESEARCH_TASKS = {
  "research-valuation": valuationTask,
  "research-business": {
    version: BUSINESS_VERSION,
    async run(env, ticker): Promise<TaskOutcome> {
      const db = env.DB!;
      const policy = await companyPolicyEnvironment(env);
      if (!featureEnabled(policy, "tree") || !featureTickersFor(policy, "tree").includes(ticker)) {
        return { status: "done", detail: { skipped: "business feature disabled" } };
      }
      const subjectKey = `business:${ticker}`;
      if (await findActiveRunBySubject(db, subjectKey)) {
        return { status: "done", detail: { skipped: "already running" } };
      }
      const pub = await readCompletePublicationForTicker(db, ticker).catch(() => null);
      if (pub?.status !== "ready" || !pub.flow?.quarters?.length) {
        return { status: "done", detail: { skipped: "waiting for financials publication" } };
      }
      const repo = new D1SecRepository(db);
      const filings = await repo.listPublicFilings(ticker, null, 20).catch(() => ({ filings: [], nextCursor: null }));
      const latestAnnual = filings.filings.find((f) => /^(?:10-K|20-F|40-F)(?:\/A)?$/.test(f.form))
        ?? await repo.latestAnnualReport(ticker).catch(() => null);
      const latestPeriod = pub.flow.quarters[0]?.periodEnd ?? "";
      const fingerprint = await sha256(JSON.stringify({
        skill: BUSINESS_VERSION,
        ticker,
        latestPeriod,
        annualAccession: latestAnnual?.accessionNumber ?? null,
      }));
      if (await hasCompletedRunForFingerprint(db, subjectKey, fingerprint)) {
        return { status: "done", detail: { skipped: "up to date", latestPeriod } };
      }
      const launched = await launchResearchRun(env, {
        skillId: "business",
        ticker,
        triggerMode: "auto",
        sourceFingerprint: fingerprint,
      });
      return { status: "done", detail: { runId: launched.run.runId, reused: Boolean(launched.reused) } };
    },
  },

  "research-earnings": {
    version: "research-earnings.v1",
    async run(env, ticker): Promise<TaskOutcome> {
      const db = env.DB!;
      const policy = await companyPolicyEnvironment(env);
      if (!featureEnabled(policy, "filings") || !featureTickersFor(policy, "filings").includes(ticker)) {
        return { status: "done", detail: { skipped: "filings feature disabled" } };
      }
      const resolved = await earningsTarget(db, ticker);
      const target = resolved?.filing;
      if (!target) {
        return { status: "done", detail: { skipped: "no earnings filing indexed" } };
      }
      const subjectKey = `earnings:${ticker}:${target.accessionNumber}`;
      if (await findActiveRunBySubject(db, subjectKey)) {
        return { status: "done", detail: { skipped: "already running", accession: target.accessionNumber } };
      }
      const fingerprint = resolved.fingerprint;
      if (!fingerprint) {
        return { status: "later", afterMs: resolved.status === "blocked" ? 900_000 : 60_000,
          detail: { waiting: "material " + resolved.status, accession: target.accessionNumber } };
      }
      if (await hasCompletedRunForFingerprint(db, subjectKey, fingerprint)) {
        return { status: "done", detail: { skipped: "up to date", accession: target.accessionNumber } };
      }

      const launched = await launchResearchRun(env, {
        skillId: "earnings",
        ticker,
        accessionNumber: target.accessionNumber,
        form: target.form,
        periodEnd: target.reportDate,
        triggerMode: "auto",
        sourceFingerprint: fingerprint,
      });
      return { status: "done", detail: { runId: launched.run.runId, reused: Boolean(launched.reused) } };
    },
  },
} satisfies Record<string, TaskImplementation>;
