import { parseJson } from "../../../foundation/storage/d1-support.ts";
import type {
  ResearchPlan,
  ResearchReferenceInput,
  ResearchRunLaunchSpec,
  ResearchRunRecord,
  ResearchRunStatus,
  ResearchSkillId,
  ResearchSourceRead,
  ResearchStepPhase,
  ResearchStepRecord,
  ResearchStepType,
  ResearchTriggerMode,
} from "../contract.ts";

type RunRow = {
  run_id: string;
  skill_id: ResearchSkillId;
  skill_version: number;
  trigger_mode: ResearchTriggerMode;
  subject_key: string;
  ticker: string;
  accession_number: string | null;
  source_fingerprint: string | null;
  objective: string;
  reference_inputs_json: string | null;
  status: ResearchRunStatus;
  plan_json: string | null;
  plan_revision: number;
  followup_round: number;
  max_followup_rounds: number;
  progress_summary: string | null;
  sources_read_json: string | null;
  model_calls: number;
  tokens_used: number;
  searches_used: number;
  execution_ms: number;
  publication_id: string | null;
  error_message: string | null;
  parent_run_id: string | null;
  created_at: string;
  execution_started_at: string | null;
  completed_at: string | null;
  updated_at: string;
};

type StepRow = {
  run_id: string;
  seq: number;
  phase: ResearchStepPhase;
  step_type: ResearchStepType;
  summary: string;
  detail_json: string | null;
  created_at: string;
};

function rowToRun(row: RunRow): ResearchRunRecord {
  return {
    runId: row.run_id,
    skillId: row.skill_id,
    skillVersion: row.skill_version,
    triggerMode: row.trigger_mode,
    subjectKey: row.subject_key,
    ticker: row.ticker,
    accessionNumber: row.accession_number,
    sourceFingerprint: row.source_fingerprint,
    objective: row.objective,
    referenceInputs: parseJson<ResearchReferenceInput[]>(row.reference_inputs_json, []),
    status: row.status,
    plan: parseJson<ResearchPlan | null>(row.plan_json, null),
    planRevision: row.plan_revision,
    followupRound: row.followup_round,
    maxFollowupRounds: row.max_followup_rounds,
    progressSummary: row.progress_summary,
    sourcesRead: parseJson<ResearchSourceRead[]>(row.sources_read_json, []),
    modelCalls: row.model_calls,
    tokensUsed: row.tokens_used,
    searchesUsed: row.searches_used,
    executionMs: row.execution_ms,
    publicationId: row.publication_id,
    errorMessage: row.error_message,
    parentRunId: row.parent_run_id,
    createdAt: row.created_at,
    executionStartedAt: row.execution_started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  };
}

function rowToStep(row: StepRow): ResearchStepRecord {
  return {
    runId: row.run_id,
    seq: row.seq,
    phase: row.phase,
    stepType: row.step_type,
    summary: row.summary,
    detail: parseJson<unknown>(row.detail_json, null),
    createdAt: row.created_at,
  };
}

export async function createResearchRunRow(
  db: D1Database,
  spec: ResearchRunLaunchSpec,
  maxFollowupRounds: number,
  now = new Date().toISOString(),
): Promise<ResearchRunRecord> {
  const baseInsert = async () => {
    await db
      .prepare(
        `INSERT INTO research_runs (
          run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, accession_number,
          source_fingerprint, objective, reference_inputs_json, status, plan_revision,
          followup_round, max_followup_rounds, progress_summary, sources_read_json,
          parent_run_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planning', 0, 0, ?, '正在准备基础资料与研究计划…', '[]', ?, ?, ?)`,
      )
      .bind(
        spec.runId,
        spec.skillId,
        spec.skillVersion,
        spec.triggerMode,
        spec.subjectKey,
        spec.ticker,
        spec.accessionNumber,
        spec.sourceFingerprint,
        spec.objective,
        JSON.stringify(spec.referenceInputs),
        maxFollowupRounds,
        spec.parentRunId,
        now,
        now,
      )
      .run();
  };

  if (spec.basePublicationId !== undefined) {
    try {
      await db
        .prepare(
          `INSERT INTO research_runs (
            run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, accession_number,
            source_fingerprint, objective, reference_inputs_json, status, plan_revision,
            followup_round, max_followup_rounds, progress_summary, sources_read_json,
            parent_run_id, base_publication_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planning', 0, 0, ?, '正在准备基础资料与研究计划…', '[]', ?, ?, ?, ?)`,
        )
        .bind(
          spec.runId,
          spec.skillId,
          spec.skillVersion,
          spec.triggerMode,
          spec.subjectKey,
          spec.ticker,
          spec.accessionNumber,
          spec.sourceFingerprint,
          spec.objective,
          JSON.stringify(spec.referenceInputs),
          maxFollowupRounds,
          spec.parentRunId,
          spec.basePublicationId,
          now,
          now,
        )
        .run();
    } catch (error) {
      if (String(error).includes("base_publication_id")) {
        await baseInsert();
      } else {
        throw error;
      }
    }
  } else {
    await baseInsert();
  }
  const created = await getResearchRun(db, spec.runId);
  if (!created) throw new Error("Failed to read created research run");
  return created;
}

