import { D1SecRepository, SEC_ANALYSIS_JOB_LEASE_MS } from "../agents/company/earnings/sec/d1.ts";
import type { SecFiling } from "../agents/company/earnings/sec/sec.ts";
import { filingMaterialMeta } from "../foundation/filing-material/read.ts";
import { isPilotMaterial } from "../foundation/filing-material/store.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../foundation/sec-archive/sec-sources.ts";
import { jobAnalysisVersionFor } from "../lib/workflow-core.ts";
import type { AnalysisEnv } from "../operations.ts";
import { discoveryStateKey, type DiscoveryState } from "./discovery-state.ts";
import { reportedForm } from "./filing-forms.ts";
import { readManualFilingMessage, type EventMessage, type ManualFilingMessage } from "./messages.ts";
import { flushOutbox, outboxStatement } from "./outbox.ts";

export function manualFilingFromEvent(event: EventMessage): ManualFilingMessage | null {
  return event.type === "filing.manual.requested" ? readManualFilingMessage({
    v:1,kind:"manual-filing",ticker:event.ticker,accession:event.detail?.accession,
    form:event.detail?.form,requestId:event.detail?.requestId,
  }) : null;
}

export const manualWorkflowId = (m: ManualFilingMessage) => `filing-${m.ticker}-${m.accession}-${m.requestId}`;
const jobIdentity = (m: ManualFilingMessage) => `${m.ticker}:${m.accession}:${jobAnalysisVersionFor(m.form)}:${manualWorkflowId(m)}`;

