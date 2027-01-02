import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import { readCompanyResearchMemory, recordCompanyResearchMemory } from "./memory.ts";

function makeCacheD1() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, fetched_at TEXT NOT NULL)");
  const db = {
    prepare(query: string) {
      return {
        bind: (...args: SQLInputValue[]) => ({
          first: async () => sql.prepare(query).get(...args) ?? null,
          run: async () => sql.prepare(query).run(...args),
        }),
      };
    },
  } as unknown as D1Database;
  return { db, sql };
}

describe("company cross-run research memory", () => {
  it("merges eligible runs, deduplicates, enforces caps, and filters future entries by asOf", async () => {
    const { db, sql } = makeCacheD1();
    try {
      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "business",
        runId: "r1",
        publicationId: "p1",
        title: "业务初研",
        dataAsOf: "2026-10-01",
        publishedAt: "2026-10-01T12:00:00Z",
        plan: {
          summary: "s",
          businessLines: [{ line: "核心软件", industry: "software", models: ["subscription"] }],
          items: [{ id: "q1", goal: "g", status: "done", findings: [], openQuestions: ["大客户续约率"], sources: [] }],
        },
        sourcesRead: Array.from({ length: 25 }, (_, i) => ({
          title: `Source ${i}`,
          sourceType: "web" as const,
          url: `https://example.org/s${i}`,
          readAt: "2026-10-01T00:00:00Z",
        })),
      });

      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "earnings",
        runId: "r2",
        publicationId: "p2",
        title: "三季报分析",
        dataAsOf: "2026-11-15",
        publishedAt: "2026-11-15T12:00:00Z",
        sourcesRead: [
          { title: "Source 24 updated", sourceType: "web", url: "https://example.org/s24", readAt: "2026-11-15T00:00:00Z" },
        ],
        plan: {
          summary: "s2",
          items: [{ id: "q1", goal: "g", status: "done", findings: [], openQuestions: ["大客户续约率", "毛利率趋势"], sources: [] }],
        },
      });

      // News and valuation must never pollute public company memory.
      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "news",
        runId: "r-news",
        publicationId: "p-news",
        title: "news",
        dataAsOf: "2026-11-20",
        publishedAt: "2026-11-20T12:00:00Z",
      });

      const full = await readCompanyResearchMemory(db, "DEMO", "2026-12-01");
      assert.ok(full);
      assert.equal(full.verifiedSources.length, 20);
      assert.equal(full.verifiedSources.filter((s) => s.url === "https://example.org/s24").length, 1);
      assert.equal(full.openQuestions.length, 2);
      assert.deepEqual(full.recentRuns.map((r) => r.runId), ["r1", "r2"]);

      // Earlier cutoff must exclude future runs, sources, and questions.
      const past = await readCompanyResearchMemory(db, "DEMO", "2026-10-15");
      assert.ok(past);
      assert.deepEqual(past.recentRuns.map((r) => r.runId), ["r1"]);
      assert.equal(past.openQuestions.length, 1);
      assert.equal(past.openQuestions[0]?.question, "大客户续约率");
      assert.equal(past.businessLines.length, 1);

      // Cutoff before any run returns null without leaking businessLines.
      assert.equal(await readCompanyResearchMemory(db, "DEMO", "2026-09-01"), null);
    } finally {
      sql.close();
    }
  });

  it("suppresses future businessLines snapshots while preserving earlier runs", async () => {
    const { db, sql } = makeCacheD1();
    try {
      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "business",
        runId: "r-old",
        publicationId: "p-old",
        title: "早期业务初研",
        dataAsOf: "2026-06-01",
        publishedAt: "2026-06-01T12:00:00Z",
        plan: {
          summary: "old",
          businessLines: [{ line: "LineA", industry: "software", models: ["subscription"] }],
          items: [],
        },
      });
      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "business",
        runId: "r-new",
        publicationId: "p-new",
        title: "后期业务更新",
        dataAsOf: "2026-11-01",
        publishedAt: "2026-11-01T12:00:00Z",
        plan: {
          summary: "new",
          businessLines: [
            { line: "LineA", industry: "software", models: ["subscription"] },
            { line: "LineB_Future", industry: "semiconductor", models: ["hardware"] },
          ],
          items: [],
        },
      });

      const mid = await readCompanyResearchMemory(db, "DEMO", "2026-08-01");
      assert.ok(mid);
      assert.deepEqual(mid.recentRuns.map((r) => r.runId), ["r-old"]);
      assert.deepEqual(mid.businessLines, []);
      assert.equal(mid.businessLinesAsOf, undefined);

      const latest = await readCompanyResearchMemory(db, "DEMO", "2026-12-01");
      assert.ok(latest);
      assert.equal(latest.businessLines.length, 2);
      assert.equal(latest.businessLinesAsOf, "2026-11-01");
    } finally {
      sql.close();
    }
  });

  it("preserves authentic content dates when watchSignals or sources are updated later", async () => {
    const { db, sql } = makeCacheD1();
    try {
      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "business",
        runId: "r-oct",
        publicationId: "p-oct",
        title: "十月业务报告",
        dataAsOf: "2026-10-01",
        publishedAt: "2026-10-01T12:00:00Z",
        sourcesRead: [{ title: "十月官网定价", sourceType: "web", url: "https://example.org/pricing", readAt: "2026-10-01T00:00:00Z" }],
        valuationDrivers: {
          ticker: "DEMO",
          asOf: "2026-10-01",
          drivers: [
            {
              line: "核心软件",
              variable: "growth",
              hypothesis: "大客户扩张",
              indicator: "十月披露的试点客户数",
              reviewAt: "2026 Q4",
              direction: "up",
              sourceIds: ["d1"],
              evidence: "十月原文",
            },
          ],
        } as never,
      });

      await recordCompanyResearchMemory(db, {
        ticker: "DEMO",
        skillId: "business",
        runId: "r-dec",
        publicationId: "p-dec",
        title: "十二月业务更新",
        dataAsOf: "2026-12-01",
        publishedAt: "2026-12-01T12:00:00Z",
        sourcesRead: [{ title: "十二月新定价页", sourceType: "web", url: "https://example.org/pricing", readAt: "2026-12-01T00:00:00Z" }],
        valuationDrivers: {
          ticker: "DEMO",
          asOf: "2026-12-01",
          drivers: [
            {
              line: "核心软件",
              variable: "growth",
              hypothesis: "大客户扩张",
              indicator: "十二月才披露的年度续费指标",
              reviewAt: "2027 Q2",
              direction: "up",
              sourceIds: ["d2"],
              evidence: "十二月原文",
            },
          ],
        } as never,
      });

      const oct = await readCompanyResearchMemory(db, "DEMO", "2026-10-15");
      assert.ok(oct);
      assert.equal(oct.watchSignals.length, 1);
      assert.equal(oct.watchSignals[0]?.indicator, "十月披露的试点客户数");
      assert.equal(oct.watchSignals[0]?.reviewAt, "2026 Q4");
      assert.equal(oct.watchSignals[0]?.dataAsOf, "2026-10-01");
      assert.equal(oct.verifiedSources.length, 1);
      assert.equal(oct.verifiedSources[0]?.title, "十月官网定价");

      const dec = await readCompanyResearchMemory(db, "DEMO", "2026-12-15");
      assert.ok(dec);
      assert.equal(dec.watchSignals.length, 1);
      assert.equal(dec.watchSignals[0]?.indicator, "十二月才披露的年度续费指标");
      assert.equal(dec.watchSignals[0]?.reviewAt, "2027 Q2");
      assert.equal(dec.watchSignals[0]?.dataAsOf, "2026-12-01");
      assert.equal(dec.verifiedSources.length, 1);
      assert.equal(dec.verifiedSources[0]?.title, "十二月新定价页");
    } finally {
      sql.close();
    }
  });

  it("never uses knowledge published after the cutoff, even with an earlier data date", async () => {
    const { db, sql } = makeCacheD1();
    try {
      const base = {
        ticker: "DEMO", skillId: "business" as const,
        plan: { summary: "s", items: [], businessLines: [{ line: "Original", industry: "software" as const, models: ["subscription" as const] }] },
      };
      await recordCompanyResearchMemory(db, {
        ...base, runId: "old", publicationId: "p-old", title: "Known",
        dataAsOf: "2026-12-02", publishedAt: "2026-12-02T10:00:00Z",
        sourcesRead: [{ title: "Known source", sourceType: "web", url: "https://example.org/known", readAt: "2026-12-02T09:00:00Z" }],
      });
      await recordCompanyResearchMemory(db, {
        ...base, runId: "late", publicationId: "p-late", title: "Future conclusion",
        dataAsOf: "2026-12-02", publishedAt: "2026-12-29T10:00:00Z",
        plan: {
          summary: "late",
          businessLines: [{ line: "Future line", industry: "software", models: ["subscription"] }],
          items: [{ id: "q", goal: "g", status: "done", findings: [], openQuestions: ["Future question"], sources: [] }],
        },
        sourcesRead: [{ title: "Future source", sourceType: "web", url: "https://example.org/future", readAt: "2026-12-29T09:00:00Z" }],
        valuationDrivers: { drivers: [{ variable: "growth", hypothesis: "Future hypothesis", indicator: "May", reviewAt: "2027 Q1" }] } as never,
      });
      const past = await readCompanyResearchMemory(db, "DEMO", "2026-12-03");
      assert.ok(past);
      assert.deepEqual(past.recentRuns.map(r => r.runId), ["old"]);
      assert.deepEqual(past.verifiedSources.map(r => r.title), ["Known source"]);
      assert.deepEqual(past.businessLines, []);
      assert.deepEqual(past.openQuestions, []);
      assert.deepEqual(past.watchSignals, []);
      assert.deepEqual((await readCompanyResearchMemory(db, "DEMO", "2026-12-29T09:59:59Z"))?.recentRuns.map(r => r.runId), ["old"]);
      const now = await readCompanyResearchMemory(db, "DEMO", "2026-12-29T10:00:00Z");
      assert.ok(now);
      assert.equal(now.businessLines[0]?.line, "Future line");
      assert.equal(now.openQuestions[0]?.question, "Future question");
      assert.equal(now.watchSignals[0]?.hypothesis, "Future hypothesis");
      assert.equal(now.recentRuns.length, 2);
    } finally { sql.close(); }
  });

  it("treats legacy entries without provenance as known only at the snapshot time", async () => {
    const { db, sql } = makeCacheD1();
    try {
      const updatedAt = "2026-12-29T10:00:00Z";
      const raw = {
        version: 1, ticker: "DEMO", updatedAt,
        businessLines: [{ line: "Legacy", industry: "software", models: ["subscription"] }],
        businessLinesAsOf: "2026-12-01",
        verifiedSources: [{ title: "Legacy source", sourceType: "web", dataAsOf: "2026-12-01" }],
        openQuestions: [{ question: "Legacy question", skillId: "business", dataAsOf: "2026-12-01" }],
        watchSignals: [],
        recentRuns: [{ runId: "legacy", publicationId: "p", skillId: "business", title: "Legacy", dataAsOf: "2026-12-01", publishedAt: updatedAt }],
      };
      sql.prepare("INSERT INTO sec_cache VALUES (?, ?, ?)").run("research:memory:v1:DEMO", JSON.stringify(raw), updatedAt);
      assert.equal(await readCompanyResearchMemory(db, "DEMO", "2026-12-03"), null);
      const now = await readCompanyResearchMemory(db, "DEMO", updatedAt);
      assert.equal(now?.verifiedSources.length, 1);
      assert.equal(now?.businessLines.length, 1);
    } finally { sql.close(); }
  });

  it("degrades gracefully when DB is missing or sec_cache does not exist", async () => {
    assert.equal(await readCompanyResearchMemory(undefined, "DEMO", "2026-12-01"), null);
    const brokenDb = {
      prepare: () => ({ bind: () => ({ first: async () => { throw new Error("no such table"); }, run: async () => { throw new Error("no such table"); } }) }),
    } as unknown as D1Database;
    assert.equal(await readCompanyResearchMemory(brokenDb, "DEMO", "2026-12-01"), null);
    await recordCompanyResearchMemory(brokenDb, {
      ticker: "DEMO",
      skillId: "business",
      runId: "r1",
      publicationId: "p1",
      title: "t",
      dataAsOf: "2026-12-01",
    });
  });

  it("uses append-only research_memory_entries without clobbering concurrent runs and reconstructs historical businessLines", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = new DatabaseSync(":memory:");
    try {
      sql.exec("CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, fetched_at TEXT NOT NULL)");
      sql.exec(readFileSync("migrations/0089_research_agent_v2.sql", "utf8").split("-- Drop retired")[0]!);
      sql.exec(readFileSync("migrations/0110_research_concurrency_and_memory.sql", "utf8"));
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
      } as unknown as D1Database;

      // Seed a legacy sec_cache entry plus two concurrent append-only runs.
      const legacy = {
        version: 1,
        ticker: "DEMO",
        updatedAt: "2026-05-01T10:00:00Z",
        businessLines: [],
        verifiedSources: [{ title: "Legacy May Doc", sourceType: "web", dataAsOf: "2026-05-01", knownAt: "2026-05-01T10:00:00Z" }],
        openQuestions: [],
        watchSignals: [],
        recentRuns: [],
      };
      sql.prepare("INSERT INTO sec_cache VALUES (?, ?, ?)").run("research:memory:v1:DEMO", JSON.stringify(legacy), legacy.updatedAt);

      await Promise.all([
        recordCompanyResearchMemory(db, {
          ticker: "DEMO",
          skillId: "business",
          runId: "r-jun",
          publicationId: "p-jun",
          title: "六月业务报告",
          dataAsOf: "2026-06-01",
          publishedAt: "2026-06-01T12:00:00Z",
          plan: {
            summary: "jun",
            businessLines: [{ line: "JuneLine", industry: "software", models: ["subscription"] }],
            items: [{ id: "q1", goal: "g", status: "done", findings: [], openQuestions: ["六月待查问题"], sources: [] }],
          },
          sourcesRead: [{ title: "June Pricing", sourceType: "web", url: "https://example.org/jun", readAt: "2026-06-01T00:00:00Z" }],
        }),
        recordCompanyResearchMemory(db, {
          ticker: "DEMO",
          skillId: "business",
          runId: "r-nov",
          publicationId: "p-nov",
          title: "十一月业务报告",
          dataAsOf: "2026-11-01",
          publishedAt: "2026-11-01T12:00:00Z",
          plan: {
            summary: "nov",
            businessLines: [
              { line: "JuneLine", industry: "software", models: ["subscription"] },
              { line: "NovHardware", industry: "semiconductor", models: ["hardware"] },
            ],
            items: [{ id: "q1", goal: "g", status: "done", findings: [], openQuestions: ["十一月待查问题"], sources: [] }],
          },
        }),
      ]);

      // Both append-only rows exist independently.
      const count = sql.prepare("SELECT COUNT(*) AS n FROM research_memory_entries WHERE ticker = 'DEMO'").get()?.n;
      assert.equal(count, 2);

      // Historical cutoff at August reconstructs June's businessLines + merges legacy sec_cache source, hiding November.
      const aug = await readCompanyResearchMemory(db, "DEMO", "2026-08-01");
      assert.ok(aug);
      assert.deepEqual(aug.businessLines.map((b) => b.line), ["JuneLine"]);
      assert.equal(aug.businessLinesAsOf, "2026-06-01");
      assert.deepEqual(aug.recentRuns.map((r) => r.runId), ["r-jun"]);
      assert.ok(aug.verifiedSources.some((s) => s.title === "Legacy May Doc"));
      assert.ok(aug.verifiedSources.some((s) => s.title === "June Pricing"));

      // December cutoff sees November's updated businessLines and both runs.
      const dec = await readCompanyResearchMemory(db, "DEMO", "2026-12-01");
      assert.ok(dec);
      assert.deepEqual(dec.businessLines.map((b) => b.line), ["JuneLine", "NovHardware"]);
      assert.deepEqual(dec.recentRuns.map((r) => r.runId), ["r-jun", "r-nov"]);
    } finally {
      sql.close();
    }
  });
});