export async function syncResearchRunProjection(
  db: D1Database,
  runId: string,
  patch: Partial<{
    status: ResearchRunStatus;
    plan: ResearchPlan | null;
    planRevision: number;
    followupRound: number;
    progressSummary: string | null;
    sourcesRead: ResearchSourceRead[];
    modelCalls: number;
    tokensUsed: number;
    searchesUsed: number;
    executionMs: number;
    publicationId: string | null;
    errorMessage: string | null;
    executionStartedAt: string | null;
    completedAt: string | null;
  }>,
  now = new Date().toISOString(),
): Promise<void> {
  const sets: string[] = ["updated_at = ?"];
  const binds: unknown[] = [now];
  if (patch.status !== undefined) { sets.push("status = ?"); binds.push(patch.status); }
  if (patch.plan !== undefined) { sets.push("plan_json = ?"); binds.push(patch.plan ? JSON.stringify(patch.plan) : null); }
  if (patch.planRevision !== undefined) { sets.push("plan_revision = ?"); binds.push(patch.planRevision); }
  if (patch.followupRound !== undefined) { sets.push("followup_round = ?"); binds.push(patch.followupRound); }
  if (patch.progressSummary !== undefined) { sets.push("progress_summary = ?"); binds.push(patch.progressSummary?.slice(0, 1000) ?? null); }
  if (patch.sourcesRead !== undefined) { sets.push("sources_read_json = ?"); binds.push(JSON.stringify(patch.sourcesRead.slice(0, 100))); }
  if (patch.modelCalls !== undefined) { sets.push("model_calls = ?"); binds.push(patch.modelCalls); }
  if (patch.tokensUsed !== undefined) { sets.push("tokens_used = ?"); binds.push(patch.tokensUsed); }
  if (patch.searchesUsed !== undefined) { sets.push("searches_used = ?"); binds.push(patch.searchesUsed); }
  if (patch.executionMs !== undefined) { sets.push("execution_ms = ?"); binds.push(patch.executionMs); }
  if (patch.publicationId !== undefined) { sets.push("publication_id = ?"); binds.push(patch.publicationId); }
  if (patch.errorMessage !== undefined) { sets.push("error_message = ?"); binds.push(patch.errorMessage?.slice(0, 1000) ?? null); }
  if (patch.executionStartedAt !== undefined) { sets.push("execution_started_at = ?"); binds.push(patch.executionStartedAt); }
  if (patch.completedAt !== undefined) { sets.push("completed_at = ?"); binds.push(patch.completedAt); }
  binds.push(runId);
  // A delayed alarm or stale projection write must never reopen a terminal run.
  const active = patch.status === undefined ? "" : " AND status NOT IN ('completed', 'failed', 'cancelled')";
  await db.prepare(`UPDATE research_runs SET ${sets.join(", ")} WHERE run_id = ?${active}`).bind(...binds).run();
}

