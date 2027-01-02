import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { RESEARCH_SKILL_IDS, type ResearchSkillId } from "../contract.ts";
import { RESEARCH_SKILLS, SKILL_ADAPTERS, SKILL_DEFAULTS, SKILL_SPECS } from "../skills/specs.ts";
import { publishMarkdownReport } from "../store/publications.ts";
import { readCompanyResearchMemory, recordCompanyResearchMemory } from "./memory.ts";

function loadMigratedD1(t: test.TestContext): { sql: DatabaseSync; db: D1Database } {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const files = readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    sql.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  const db = {
    prepare(query: string) {
      return {
        bind: (...args: SQLInputValue[]) => ({
          first: async () => sql.prepare(query).get(...args) ?? null,
          all: async () => ({ results: sql.prepare(query).all(...args) }),
          run: async () => sql.prepare(query).run(...args),
        }),
      };
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      sql.exec("BEGIN");
      try {
        for (const s of statements) await s.run();
        sql.exec("COMMIT");
      } catch (err) {
        try { sql.exec("ROLLBACK"); } catch { /* ignore */ }
        throw err;
      }
      return [];
    },
  } as unknown as D1Database;
  return { sql, db };
}

test("full D1 migration stack (0001..0110) enforces 5-skill single-active-run matrix, publication CAS, and append-only memory isolation", async t => {
  const { sql, db } = loadMigratedD1(t);

  // 1. Single active run partial unique indexes enforce exclusivity across all 5 skills.
  const subjects: Record<ResearchSkillId, string> = {
    business: "business:NVDA",
    earnings: "earnings:NVDA:0001045810-26-000010",
    expectations: "expectations:NVDA",
    valuation: "valuation:NVDA",
    news: "news:NVDA:fp_demo",
  };
  for (const skillId of RESEARCH_SKILL_IDS) {
    sql.prepare(
      `INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, base_publication_id, created_at, updated_at)
       VALUES (?, ?, 1, 'auto', ?, 'NVDA', 'obj', 'running', NULL, '2026-12-01', '2026-12-01')`,
    ).run(`run-${skillId}-1`, skillId, subjects[skillId]);

    assert.throws(
      () => {
        sql.prepare(
          `INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, base_publication_id, created_at, updated_at)
           VALUES (?, ?, 1, 'auto', ?, 'NVDA', 'obj', 'planning', NULL, '2026-12-01', '2026-12-01')`,
        ).run(`run-${skillId}-dup`, skillId, subjects[skillId]);
      },
      /UNIQUE constraint failed/,
      `expected duplicate active ${skillId} run to be rejected by SQLite partial unique index`,
    );
  }

  // 2. Publication CAS protects report skills against baseline drift and older data_as_of regressions.
  const files = new Map<string, string>();
  const r2 = {
    put: async (key: string, val: string) => { files.set(key, val); },
    get: async (key: string) => (files.has(key) ? { text: async () => files.get(key)! } : null),
  } as unknown as import("../../../operations.ts").AnalysisEnv["SEC_FILINGS"];
  const md = "# NVDA 研究报告\n\n" + "核心业绩与经营现金流核对明细。".repeat(30);

  for (const skillId of ["business", "earnings", "expectations"] as const) {
    const first = await publishMarkdownReport(
      { DB: db, SEC_FILINGS: r2 },
      {
        subjectKey: subjects[skillId],
        skillId,
        ticker: "NVDA",
        accessionNumber: skillId === "earnings" ? "0001045810-26-000010" : null,
        runId: `run-${skillId}-1`,
        rawMarkdown: md,
        dataAsOf: "2026-12-10",
        expectedCurrentPublicationId: null,
      },
    );
    assert.equal(first.ok, true, `${skillId} initial publication`);
    if (!first.ok) continue;

    const drifted = await publishMarkdownReport(
      { DB: db, SEC_FILINGS: r2 },
      {
        subjectKey: subjects[skillId],
        skillId,
        ticker: "NVDA",
        accessionNumber: skillId === "earnings" ? "0001045810-26-000010" : null,
        runId: `run-${skillId}-slow`,
        rawMarkdown: md + "\n\nDelayed",
        dataAsOf: "2026-12-12",
        expectedCurrentPublicationId: null,
      },
    );
    assert.equal(drifted.ok, false, `${skillId} baseline drift rejected`);

    const olderAsOf = await publishMarkdownReport(
      { DB: db, SEC_FILINGS: r2 },
      {
        subjectKey: subjects[skillId],
        skillId,
        ticker: "NVDA",
        accessionNumber: skillId === "earnings" ? "0001045810-26-000010" : null,
        runId: `run-${skillId}-old`,
        rawMarkdown: md + "\n\nOlder",
        dataAsOf: "2026-12-01",
        expectedCurrentPublicationId: first.publication.publicationId,
      },
    );
    assert.equal(olderAsOf.ok, false, `${skillId} older data_as_of rejected`);
  }

  // 3. Append-only research_memory_entries isolates eligible skills and rejects news/valuation pollution.
  await Promise.all(
    RESEARCH_SKILL_IDS.map((skillId) =>
      recordCompanyResearchMemory(db, {
        ticker: "NVDA",
        skillId,
        runId: `mem-${skillId}`,
        publicationId: `pub-${skillId}`,
        title: `Report ${skillId}`,
        dataAsOf: "2026-12-10",
        publishedAt: "2026-12-10T10:00:00Z",
      }),
    ),
  );
  const mem = await readCompanyResearchMemory(db, "NVDA", "2026-12-15");
  assert.ok(mem);
  assert.deepEqual(
    mem.recentRuns.map((r) => r.skillId).sort(),
    ["business", "earnings", "expectations"],
  );
});

test("unified SKILL_SPECS stays consistent across RESEARCH_SKILLS, SKILL_DEFAULTS, and SKILL_ADAPTERS", () => {
  for (const id of RESEARCH_SKILL_IDS) {
    assert.equal(SKILL_SPECS[id].id, id);
    assert.equal(RESEARCH_SKILLS[id], SKILL_SPECS[id].definition);
    assert.equal(SKILL_DEFAULTS[id], SKILL_SPECS[id].defaults);
    assert.equal(SKILL_ADAPTERS[id], SKILL_SPECS[id].adapter);
    assert.equal(SKILL_DEFAULTS[id].skillId, id);
    assert.equal(SKILL_ADAPTERS[id].id, id);
  }
});
