import { allowData, aiIsEnabled, dataTickers } from "../foundation/financials/runtime/policy.ts";
import { newestPair } from "../foundation/financials/runtime/completeness.ts";
import { effectiveProviderFor, modelFor, reasoningFor } from "../ai/config.ts";
import { issuerHistory, newFilings, readNewFiling } from "../foundation/financials/data/new-filings.ts";
import { readCompletePublication } from "../foundation/financials/data/publication.ts";
import { READ_NOTE_VERSION, type NoteModel } from "../foundation/financials/data/read-note.ts";
import { SecModelOutputError } from "../ai/model-stream.ts";
import { callWorkerSecModel } from "../operations.ts";
import { CAPITAL_VERSION } from "../foundation/financials/runtime/capital-structure.ts";
import { DISCLOSURE_EXTRACTION_VERSION } from "../foundation/financials/runtime/disclosure-extraction.ts";
import { FinancialMaintenanceStore } from "../api/admin/financial-maintenance-store.ts";
import { runFinancialMaintenanceTick } from "../api/admin/financial-maintenance-runner.ts";
import { collectComplete, collectNewFilings } from "../foundation/financials/data/collect.ts";
import { companyPolicyEnvironment } from "../foundation/financials/data/company-policy.ts";
import { refreshStaleProjections } from "../foundation/financials/data/disclosure-audit.ts";
import { archivingReader, edgarListings } from "../foundation/sec-archive";
import { HISTORY_VERSION, runHistoryStep } from "../foundation/financials/data/history.ts";
import { SEC_FLOW_PARSER_VERSION } from "../foundation/financials/data/parser.ts";
import { discoverDataIssuer, readReleaseQuarter, readSecDocumentBatch } from "../foundation/financials/data/provider.ts";
import { claimJobFor, latestJob, startCollection } from "../foundation/financials/data/queue.ts";
import { D1CompleteStore } from "../foundation/financials/data/store.ts";
import type { AnalysisEnv } from "../operations.ts";
import { syncTranscript } from "../foundation/sec-filings/transcripts/library.ts";
import { dataTickersFor } from "../core.ts";
import { knownCik } from "./identity.ts";
import { reserveDailyBudget, type TaskImplementation, type TaskOutcome } from "./tasks.ts";

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const until = (at: string | null | undefined, now: Date, floor = SECOND) => Math.max(floor, (at ? Date.parse(at) : now.getTime()) - now.getTime());

async function missedFiling(db: D1Database, ticker: string, jobId: string): Promise<string | null> {
  const state = await db.prepare("SELECT json_extract(payload, '$.collectable[0]') newest FROM sec_cache WHERE cache_key = ?").bind(`sec:discovery:v1:${ticker}`).first<{ newest: string | null }>();
  if (!state?.newest) return null;
  const job = await db.prepare("SELECT cursor_json FROM financial_collection_jobs WHERE job_id = ?").bind(jobId).first<{ cursor_json: string | null }>();
  let listed: string[] = [];
  try {
    const cursor = JSON.parse(job?.cursor_json || "{}") as { documents?: Array<{ accession: string }>; release?: { accession: string } };
    if (!cursor.documents) return null;
    listed = [...cursor.documents.map(d => d.accession), ...(cursor.release ? [cursor.release.accession] : [])];
  } catch { return null; }
  if (listed.includes(state.newest)) return null;
  const marker = `pipeline:collect-restarted:${ticker}`;
  const restarted = await db.prepare("SELECT json_extract(payload, '$.accession') accession FROM sec_cache WHERE cache_key = ?").bind(marker).first<{ accession: string | null }>();
  if (restarted?.accession === state.newest) return null;
  await db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
    .bind(marker, JSON.stringify({ accession: state.newest, jobId }), new Date().toISOString()).run();
  return state.newest;
}

const reserveReadNote = (env: AnalysisEnv, now: Date) =>
  reserveDailyBudget(env.DB!, "read-note-calls", Number(env.READ_NOTE_DAILY_CALLS) || 120, now);

async function dataPolicy(env: AnalysisEnv) {
  const policyEnv = await companyPolicyEnvironment(env);
  return dataTickers(policyEnv);
}

const archiveReader = (env: AnalysisEnv, ticker: string, causeId: string) => archivingReader({ DB: env.DB!, SEC_FILINGS: env.SEC_FILINGS, SEC_USER_AGENT: env.SEC_USER_AGENT }, ticker, causeId);

