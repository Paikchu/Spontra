import { initializeRequestMeter } from "../../../ai/pi/request-budget.ts";
import { ensureInquiryLinks } from "./inquiry.ts";
import { ensureInvestmentTheses } from "./investment-thesis.ts";
import { ensureReviews } from "./macro-review.ts";
import { ensureNewsImpacts } from "./news-analysis.ts";
import { createNewsTables } from "./news-briefing.ts";
import { ensureScheduledTasks } from "./scheduled/store.ts";
import { ensureActiveTurnTables } from "./turn-policy.ts";

export function ensureUserAgentTables(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS user_thread_meta (
    k INTEGER PRIMARY KEY CHECK (k = 1),
    user_sub TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    has_portfolio_access INTEGER NOT NULL DEFAULT 0,
    watchlist_json TEXT NOT NULL DEFAULT '[]',
    last_seq INTEGER NOT NULL DEFAULT 0,
    active_operation_id TEXT,
    last_portfolio_hash TEXT,
    updated_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_thread_items (
    seq INTEGER PRIMARY KEY,
    item_id TEXT NOT NULL UNIQUE,
    client_message_id TEXT,
    role TEXT NOT NULL,
    origin TEXT NOT NULL,
    status TEXT NOT NULL,
    bubbles_json TEXT NOT NULL,
    cards_json TEXT NOT NULL,
    tool_steps_json TEXT NOT NULL,
    attachments_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reply_to_json TEXT
  )`);
  const threadColumns = sql.exec<{ name: string }>("PRAGMA table_info(user_thread_items)").toArray();
  if (!threadColumns.some((column) => column.name === "reply_to_json")) {
    sql.exec("ALTER TABLE user_thread_items ADD COLUMN reply_to_json TEXT");
  }
  sql.exec("CREATE INDEX IF NOT EXISTS user_thread_items_client_idx ON user_thread_items(client_message_id)");
  sql.exec(`CREATE TABLE IF NOT EXISTS user_briefings (
    briefing_id TEXT PRIMARY KEY,
    event_key TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    ticker TEXT,
    target_json TEXT NOT NULL,
    thread_item_id TEXT,
    read_at TEXT,
    dismissed_at TEXT,
    created_at TEXT NOT NULL
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS user_briefings_created_idx ON user_briefings(created_at DESC)");
  sql.exec(`CREATE TABLE IF NOT EXISTS user_news_stories (
    event_key TEXT PRIMARY KEY REFERENCES user_briefings(event_key) ON DELETE CASCADE,
    headline TEXT NOT NULL, correction INTEGER NOT NULL, subject TEXT, milestone TEXT
  )`);
  createNewsTables(sql);
  ensureNewsImpacts(sql);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_risk_guardrails (
    rule_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    ticker TEXT,
    label TEXT NOT NULL,
    threshold REAL NOT NULL,
    unit TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_state TEXT NOT NULL DEFAULT 'ok',
    last_observed_value REAL,
    last_triggered_at TEXT,
    updated_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_event_cooldowns (
    event_key TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    last_fired_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_digest_buffer (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    detector TEXT NOT NULL,
    severity TEXT NOT NULL,
    ticker TEXT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL,
    flushed_at TEXT
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS user_schedule_registry (
    schedule_key TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL,
    next_run_utc TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  ensureInvestmentTheses(sql);
  ensureScheduledTasks(sql);
  ensureInquiryLinks(sql);
  ensureReviews(sql);
  ensureActiveTurnTables(sql);
  initializeRequestMeter(sql);
}
