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
});