export const FINANCIAL_TASKS = {
  collect: {
    version: `${SEC_FLOW_PARSER_VERSION}:${READ_NOTE_VERSION}:discovery-listing`,
    async run(env, ticker, { causeId, now }): Promise<TaskOutcome> {
      const db = env.DB!;
      if (env.SEC_DATA_COLLECTION_ENABLED !== "true") return { status: "later", afterMs: HOUR, detail: { waiting: "collection paused" } };
      const policy = await dataPolicy(env);
      if (!allowData(policy, ticker)) return { status: "done", detail: { skipped: "not a data company" } };
      const cik = await knownCik(db, ticker);
      if (await new FinancialMaintenanceStore(db).hasActiveDataTasksFor(ticker, cik)) return { status: "later", afterMs: 5 * MINUTE, detail: { waiting: "maintenance" } };
      let job = await claimJobFor(db, ticker, now);
      if (!job) {
        const latest = await latestJob(db, ticker);
        if (latest && ["queued", "retry", "running"].includes(latest.status)) {
          return { status: "later", afterMs: until(latest.status === "running" ? latest.lease_until : latest.next_attempt_at, now), detail: { waiting: latest.status } };
        }
        await startCollection(db, ticker, cik ?? (await discoverDataIssuer(ticker, edgarListings(env, { delayMs: 1000 }))).cik, now);
        job = await claimJobFor(db, ticker, now);
        if (!job) return { status: "later", afterMs: 5 * MINUTE, detail: { waiting: "collection owned elsewhere" } };
      }
      const reader = archiveReader(env, ticker, causeId);
      const current = aiIsEnabled(env) ? (await readCompletePublication(db, job.cik).catch(() => null))?.flow : null;
      if (current) {
        const newest = newestPair(current).quarters[0]!;
        const filings = await newFilings(db, ticker, job.cik, newest);
        if (!filings) return { status: "later", afterMs: 10 * MINUTE, detail: { waiting: "discovery listing" } };
        const listed = JSON.parse(await db.prepare("SELECT json_extract(payload, '$.collectable') c FROM sec_cache WHERE cache_key = ?").bind(`sec:discovery:v1:${ticker}`).first<{ c: string | null }>().then(r => r?.c ?? "[]")) as string[];
        const history = await issuerHistory(db, job.cik, ticker);
        const model: NoteModel = async (stage, system, payload) => {
          try { return await callWorkerSecModel(env, fetch, stage, system, payload, modelFor(env, "read-note"), 3 * MINUTE, { providerId: effectiveProviderFor(env, "read-note"), reasoning: reasoningFor(env, "read-note"), ticker, kind: "read-note" }); }
          catch (error) { if (error instanceof SecModelOutputError) return {}; throw error; }
        };
        const collected = await collectNewFilings({ ...job, cursor: JSON.stringify({ readNotes: true, documents: listed.map(accession => ({ accession })) }) }, current,
          new D1CompleteStore(db, causeId), filings, (filing, published) => readNewFiling(db, reader, model, filing, { cik: job!.cik, ticker, published, history }, () => reserveReadNote(env, now)));
        const detail = { published: collected.published, reasons: collected.reasons, read: collected.read };
        if (collected.reasons.includes("MATERIAL_PENDING")) return { status: "later", afterMs: MINUTE, detail };
        if (collected.reasons.includes("MODEL_BUDGET_SPENT")) { const tomorrow = new Date(now); tomorrow.setUTCHours(24, 5, 0, 0); return { status: "later", afterMs: tomorrow.getTime() - now.getTime(), detail }; }
        if (collected.reasons.includes("SOURCE_TEMPORARILY_UNAVAILABLE")) return { status: "later", afterMs: HOUR, detail };
        return { status: "done", detail };
      }
      const collected = await collectComplete(job, policy, new D1CompleteStore(db, causeId, { announceDegraded: true }), j => readSecDocumentBatch(j, reader), (j, previous) => readReleaseQuarter(j, previous, reader));
      const result = { published: collected.published, reasons: collected.reasons };
      const after = await latestJob(db, ticker);
      if (after && ["queued", "retry"].includes(after.status)) return { status: "later", afterMs: until(after.next_attempt_at, now), detail: result };
      if (after?.status === "running") return { status: "later", afterMs: until(after.lease_until, now), detail: { ...result, waiting: "running" } };
      const missed = after ? await missedFiling(db, ticker, after.job_id) : null;
      if (missed && await startCollection(db, ticker, after!.cik, new Date())) return { status: "later", afterMs: SECOND, detail: { ...result, restarted: missed } };
      if (after?.status === "unavailable" && after.reasons_json?.includes("SOURCE_TEMPORARILY_UNAVAILABLE")) {
        const recent = await db.prepare("SELECT status FROM financial_collection_jobs WHERE ticker = ? AND job_id NOT LIKE 'admin:%' ORDER BY generation DESC LIMIT 3").bind(ticker).all<{ status: string }>();
        if (recent.results.length < 3 || recent.results.some(r => r.status !== "unavailable")) return { status: "later", afterMs: 6 * HOUR, detail: { ...result, retry: "source unavailable" } };
      }
      return { status: "done", detail: result };
    },
  },

  history: {
    version: HISTORY_VERSION,
    async run(env, ticker, { causeId, now }): Promise<TaskOutcome> {
      if (env.SEC_DATA_COLLECTION_ENABLED !== "true") return { status: "later", afterMs: HOUR, detail: { waiting: "collection paused" } };
      if (!allowData(await dataPolicy(env), ticker)) return { status: "done", detail: { skipped: "not a data company" } };
      const job = await latestJob(env.DB!, ticker);
      if (!job || !/^\d{10}$/.test(job.cik)) return { status: "done", detail: { skipped: "issuer not collected yet" } };
      const cursor = await env.DB!.prepare("SELECT json_extract(payload, '$.finishedAt') finished FROM sec_cache WHERE cache_key = ?").bind(`sec:revenue-history-cursor:v1:${job.cik}`).first<{ finished: string | null }>();
      const result = await runHistoryStep(env.DB!, archiveReader(env, ticker, causeId), { ticker, cik: job.cik }, now, 3, { restartFinished: !!cursor?.finished });
      if (result.finished) return { status: "done", detail: result };
      return { status: "later", afterMs: result.pendingMaterial ? MINUTE : result.retry ? 10 * MINUTE : SECOND, detail: result };
    },
  },

  reproject: {
    version: CAPITAL_VERSION + ":" + DISCLOSURE_EXTRACTION_VERSION,
    async run(env, ticker, { causeId }): Promise<TaskOutcome> {
      const done = await refreshStaleProjections({ DB: env.DB!, SEC_FILINGS: env.SEC_FILINGS }, ticker, 1, causeId);
      return done.length ? { status: "later", afterMs: SECOND, detail: { reprojected: done.length } } : { status: "done", detail: { reprojected: 0 } };
    },
  },

  maintenance: {
    version: "maintenance.v1",
    async run(env, _ticker, { now }): Promise<TaskOutcome> {
      const outcome = await runFinancialMaintenanceTick(env, undefined, now);
      const next = await env.DB!.prepare(`SELECT MIN(CASE WHEN lease_until > ? THEN lease_until ELSE next_attempt_at END) AS next
        FROM financial_maintenance_tasks WHERE status IN ('queued','running','cancel_requested')`).bind(now.toISOString()).first<{ next: string | null }>();
      if (!next?.next) return { status: "done", detail: outcome };
      return { status: "later", afterMs: until(next.next, now), detail: outcome };
    },
  },

  transcript: {
    version: "transcript.v4-complete",
    async run(env, _ticker, { now, causeId }): Promise<TaskOutcome> {
      const result = await syncTranscript(env, now, fetch, causeId);
      if (result.status === "disabled") return { status: "done", detail: result };
      if (result.status === "daily_budget") {
        const tomorrow = new Date(now); tomorrow.setUTCHours(24, 10, 0, 0);
        return { status: "later", afterMs: until(tomorrow.toISOString(), now), detail: result };
      }
      const tickers = dataTickersFor(await companyPolicyEnvironment(env));
      const next = await env.DB!.prepare(`SELECT MIN(CASE WHEN status = 'fetching' THEN lease_until ELSE next_attempt_at END) AS next FROM company_transcripts
        WHERE status IN ('queued','retry','fetching') AND ticker IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(tickers)).first<{ next: string | null }>();
      if (!next?.next) return { status: "done", detail: result };
      return { status: "later", afterMs: until(next.next, now, 20 * SECOND), detail: result };
    },
  },
} satisfies Record<string, TaskImplementation>;
