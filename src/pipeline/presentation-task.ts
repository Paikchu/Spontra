import { aiIsEnabled } from "../foundation/financials/runtime/policy.ts";
import { effectiveProviderFor, modelFor, reasoningFor } from "../ai/config.ts";
import { readReportedFacts } from "../foundation/financials/data/parser.ts";
import { degraded, judgementStatement, judgeStructure, presentationProfile, type JudgeModel } from "../foundation/financials/data/presentation.ts";
import { readFilingDocuments } from "../foundation/financials/data/provider.ts";
import { archivingReader } from "../foundation/sec-archive/index.ts";
import { readCompletePublicationForTicker } from "../foundation/financials/data/publication.ts";
import { SecModelOutputError } from "../ai/model-stream.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../operations.ts";
import { knownCik } from "./identity.ts";
import { flushOutbox, outboxStatement } from "./outbox.ts";
import { reserveDailyBudget, type TaskImplementation, type TaskOutcome } from "./tasks.ts";

export const PRESENTATION_VERSION = "presentation.v1";
const DEFAULT_DAILY_CALLS = 60;
const MODEL_BUDGET_MS = 3 * 60_000;

const reserveCall = (env: AnalysisEnv, now: Date) =>
  reserveDailyBudget(env.DB!, "presentation-calls", Number(env.PRESENTATION_DAILY_CALLS) || DEFAULT_DAILY_CALLS, now);

export const PRESENTATION_TASKS = {
  presentation: {
    version: PRESENTATION_VERSION,
    async run(env, ticker, { now }): Promise<TaskOutcome> {
      const db = env.DB!;
      if (!aiIsEnabled(env)) return { status: "done", detail: { skipped: "AI disabled" } };
      const publication = await readCompletePublicationForTicker(db, ticker).catch(() => null);
      if (!publication?.flow) {
        const preparing = await db.prepare(`SELECT 1 FROM financial_collection_jobs WHERE ticker = ? AND status IN ('queued','retry','running')
          UNION ALL SELECT 1 FROM financial_maintenance_tasks WHERE ticker = ? AND status IN ('queued','running') LIMIT 1`).bind(ticker, ticker).first();
        return preparing ? { status: "later", afterMs: 30 * 60_000, detail: { waiting: "first publication" } } : { status: "done", detail: { skipped: "nothing published" } };
      }
      const newest = [...publication.flow.quarters].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
      if (!degraded(newest)) return { status: "done", detail: { skipped: "the newest quarter balances" } };
      const line = newest!.figures.net?.lineage?.[0];
      const cik = await knownCik(db, ticker);
      if (!line || !cik) return { status: "done", detail: { skipped: "no source filing" } };
      const profile = await presentationProfile(db, cik);
      if (profile?.accession === line.accession && profile.judge_version === PRESENTATION_VERSION) return { status: "done", detail: { skipped: "this filing was judged", status: profile.status } };
      const source = newest!.sources.find(s => s.id === line.accession);
      const form = /\b(?:10-Q|10-K|20-F|40-F|8-K|6-K)\b/.exec(source?.title ?? "")?.[0];
      const [document] = await readFilingDocuments(line.url, archivingReader({ DB: db, SEC_FILINGS: env.SEC_FILINGS, SEC_USER_AGENT: env.SEC_USER_AGENT }, ticker), line.accession, form,
        { filedAt: source?.publishedAt ?? newest!.reportedAt ?? "", reportDate: newest!.periodEnd, cik });
      const { facts } = readReportedFacts(document.html, { url: line.url, accession: line.accession, filedAt: source?.publishedAt ?? newest!.reportedAt ?? "", cik, industry: "standard" });
      const modelVersion = modelFor(env, "presentation");
      const model: JudgeModel = async (stage, system, payload) => {
        try { return await callWorkerSecModel(env, fetch, stage, system, payload, modelVersion, MODEL_BUDGET_MS, { providerId: effectiveProviderFor(env, "presentation"), reasoning: reasoningFor(env, "presentation"), ticker, kind: "presentation" }); }
        catch (error) { if (error instanceof SecModelOutputError) return {}; throw error; }
      };
      let judgement: Awaited<ReturnType<typeof judgeStructure>>;
      try { judgement = await judgeStructure(facts, { ticker, form: "10-Q/10-K", accession: line.accession, reportDate: newest!.periodEnd }, model, 4, () => reserveCall(env, now)); }
      catch (error) { return { status: "later", afterMs: 60 * 60_000, detail: { waiting: "model unavailable", error: error instanceof Error ? error.message.slice(0, 200) : String(error) } }; }
      if (judgement.issues.includes("daily model budget spent") && !judgement.structure) {
        const tomorrow = new Date(now); tomorrow.setUTCHours(24, 5, 0, 0);
        return { status: "later", afterMs: tomorrow.getTime() - now.getTime(), detail: { waiting: "daily model budget" } };
      }
      const requestId = `presentation-${cik}-${line.accession}`, stamp = now.toISOString();
      await db.batch([
        judgementStatement(db, { cik, ticker, accession: line.accession }, judgement, now, PRESENTATION_VERSION),
        ...(judgement.structure ? [
          db.prepare(`INSERT INTO financial_maintenance_tasks (task_id,request_id,ticker,action,status,total_steps,next_attempt_at,created_at,updated_at)
            VALUES (?,?,?,'extract','queued',4,?,?,?) ON CONFLICT DO NOTHING`).bind(requestId, requestId, ticker, stamp, stamp, stamp),
          outboxStatement(db, { type: "maintenance.requested", ticker, cik }, stamp),
        ] : []),
      ]);
      if (judgement.structure) await flushOutbox(env).catch(() => undefined);
      return { status: "done", detail: { verified: !!judgement.structure, attempts: judgement.attempts, issues: judgement.issues.slice(0, 5) } };
    },
  },
} satisfies Record<string, TaskImplementation>;
