import { WORKSPACE_IN } from "../../../ai/computer/contract.ts";
import { initializeRequestMeter } from "../../../ai/pi/request-budget.ts";
import {
  emptySdkWebCounters,
  type SdkWebCounters,
  type SdkWebHitMeta,
  type StoredSdkWebPage,
} from "../../../ai/pi/web-sources.ts";
import type { ResearchPlan, ResearchRunStatus } from "../contract.ts";
import type { ResearchJournal, ResearchWebSnapshot } from "../skills/types.ts";
import { ensureInputFilesTable, type PriorFilingManifestEntry } from "../tools/input-mount.ts";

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
  last_model_error?: string | null;
  yield_repairs?: number;
  updated_at: number;
};

export type RunControlRow = Pick<
  StateRow,
  | "run_id"
  | "status"
  | "stopped"
  | "session_id"
  | "conversation_id"
  | "operation_id"
  | "model_calls"
  | "tokens_used"
  | "searches_used"
  | "execution_started_at"
  | "last_model_error"
  | "yield_repairs"
  | "guardrail_json"
  | "updated_at"
>;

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
    last_model_error TEXT,
    yield_repairs INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);
  for (const ddl of [
    "ALTER TABLE research_state ADD COLUMN last_model_error TEXT",
    "ALTER TABLE research_state ADD COLUMN yield_repairs INTEGER NOT NULL DEFAULT 0",
  ]) {
    try {
      sql.exec(ddl);
    } catch {
      // Column already exists on migrated Durable Objects.
    }
  }
  sql.exec(`CREATE TABLE IF NOT EXISTS research_review_accounting (
    accounting_key TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS research_web_pages (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    final_url TEXT NOT NULL,
    title TEXT NOT NULL,
    published_at TEXT,
    sha256 TEXT NOT NULL,
    r2_key TEXT,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS research_web_pages_url_idx ON research_web_pages(url)");
  ensureInputFilesTable(sql);
  initializeRequestMeter(sql);
}

export function applyReviewAccountingOnce(opts: {
  sql: SqlStorage;
  transactionSync?: <T>(fn: () => T) => T;
  accountingKey: string;
  requests: number;
  tokens: number;
  progressSummary: string;
  now?: number;
}): { applied: boolean; modelCalls: number; tokensUsed: number } {
  const ts = opts.now ?? Date.now();
  const run = () => {
    opts.sql.exec(`CREATE TABLE IF NOT EXISTS research_review_accounting (
      accounting_key TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )`);
    const inserted = opts.sql
      .exec<{ accounting_key: string }>(
        "INSERT OR IGNORE INTO research_review_accounting (accounting_key, applied_at) VALUES (?, ?) RETURNING accounting_key",
        opts.accountingKey,
        ts,
      )
      .toArray();
    const applied = inserted.length > 0;
    if (applied) {
      opts.sql.exec(
        "UPDATE research_state SET model_calls = model_calls + ?, tokens_used = tokens_used + ?, progress_summary = ?, updated_at = ? WHERE k = 1",
        opts.requests,
        opts.tokens,
        opts.progressSummary,
        ts,
      );
    }
    const totals = opts.sql
      .exec<{ model_calls: number; tokens_used: number }>("SELECT model_calls, tokens_used FROM research_state WHERE k = 1")
      .toArray()[0];
    return {
      applied,
      modelCalls: Number(totals?.model_calls ?? 0),
      tokensUsed: Number(totals?.tokens_used ?? 0),
    };
  };
  return opts.transactionSync ? opts.transactionSync(run) : run();
}

export function readResearchState(sql: SqlStorage): StateRow | undefined {
  return sql.exec<StateRow>("SELECT * FROM research_state WHERE k = 1").toArray()[0];
}

export function readRunControl(sql: SqlStorage): RunControlRow | undefined {
  try {
    return sql
      .exec<RunControlRow>(
        `SELECT run_id, status, stopped, session_id, conversation_id, operation_id,
                model_calls, tokens_used, searches_used, execution_started_at,
                last_model_error, yield_repairs, guardrail_json, updated_at
         FROM research_state WHERE k = 1`,
      )
      .toArray()[0];
  } catch {
    return readResearchState(sql);
  }
}

export function upsertResearchWebPage(sql: SqlStorage, page: StoredSdkWebPage): void {
  sql.exec(
    `INSERT OR REPLACE INTO research_web_pages
     (id, url, final_url, title, published_at, sha256, r2_key, text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    page.id,
    page.url,
    page.finalUrl,
    page.title,
    page.publishedAt,
    page.sha256,
    page.r2Key,
    page.text,
    page.createdAt,
  );
}