/** Metadata is taken only from our indexed row or the same issuer's trusted EDGAR discovery cache. */
export async function resolveManualFiling(db: D1Database, ticker: string, accession: string): Promise<SecFiling | null> {
  const repository = new D1SecRepository(db);
  const saved = await repository.getPublicFiling(ticker, accession, { hydrateReport: false });
  if (saved) return reportedForm(saved.form) ? saved : null;
  const state = (await repository.getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;
  const entry = state?.current?.find(f => f.accession === accession);
  if (!state || !entry || !reportedForm(entry.form) || !/^\d{1,10}$/.test(state.cik) ||
      !/^[\w.-]+\.html?$/i.test(entry.document)) return null;
  const root = secArchiveRoot(Number(state.cik), accession);
  return { ticker, accessionNumber: accession, cik: state.cik, cikNumber: Number(state.cik),
    companyName: state.name ?? ticker, form: entry.form, description: entry.form, items: entry.items,
    filingDate: entry.filingDate, reportDate: entry.reportDate, acceptedAt: entry.acceptedAt, primaryDocument: entry.document,
    documentUrl: secArchiveDocumentUrl(root, entry.document), indexUrl: secArchiveDocumentUrl(root, `${accession}-index.htm`) };
}

export async function enqueueManualFiling(env: AnalysisEnv, m: ManualFilingMessage, now: number) {
  const db = env.DB!;
  if (!env.PIPELINE_TASKS || !env.PIPELINE_EVENTS) return { status: "unavailable" } as const;
  const jobId = jobIdentity(m), workflowId = manualWorkflowId(m), at = new Date(now).toISOString();
  // A single SQL write arbitrates concurrent clicks, including clicks with different request IDs.
  const [insert] = await db.batch([db.prepare(`INSERT INTO sec_analysis_jobs
    (job_id,ticker,accession_number,analysis_version,status,current_stage,requested_by,workflow_instance_id,updated_at)
    SELECT ?,?,?,?,'queued','manual-material','manual',?,?
    WHERE NOT EXISTS (SELECT 1 FROM sec_analysis_jobs WHERE ticker=? AND accession_number=?
      AND status IN ('queued','running') AND updated_at>=?)
    ON CONFLICT(job_id) DO NOTHING`)
    .bind(jobId,m.ticker,m.accession,jobAnalysisVersionFor(m.form),workflowId,at,m.ticker,m.accession,
      new Date(now-SEC_ANALYSIS_JOB_LEASE_MS).toISOString()),
    outboxStatement(db,{ type:"filing.manual.requested",ticker:m.ticker,
      detail:{accession:m.accession,form:m.form,requestId:m.requestId} },at,{sql:"changes() > 0",binds:[]}),
  ]);
  if (!insert?.meta.changes) {
    const existing = await db.prepare("SELECT status,current_stage AS stage FROM sec_analysis_jobs WHERE job_id=?").bind(jobId).first<{status:string;stage:string}>();
    return existing ? { ...existing, jobId: workflowId } : { status: "active" } as const;
  }
  // The receipt and event are already durable; a transient queue outage is recovered by pipelineEntry.
  await flushOutbox(env).catch(()=>0);
  return { status: "queued", stage: "manual-material", jobId: workflowId } as const;
}

export async function failManualFiling(env: AnalysisEnv, m: ManualFilingMessage, code: string) {
  const at = new Date().toISOString();
  const db=env.DB!, workflowId=manualWorkflowId(m);
  await db.batch([
    db.prepare(`UPDATE sec_analysis_jobs SET status='failed', error_code=?, completed_at=?, updated_at=?
      WHERE job_id=? AND status IN ('queued','running')`).bind(code,at,at,jobIdentity(m)),
    db.prepare("UPDATE filing_analyses SET status='failed',reason=?,updated_at=? WHERE ticker=? AND accession_number=? AND run_id=? AND status IN ('waiting','running')")
      .bind(code,at,m.ticker,m.accession,workflowId),
    db.prepare("DELETE FROM sec_cache WHERE cache_key=? AND json_extract(payload,'$.options.runId')=?")
      .bind(`filing-material:analysis-request:v1:${m.ticker}:${m.accession}`,workflowId),
  ]);
}

/** Targeted continuation: no pipeline_due changes, no company-wide material picker, no material-ready fanout. */
export async function runManualFiling(env: AnalysisEnv, m: ManualFilingMessage,
  deps: { prepare?: typeof import("../foundation/filing-material/prepare.ts").prepareFilingMaterial;
    start?: typeof import("../agents/company/earnings/start.ts").startFilingRuns } = {}): Promise<"done" | "retry"> {
  const db = env.DB!, repository = new D1SecRepository(db), jobId = jobIdentity(m);
  // Task queue is serialized. Redelivery after a confirmed Pi start or a terminal outcome is a no-op.
  const existing = await db.prepare("SELECT status, current_stage AS stage FROM sec_analysis_jobs WHERE job_id=?")
    .bind(jobId).first<{status:string;stage:string}>();
  if (!existing || existing.status !== "queued" || existing.stage !== "manual-material") return "done";
  const filing = await resolveManualFiling(db, m.ticker, m.accession);
  if (!filing || filing.form !== m.form) { await failManualFiling(env,m,"MANUAL_FILING_MISSING"); return "done"; }
  if (await isPilotMaterial(env, m.ticker, m.accession)) { await failManualFiling(env,m,"MANUAL_FILING_SHADOW_ONLY"); return "done"; }
  await repository.upsertFilingIndex(filing);
  const prepare = deps.prepare ?? (await import("../foundation/filing-material/prepare.ts")).prepareFilingMaterial;
  const material = await prepare(env, filingMaterialMeta(filing), { causeId: m.requestId, accessionOnly: true });
  if (material.status === "preparing") return "retry";
  if (material.status !== "ready") { await failManualFiling(env,m,"MANUAL_MATERIAL_BLOCKED"); return "done"; }
  const start = deps.start ?? (await import("../agents/company/earnings/start.ts")).startFilingRuns;
  const result = await start(env, m.ticker, { requestedBy:"manual", accession:m.accession, runId:manualWorkflowId(m), mode:"evolve", accessionOnly:true });
  if (result.started.includes(m.accession)) return "done";
  if (result.waiting.includes(m.accession)) return "retry";
  const row = await db.prepare("SELECT status FROM filing_analyses WHERE ticker=? AND accession_number=?")
    .bind(m.ticker,m.accession).first<{status:string}>();
  if (row?.status === "published") {
    const at = new Date().toISOString();
    await db.prepare("UPDATE sec_analysis_jobs SET status='complete', current_stage='analysis', completed_at=?, updated_at=? WHERE job_id=? AND status='queued'")
      .bind(at,at,jobId).run();
  } else await failManualFiling(env,m,"MANUAL_START_FAILED");
  return "done";
}
