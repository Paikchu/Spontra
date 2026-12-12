import type { D1Like } from "../../../../foundation/storage/d1-support.ts";

type SecAnalysisJobUpdate = {
  jobId: string;
  ticker: string;
  accessionNumber: string;
  analysisVersion: string;
  status: "queued" | "running" | "complete" | "failed";
  currentStage: string;
  attempt: number;
  errorCode?: string;
  errorDetail?: string;
  requestedBy: "scheduled" | "manual";
  workflowInstanceId: string;
  updatedAt: string;
  completedAt?: string;
};

type SecAnalysisJobStatus = SecAnalysisJobUpdate["status"];

/** How long a job may sit in a non-terminal state before another run is allowed to take it over. */
export const SEC_ANALYSIS_JOB_LEASE_MS = 2 * 60 * 60 * 1_000;

/**
 * Job error codes are published; job error details are not. A stored value that does not look like
 * a machine code is reduced to a generic one rather than echoed to a reader.
 */
function safeJobErrorCode(status: SecAnalysisJobStatus | null, errorCode: string | null): string | null {
  if (status !== "failed") return null;
  const code = (errorCode ?? "").trim();
  if (!code) return null;
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(code) ? code : "ANALYSIS_FAILED";
}

export class SecAnalysisJobRepository {
  private readonly database: D1Like;

  constructor(database: D1Like) { this.database = database; }

  async upsertAnalysisJob(job: SecAnalysisJobUpdate): Promise<void> {
    await this.database.prepare(`
      INSERT INTO sec_analysis_jobs (
        job_id, ticker, accession_number, analysis_version, status, current_stage,
        attempt, error_code, error_detail, requested_by, workflow_instance_id,
        updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        status = excluded.status,
        current_stage = excluded.current_stage,
        attempt = excluded.attempt,
        error_code = excluded.error_code,
        error_detail = excluded.error_detail,
        requested_by = excluded.requested_by,
        workflow_instance_id = excluded.workflow_instance_id,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at
    `).bind(
      job.jobId,
      job.ticker,
      job.accessionNumber,
      job.analysisVersion,
      job.status,
      job.currentStage,
      job.attempt,
      job.errorCode ?? null,
      job.errorDetail ?? null,
      job.requestedBy,
      job.workflowInstanceId,
      job.updatedAt,
      job.completedAt ?? null,
    ).run();
  }

  /**
   * The newest analysis job for a filing, with the two extra columns a reader needs to tell a
   * failed run from a filing nothing ever ran against.
   *
   * `error_detail` is deliberately not selected: it can hold a provider message, and nothing
   * outside this Worker has any business seeing one.
   */
  async getLatestAnalysisJobSummary(ticker: string, accessionNumber: string): Promise<{
    status: SecAnalysisJobStatus | null;
    updatedAt: string | null;
    errorCode: string | null;
  }> {
    const row = await this.database.prepare(`
      SELECT status, updated_at AS updatedAt, error_code AS errorCode
      FROM sec_analysis_jobs
      WHERE ticker = ? AND accession_number = ?
      ORDER BY updated_at DESC
      LIMIT 1
    `).bind(ticker, accessionNumber).first<{ status: SecAnalysisJobStatus; updatedAt: string | null; errorCode: string | null }>();
    if (!row) return { status: null, updatedAt: null, errorCode: null };
    return { status: row.status, updatedAt: row.updatedAt ?? null, errorCode: safeJobErrorCode(row.status, row.errorCode) };
  }

  /** Batch read of the newest analysis job per accession for a filings page, collapsing N queries into one. */
  async getLatestAnalysisJobSummaries(ticker: string, accessionNumbers: readonly string[]): Promise<Map<string, {
    status: SecAnalysisJobStatus | null;
    updatedAt: string | null;
    errorCode: string | null;
  }>> {
    const out = new Map<string, { status: SecAnalysisJobStatus | null; updatedAt: string | null; errorCode: string | null }>();
    const unique = [...new Set(accessionNumbers)];
    for (let i = 0; i < unique.length; i += 80) {
      const slice = unique.slice(i, i + 80);
      const placeholders = slice.map(() => "?").join(", ");
      const rows = await this.database.prepare(`
        SELECT accession_number AS accessionNumber, status, updated_at AS updatedAt, error_code AS errorCode
        FROM sec_analysis_jobs
        WHERE ticker = ? AND accession_number IN (${placeholders})
        ORDER BY updated_at DESC
      `).bind(ticker, ...slice).all<{ accessionNumber: string; status: SecAnalysisJobStatus; updatedAt: string | null; errorCode: string | null }>();
      for (const row of rows.results) {
        if (!out.has(row.accessionNumber)) {
          out.set(row.accessionNumber, { status: row.status, updatedAt: row.updatedAt ?? null, errorCode: safeJobErrorCode(row.status, row.errorCode) });
        }
      }
    }
    return out;
  }
}