export function findResearchWebPageByUrl(sql: SqlStorage, url: string): StoredSdkWebPage | null {
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_web_pages'").toArray().length > 0;
  if (!exists) return null;
  const row = sql
    .exec<{
      id: string;
      url: string;
      final_url: string;
      title: string;
      published_at: string | null;
      sha256: string;
      r2_key: string | null;
      text: string;
      created_at: number;
    }>(
      `SELECT id, url, final_url, title, published_at, sha256, r2_key, text, created_at
       FROM research_web_pages WHERE url = ? OR final_url = ? LIMIT 1`,
      url,
      url,
    )
    .toArray()[0];
  if (!row) return null;
  return {
    id: row.id,
    url: row.url,
    finalUrl: row.final_url,
    title: row.title,
    publishedAt: row.published_at,
    sha256: row.sha256,
    r2Key: row.r2_key,
    text: row.text,
    createdAt: Number(row.created_at) || 0,
  };
}

export function listResearchWebPages(sql: SqlStorage): StoredSdkWebPage[] {
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_web_pages'").toArray().length > 0;
  if (!exists) return [];
  return sql
    .exec<{
      id: string;
      url: string;
      final_url: string;
      title: string;
      published_at: string | null;
      sha256: string;
      r2_key: string | null;
      text: string;
      created_at: number;
    }>("SELECT id, url, final_url, title, published_at, sha256, r2_key, text, created_at FROM research_web_pages ORDER BY created_at ASC")
    .toArray()
    .map((row) => ({
      id: row.id,
      url: row.url,
      finalUrl: row.final_url,
      title: row.title,
      publishedAt: row.published_at,
      sha256: row.sha256,
      r2Key: row.r2_key,
      text: row.text,
      createdAt: Number(row.created_at) || 0,
    }));
}

export function readSdkWebCounters(sql: SqlStorage): SdkWebCounters {
  const raw = sql.exec<{ web_state_json: string }>("SELECT web_state_json FROM research_state WHERE k = 1").toArray()[0]?.web_state_json;
  const parsed = parseJson<Partial<SdkWebCounters> & { used?: { searches?: number; webReads?: number } }>(raw, {});
  const hitMeta: Record<string, SdkWebHitMeta> = {};
  if (parsed.hitMeta && typeof parsed.hitMeta === "object" && !Array.isArray(parsed.hitMeta)) {
    for (const [k, v] of Object.entries(parsed.hitMeta)) {
      if (v && typeof v === "object") {
        hitMeta[k] = {
          ...(typeof v.title === "string" ? { title: v.title } : {}),
          publishedAt: typeof v.publishedAt === "string" ? v.publishedAt : null,
        };
      }
    }
  }
  return {
    searches: typeof parsed.searches === "number" ? parsed.searches : Number(parsed.used?.searches ?? 0),
    searchAttempts: typeof parsed.searchAttempts === "number" ? parsed.searchAttempts : Number(parsed.used?.searches ?? 0),
    webReads: typeof parsed.webReads === "number" ? parsed.webReads : Number(parsed.used?.webReads ?? 0),
    readAttempts: typeof parsed.readAttempts === "number" ? parsed.readAttempts : Number(parsed.used?.webReads ?? 0),
    rejectedUrls: Array.isArray(parsed.rejectedUrls) ? parsed.rejectedUrls.filter((u): u is string => typeof u === "string") : [],
    hitMeta,
  };
}

export function saveSdkWebCounters(sql: SqlStorage, next: SdkWebCounters): void {
  sql.exec(
    "UPDATE research_state SET web_state_json = ?, searches_used = ?, updated_at = ? WHERE k = 1",
    JSON.stringify({
      ...emptySdkWebCounters(),
      ...next,
      used: { searches: next.searches, webReads: next.webReads },
    }),
    next.searches,
    Date.now(),
  );
}

export function readVerifiedWebState(sql: SqlStorage): ResearchWebSnapshot {
  const counters = readSdkWebCounters(sql);
  const pages = listResearchWebPages(sql);
  return {
    used: {
      searches: counters.searches,
      webReads: Math.max(counters.webReads, pages.length),
    },
    pages,
  };
}

export function appendSteeringInstruction(prior: string[], next: string, maxItems = 12): string[] {
  const cleaned = next.trim();
  if (!cleaned) return prior;
  return [...prior, cleaned].slice(-maxItems);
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

export function claimPriorFilingReadStep(
  journal: ResearchJournal,
  runId: string,
  path: string,
): string | null {
  const prefix = `${WORKSPACE_IN}/prior-filings/`;
  if (!path.startsWith(prefix)) return null;
  const fileName = path.slice(prefix.length).replace(/^\/+|\/+$/g, "");
  if (!fileName) return null;
  const key = `step-prior-filing:${runId}:${fileName}`;
  if (journal.get(key) !== null) return null;
  journal.putOnce(key, "1");
  return fileName;
}

export function listReadPriorFilings(
  journal: ResearchJournal,
  runId: string,
  priorFilings: ReadonlyArray<PriorFilingManifestEntry>,
): PriorFilingManifestEntry[] {
  return priorFilings.filter((entry) => journal.get(`step-prior-filing:${runId}:${entry.fileName}`) !== null);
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
