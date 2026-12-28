import type { ResearchRunLaunchSpec, ResearchRunStatus } from "../contract.ts";
import { articleNewsSubject, issuerNewsSubject, type NewsFinding } from "../news-contract.ts";
import { outboxStatement } from "../../../pipeline/outbox.ts";
import { getResearchRun } from "./runs.ts";

export async function readNewsResult(db: D1Database, runId: string): Promise<NewsFinding | null> {
  const row = await db
    .prepare("SELECT result_json FROM research_news_results WHERE run_id=?")
    .bind(runId)
    .first<{ result_json: string }>();
  return row ? (JSON.parse(row.result_json) as NewsFinding) : null;
}

export async function reusableNewsRun(db: D1Database, subject: string) {
  const row = await db
    .prepare("SELECT run_id FROM research_news_results WHERE subject_key=? ORDER BY completed_at DESC LIMIT 1")
    .bind(subject)
    .first<{ run_id: string }>();
  return row ? getResearchRun(db, row.run_id) : null;
}

type AutomaticArticle = { ticker: string; sourceFingerprint: string };

// Reuse a pre-upgrade run only for its original issuer. Prefer the new shared
// record if both exist. The subject index also serializes concurrent creators.
export async function findAutomaticNewsRun(db: D1Database, expected: AutomaticArticle) {
  const { ticker, sourceFingerprint } = expected;
  const article = articleNewsSubject(sourceFingerprint);
  const row = await db.prepare(
    `SELECT run_id FROM research_runs WHERE skill_id='news' AND trigger_mode='auto'
      AND source_fingerprint=? AND subject_key IN (?,?)
      AND status IN ('planning','running','writing','completed')
      ORDER BY subject_key=? DESC, created_at DESC LIMIT 1`,
  ).bind(sourceFingerprint, article, issuerNewsSubject(ticker, sourceFingerprint), article).first<{ run_id: string }>();
  if (!row) return null;
  const checked = await getNewsRunResult(db, row.run_id, expected);
  if (!checked || checked.status === "failed" || checked.status === "cancelled") return null;
  return getResearchRun(db, row.run_id);
}

export async function getNewsRunResult(
  db: D1Database,
  runId: string,
  expectedAuto?: AutomaticArticle,
): Promise<{
  status: ResearchRunStatus;
  result: NewsFinding | null;
} | null> {
  // A shared article may have been started through a different feed. Its saved
  // result must still match the run's anchor, URL fingerprint and automatic scope.
  const fingerprint = expectedAuto?.sourceFingerprint;
  const row = await db
    .prepare(
      `SELECT r.status,r.created_at,n.result_json FROM research_runs r
       LEFT JOIN research_news_results n ON n.run_id=r.run_id WHERE r.run_id=? AND r.skill_id='news'
       AND (?=0 OR (r.trigger_mode='auto' AND r.source_fingerprint=?
         AND (r.subject_key=? OR (r.ticker=? AND r.subject_key=?))
         AND (n.run_id IS NULL OR (n.subject_key=r.subject_key AND r.status='completed'
           AND json_extract(n.result_json,'$.ticker')=r.ticker
           AND json_extract(n.result_json,'$.eventKey')='portfolio-news:' || r.source_fingerprint))))`,
    )
    .bind(runId, Number(!!expectedAuto), fingerprint ?? null, fingerprint ? articleNewsSubject(fingerprint) : null,
      expectedAuto?.ticker ?? null, expectedAuto ? issuerNewsSubject(expectedAuto.ticker, expectedAuto.sourceFingerprint) : null)
    .first<{ status: ResearchRunStatus; created_at: string; result_json: string | null }>();
  if (!row) return null;
  if (row.result_json) return { status: "completed", result: JSON.parse(row.result_json) as NewsFinding };
  // Includes a launch interrupted between inserting the run and waking its Durable Object.
  if (["planning", "running", "writing"].includes(row.status) && Date.now() - Date.parse(row.created_at) > 360_000) {
    const now = new Date().toISOString();
    const updated = await db
      .prepare(
        `UPDATE research_runs SET status='failed',error_message='新闻调研超时',completed_at=?,updated_at=?
      WHERE run_id=? AND skill_id='news' AND status IN ('planning','running','writing')
      AND NOT EXISTS (SELECT 1 FROM research_news_results WHERE run_id=?) RETURNING status`,
      )
      .bind(now, now, runId, runId)
      .first();
    if (updated) return { status: "failed", result: null };
    return getNewsRunResult(db, runId, expectedAuto);
  }
  return { status: row.status, result: null };
}

// Keep the short shared result, run completion and notification event in one transaction.
// A late or duplicate callback cannot revive a cancelled job or publish another event.
export async function saveNewsFinding(
  db: D1Database,
  spec: ResearchRunLaunchSpec,
  result: NewsFinding,
  executionMs: number,
): Promise<void> {
  const at = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO research_news_results(run_id,subject_key,result_json,completed_at)
       SELECT run_id,subject_key,?,? FROM research_runs WHERE run_id=? AND skill_id='news' AND subject_key=?
       AND ticker=? AND trigger_mode=? AND source_fingerprint=?
       AND status IN ('planning','running','writing') ON CONFLICT(run_id) DO NOTHING`,
      )
      .bind(JSON.stringify(result), at, spec.runId, spec.subjectKey, result.ticker, spec.triggerMode, spec.sourceFingerprint),
    ...(spec.triggerMode === "auto"
      ? [
          outboxStatement(db, { type: "news.researched", ticker: spec.ticker, detail: { runId: spec.runId } }, at, {
            sql: `EXISTS (SELECT 1 FROM research_news_results n JOIN research_runs r ON r.run_id=n.run_id
        WHERE n.run_id=? AND n.completed_at=? AND r.status IN ('planning','running','writing'))`,
            binds: [spec.runId, at],
          }),
        ]
      : []),
    db
      .prepare(
        `UPDATE research_runs SET status='completed',progress_summary=?,execution_ms=?,completed_at=?,updated_at=?,error_message=NULL
       WHERE run_id=? AND skill_id='news' AND status IN ('planning','running','writing')
       AND EXISTS (SELECT 1 FROM research_news_results WHERE run_id=?)`,
      )
      .bind(result.summary, executionMs, at, at, spec.runId, spec.runId),
  ]);
}
