import type { TestContext } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { extractMarkdownMeta, type ResearchSkillId } from "../../agents/research/index.ts";
import type { AnalysisEnv } from "../../operations.ts";

/** Actual publication tables and a read-only R2 stand-in. No agents, queues or write bindings. */
export function publishedResearchFixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE pipeline_due (task TEXT);
    CREATE TABLE ai_tool_settings (tool TEXT);
    CREATE TABLE sec_cache (cache_key TEXT, payload TEXT, fetched_at TEXT);
    CREATE TABLE pipeline_versions (id TEXT, payload TEXT);
    CREATE TABLE sec_filings (ticker TEXT, form TEXT, filing_date TEXT, accession_number TEXT);
    CREATE TABLE user_agent_subscribers (user_sub TEXT, email TEXT, display_name TEXT, has_portfolio_access INTEGER, last_seen_at TEXT);
    CREATE TABLE app_profile_watchlist (profile_id TEXT, ticker TEXT, added_at TEXT);
    INSERT INTO user_agent_subscribers VALUES ('reader','reader@example.test','Reader',0,'2026-12-01');
    INSERT INTO app_profile_watchlist VALUES ('reader','ALPHA','2026-12-01');
  `);
  sql.exec(readFileSync(new URL("../../../migrations/0089_research_agent_v2.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0103_earnings_report_cards.sql", import.meta.url), "utf8"));
  const bodies = new Map<string, string>();
  function seed(skill: ResearchSkillId, ticker: string, version = 1) {
    const accession = skill === "earnings" ? "0000000001-26-000001" : null;
    const subject = [skill, ticker, accession].filter(Boolean).join(":");
    const id = `pub_${skill}_${ticker}_${version}`;
    const key = `reports/${id}.md`;
    const markdown = `# ${skill} ${ticker} v${version}\n\n已发布报告摘要。\n\n## 核心问题\n\n交付能否如期完成？\n\n## 核验依据\n\n${id} 的证据。`;
    const { title, summary, toc } = extractMarkdownMeta(markdown);
    const date = `2026-12-0${version}`;
    bodies.set(key, markdown);
    sql.prepare(`INSERT INTO research_publications (publication_id,subject_key,skill_id,ticker,accession_number,version_number,
      run_id,title,summary,toc_json,body_r2_key,content_sha256,data_as_of,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, subject, skill, ticker, accession, version, "run_" + id, title, summary, JSON.stringify(toc), key, "hash", date, date);
    sql.prepare(`INSERT OR REPLACE INTO research_current_publications
      (subject_key,skill_id,ticker,accession_number,publication_id,version_number,published_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(subject, skill, ticker, accession, id, version, date, date);
    return id;
  }
  const prior = seed("expectations", "ALPHA");
  const current = seed("expectations", "ALPHA", 2);
  const business = seed("business", "ALPHA");
  seed("earnings", "ALPHA");
  seed("expectations", "BRAVO.A");
  sql.exec("PRAGMA query_only = ON");
  const queries: string[] = [];
  const db = {
    prepare(query: string) {
      queries.push(query);
      return {
        bind: (...args: SQLInputValue[]) => ({
          first: async () => sql.prepare(query).get(...args) ?? null,
          all: async () => ({ results: sql.prepare(query).all(...args) }),
        }),
      };
    },
    batch: (statements: D1PreparedStatement[]) => Promise.all(statements.map(s => s.all())),
  } as unknown as D1Database;
  const env = {
    DB: db,
    SEC_FILINGS: {
      async get(key: string) {
        const body = bodies.get(key);
        return body == null ? null : { text: async () => body };
      },
    },
    PUBLIC_READ_LIMIT: { limit: async () => ({ success: true }) },
  } as unknown as AnalysisEnv;
  return { env, db, bodies, queries, prior, current, business };
}
