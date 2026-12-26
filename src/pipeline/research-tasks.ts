import { readCompletePublicationForTicker } from "../foundation/financials/data/publication.ts";
import { readFilingMaterialState } from "../foundation/filing-material/store.ts";
import { D1SecRepository } from "../foundation/sec-filings/index.ts";
import { companyPolicyEnvironment, featureEnabled, featureTickersFor } from "../foundation/financials/data/company-policy.ts";
import { sha256 } from "../lib/sha256.ts";
import {
  findActiveRunBySubject,
  hasCompletedRunForFingerprint,
  launchResearchRun,
} from "../agents/research/index.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";

const EARNINGS_FORMS = /^(?:10-[QK]|20-F|40-F|8-K|6-K)(?:\/A)?$/;

export const RESEARCH_TASKS = {
  /**
   * Auto-runs Company Business Skill whenever a company's `tree` switch is enabled
   * (or when its first financials publish or a new annual 10-K/20-F/40-F arrives).
   * Uses the Skill's preset `default_objective`; no manual admin input required.
   */
  "research-business": {
    version: "research-business.v1",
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
      const latestAnnual = filings.filings.find((f) => /^(?:10-K|20-F|40-F)(?:\/A)?$/.test(f.form));
      const latestPeriod = pub.flow.quarters[0]?.periodEnd ?? "";
      const fingerprint = await sha256(JSON.stringify({
        skill: "business",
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

  /**
   * Auto-runs Earnings Skill for the company's latest ready periodic/earnings filing
   * (or newly arrived transcript), strictly keyed by `earnings:<TICKER>:<ACCESSION>`.
   */
  "research-earnings": {
    version: "research-earnings.v1",
    async run(env, ticker): Promise<TaskOutcome> {
      const db = env.DB!;
      const policy = await companyPolicyEnvironment(env);
      if (!featureEnabled(policy, "filings") || !featureTickersFor(policy, "filings").includes(ticker)) {
        return { status: "done", detail: { skipped: "filings feature disabled" } };
      }
      const repo = new D1SecRepository(db);
      const recent = await repo.listPublicFilings(ticker, null, 15).catch(() => ({ filings: [], nextCursor: null }));
      const target = recent.filings.find((f) => EARNINGS_FORMS.test(f.form));
      if (!target) {
        return { status: "done", detail: { skipped: "no earnings filing indexed" } };
      }
      const subjectKey = `earnings:${ticker}:${target.accessionNumber}`;
      if (await findActiveRunBySubject(db, subjectKey)) {
        return { status: "done", detail: { skipped: "already running", accession: target.accessionNumber } };
      }
      const matState = await readFilingMaterialState(env, ticker, target.accessionNumber).catch(() => null);
      if (matState?.status !== "ready") {
        return { status: "later", afterMs: 60_000, detail: { waiting: "material pending", accession: target.accessionNumber } };
      }
      const transcriptRow = await db
        .prepare(
          `SELECT id, updated_at FROM company_transcripts
           WHERE ticker = ? AND status = 'ready'
             AND (accession = ? OR (? IS NOT NULL AND period_end = ?))
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .bind(ticker, target.accessionNumber, target.reportDate || null, target.reportDate || null)
        .first<{ id: string; updated_at: string }>()
        .catch(() => null);

      const fingerprint = await sha256(JSON.stringify({
        skill: "earnings",
        ticker,
        accession: target.accessionNumber,
        materialVersion: matState.ref.version,
        transcriptId: transcriptRow?.id ?? null,
      }));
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