function safeUtf16Slice(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  let end = Math.max(0, maxUnits);
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

export function serializeStepDetail(detail: unknown, maxChars = 8000): string | null {
  if (detail === undefined) return null;
  const serialized = JSON.stringify(detail);
  if (serialized === undefined) return null;
  if (serialized.length <= maxChars) return serialized;
  return JSON.stringify({
    _truncated: true,
    preview: safeUtf16Slice(serialized, Math.max(0, maxChars - 64)),
  });
}

export async function appendResearchStep(
  db: D1Database,
  input: {
    runId: string;
    phase: ResearchStepPhase;
    stepType: ResearchStepType;
    summary: string;
    detail?: unknown;
  },
  now = new Date().toISOString(),
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO research_steps (run_id, seq, phase, step_type, summary, detail_json, created_at)
       VALUES (
         ?,
         (SELECT COALESCE(MAX(seq), 0) + 1 FROM research_steps WHERE run_id = ?),
         ?, ?, ?, ?, ?
       )
       RETURNING seq`,
    )
    .bind(
      input.runId,
      input.runId,
      input.phase,
      input.stepType,
      input.summary.slice(0, 500),
      serializeStepDetail(input.detail),
      now,
    )
    .first<{ seq: number }>();
  return Number(row?.seq ?? 1);
}

export async function getResearchRun(db: D1Database, runId: string): Promise<ResearchRunRecord | null> {
  const row = await db
    .prepare("SELECT * FROM research_runs WHERE run_id = ? LIMIT 1")
    .bind(runId)
    .first<RunRow>();
  return row ? rowToRun(row) : null;
}

export async function getResearchRunDetail(
  db: D1Database,
  runId: string,
  afterSeq = 0,
): Promise<{ run: ResearchRunRecord; steps: ResearchStepRecord[]; lastSeq: number } | null> {
  const [runRow, stepsRes] = await Promise.all([
    db.prepare("SELECT * FROM research_runs WHERE run_id = ? LIMIT 1").bind(runId).first<RunRow>(),
    db
      .prepare("SELECT * FROM research_steps WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 200")
      .bind(runId, Math.max(0, Math.trunc(afterSeq)))
      .all<StepRow>(),
  ]);
  if (!runRow) return null;
  const steps = stepsRes.results.map(rowToStep);
  const lastSeq = steps.at(-1)?.seq ?? Math.max(0, Math.trunc(afterSeq));
  return { run: rowToRun(runRow), steps, lastSeq };
}

export async function listResearchRuns(
  db: D1Database,
  filter: {
    skillId?: ResearchSkillId;
    ticker?: string;
    status?: ResearchRunStatus;
    includeAutomaticNews?: boolean;
    limit?: number;
  } = {},
): Promise<ResearchRunRecord[]> {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  // Even a list of monitored symbols can reveal holdings. Filter before applying the page limit.
  if (!filter.includeAutomaticNews) clauses.push("(skill_id <> 'news' OR trigger_mode <> 'auto')");
  if (filter.skillId) { clauses.push("skill_id = ?"); binds.push(filter.skillId); }
  if (filter.ticker) { clauses.push("ticker = ?"); binds.push(filter.ticker.trim().toUpperCase()); }
  if (filter.status) { clauses.push("status = ?"); binds.push(filter.status); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(100, Math.max(1, Math.trunc(filter.limit ?? 50)));
  binds.push(limit);
  const res = await db
    .prepare(`SELECT * FROM research_runs ${where} ORDER BY created_at DESC LIMIT ?`)
    .bind(...binds)
    .all<RunRow>();
  return res.results.map(rowToRun);
}

export async function findActiveRunBySubject(
  db: D1Database,
  subjectKey: string,
): Promise<ResearchRunRecord | null> {
  const row = await db
    .prepare(
      `SELECT * FROM research_runs
       WHERE subject_key = ? AND status IN ('planning', 'awaiting_plan_approval', 'running', 'writing')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(subjectKey)
    .first<RunRow>();
  return row ? rowToRun(row) : null;
}

export async function hasCompletedRunForFingerprint(
  db: D1Database,
  subjectKey: string,
  fingerprint: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM research_runs
       WHERE subject_key = ? AND source_fingerprint = ? AND status = 'completed' AND publication_id IS NOT NULL
       LIMIT 1`,
    )
    .bind(subjectKey, fingerprint)
    .first<{ ok: number }>();
  return Boolean(row);
}
