import { initializeRequestMeter } from "../../../ai/pi/request-budget.ts";
import type { ResearchPlan, ResearchRunStatus } from "../contract.ts";
import type { ResearchJournal } from "../tools/host.ts";

import { parseJson } from "../../../foundation/storage/d1-support.ts";
export { parseJson };

export type StateRow = {
  k: number;
  run_id: string;
  spec_json: string;
  skill_json: string;
  status: ResearchRunStatus;
  plan_json: string | null;
  plan_revision: number;
  followup_round: number;
  progress_summary: string | null;
  sources_json: string;
  web_state_json: string;
  reading_json: string | null;
  guardrail_json: string | null;
  data_as_of: string;
  session_id: string | null;
  conversation_id: string | null;
  operation_id: string | null;
  model_calls: number;
  tokens_used: number;
  searches_used: number;
  execution_started_at: number | null;
  stopped: number;
  updated_at: number;
};

export type ResearchLiveState = {
  runId: string;
  status: ResearchRunStatus;
  progressSummary: string | null;
  modelCalls: number;
  tokensUsed: number;
  searchesUsed: number;
  planRevision: number;
  followupRound: number;
  planDoneCount: number;
  planTotalCount: number;
  compactions: number;
  updatedAt: string;
};

export function peekResearchState(sql: SqlStorage): StateRow | undefined {
  if (!sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_state'").toArray().length) {
    return undefined;
  }
  return sql.exec<StateRow>("SELECT * FROM research_state WHERE k = 1").toArray()[0];
}

export function ensureResearchTables(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS research_state (
    k INTEGER PRIMARY KEY CHECK (k = 1),
    run_id TEXT NOT NULL,
    spec_json TEXT NOT NULL,
    skill_json TEXT NOT NULL,
    status TEXT NOT NULL,
    plan_json TEXT,
    plan_revision INTEGER NOT NULL DEFAULT 0,
    followup_round INTEGER NOT NULL DEFAULT 0,
    progress_summary TEXT,
    sources_json TEXT NOT NULL DEFAULT '[]',
    web_state_json TEXT NOT NULL,
    reading_json TEXT,
    guardrail_json TEXT,
    data_as_of TEXT NOT NULL,
    session_id TEXT,
    conversation_id TEXT,
    operation_id TEXT,
    model_calls INTEGER NOT NULL DEFAULT 0,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    searches_used INTEGER NOT NULL DEFAULT 0,
    execution_started_at INTEGER,
    stopped INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);
  initializeRequestMeter(sql);
}

export function readResearchState(sql: SqlStorage): StateRow | undefined {
  return sql.exec<StateRow>("SELECT * FROM research_state WHERE k = 1").toArray()[0];
}

export function createSkillJournal(sql: SqlStorage): ResearchJournal {
  sql.exec("CREATE TABLE IF NOT EXISTS research_journal (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const get = (key: string) =>
    sql.exec<{ value: string }>("SELECT value FROM research_journal WHERE key = ?", key).toArray()[0]?.value ?? null;
  return {
    get,
    putOnce(key, value) {
      sql.exec("INSERT INTO research_journal (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING", key, value);
      return get(key)!;
    },
  };
}

export function buildLiveState(
  row: StateRow,
  extra: Partial<Pick<ResearchLiveState, "status" | "progressSummary" | "compactions">> = {},
): ResearchLiveState {
  const plan = parseJson<ResearchPlan | null>(row.plan_json, null);
  const items = plan?.items ?? [];
  const planDoneCount = items.filter((item) => item.status === "done" || item.status === "skipped").length;
  return {
    runId: row.run_id,
    status: extra.status ?? row.status,
    progressSummary: extra.progressSummary !== undefined ? extra.progressSummary : row.progress_summary,
    modelCalls: row.model_calls,
    tokensUsed: row.tokens_used,
    searchesUsed: row.searches_used,
    planRevision: row.plan_revision,
    followupRound: row.followup_round,
    planDoneCount,
    planTotalCount: items.length,
    compactions: extra.compactions ?? 0,
    updatedAt: new Date(row.updated_at || Date.now()).toISOString(),
  };
}

export function syncLiveState(
  agent: { setState?: (state: ResearchLiveState) => void },
  row: StateRow | undefined,
  extra: Partial<Pick<ResearchLiveState, "status" | "progressSummary" | "compactions">> = {},
): void {
  if (!row || typeof agent.setState !== "function") return;
  try {
    agent.setState(buildLiveState(row, extra));
  } catch {
    /* Live WebSocket state sync must never interrupt durable execution. */
  }
}
