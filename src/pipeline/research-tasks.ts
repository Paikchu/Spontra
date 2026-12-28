import { companyPolicyEnvironment, featureEnabled, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import {
  BUSINESS_VERSION,
  businessInputs,
  earningsTarget,
  findActiveRunBySubject,
  hasCompletedRunForFingerprint,
  launchResearchRun,
} from "../agents/research/index.ts";
import { valuationTask } from "./valuation.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";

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
      const inputs = await businessInputs(db, ticker);
      if (!inputs) return { status: "done", detail: { skipped: "waiting for financials publication" } };
      const { latestPeriod, fingerprint } = inputs;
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
