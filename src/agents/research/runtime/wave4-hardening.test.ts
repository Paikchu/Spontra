import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  initializeRequestMeter,
  readMeterStatus,
  reserveRequest,
} from "../../../ai/pi/request-budget.ts";
import {
  createDeepSeekWebFetchSource,
  emptySdkWebCounters,
  type SdkWebCounters,
  type StoredSdkWebPage,
} from "../../../ai/pi/web-sources.ts";
import { WebSearchService } from "../../../ai/web-search/service.ts";
import type { D1R2SearchStore, StoredResult } from "../../../ai/web-search/store.ts";
import type { SearchProvider } from "../../../ai/web-search/types.ts";
import { createResearchGuardrailsExtension } from "../extensions/guardrails.ts";
import { resolveBeforeRequestSteer } from "./skill-adapters.ts";
import { ensureResearchTables, saveSdkWebCounters, type StateRow } from "./state-store.ts";
import { buildBusinessReviewBatch, computeDocHashes, reviewHash, reviewInput } from "../skills/business/review.ts";
import { getActiveResearchSkill } from "../store/skills.ts";

function makeSql(t: test.TestContext): { db: DatabaseSync; sql: SqlStorage } {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...params: SQLInputValue[]) {
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || /\bRETURNING\b/i.test(query)) {
        const rows = db.prepare(query).all(...params);
        return { toArray: () => rows };
      }
      db.prepare(query).run(...params);
      return { toArray: () => [] };
    },
  } as unknown as SqlStorage;
  return { db, sql };
}

test("WebSearchService enforces policy.asOf on cached entries and skips redundant release after publish", async () => {
  let releases = 0;
  let stored: StoredResult | null = {
    data: { kind: "search", results: [{ title: "Future cached", url: "https://example.org/a", snippet: "s", publishedAt: null, score: 1 }] },
    fetchedAt: Date.parse("2026-12-15T00:00:00Z"),
    expiresAt: Date.parse("2026-12-20T00:00:00Z"),
  };
  let providerCalls = 0;
  const store = {
    read: async () => stored,
    claim: async () => true,
    publish: async (_k: string, _o: string, _now: () => number, val: StoredResult) => {
      stored = val;
      return true;
    },
    release: async () => { releases += 1; },
  } as unknown as D1R2SearchStore;
  const provider: SearchProvider = {
    id: "mock",
    async search() {
      providerCalls += 1;
      return { kind: "search", results: [{ title: "Fresh", url: "https://example.org/b", snippet: "s", publishedAt: "2026-12-01", score: 1 }] };
    },
    async fetchContent() {
      throw new Error("unused");
    },
  };
  const service = new WebSearchService(provider, store, () => Date.parse("2026-12-16T00:00:00Z"));
  const res = await service.search({ query: "nvda pricing" }, { scope: "sdk:NVDA", maxAgeMs: 10 * 86_400_000, asOf: "2026-12-10" });
  assert.equal(res.cache, "miss");
  assert.equal(providerCalls, 1);
  assert.equal(releases, 0, "publish already cleared lease so release should be skipped");
});

test("createDeepSeekWebFetchSource blocks cached post-asOf pages, rejected redirects, and HTML meta post-asOf dates", async () => {
  let counters: SdkWebCounters = {
    ...emptySdkWebCounters(),
    rejectedUrls: ["https://example.org/future-target"],
  };
  const cachedFuture: StoredSdkWebPage = {
    id: "w1",
    url: "https://example.org/cached-future",
    finalUrl: "https://example.org/cached-future",
    title: "Future",
    publishedAt: "2026-12-20",
    sha256: "a".repeat(64),
    r2Key: null,
    text: "Future article body ".repeat(10),
    createdAt: Date.now(),
  };

  const fetchSource = createDeepSeekWebFetchSource({
    env: {} as AnalysisEnv,
    runId: "run-1",
    ticker: "DEMO",
    asOf: "2026-12-10",
    maxReads: 5,
    getCounters: () => counters,
    saveCounters: (next) => { counters = next; },
    getCachedPage: (url) => (url === cachedFuture.url ? cachedFuture : null),
    onPageStored: () => {},
    directSource: {
      async fetch(req) {
        if (req.url === "https://example.org/redirect-short") {
          return {
            url: req.url,
            finalUrl: "https://example.org/future-target",
            status: 200,
            contentType: "text/markdown",
            via: "converted",
            content: "Valid body content ".repeat(10),
            totalChars: 190,
            headers: {},
            bytes: 190,
            redirects: [],
          };
        }
        return {
          url: req.url,
          finalUrl: req.url,
          status: 200,
          contentType: "text/html",
          via: "converted",
          content: `<meta property="article:published_time" content="2026-12-15T10:00:00Z">\n${"Detailed report text. ".repeat(10)}`,
          totalChars: 280,
          headers: {},
          bytes: 280,
          redirects: [],
        };
      },
    },
  });

  await assert.rejects(() => fetchSource.fetch({ url: cachedFuture.url }), /截止时点/);
  await assert.rejects(() => fetchSource.fetch({ url: "https://example.org/redirect-short" }), /重定向到了晚于/);
  await assert.rejects(() => fetchSource.fetch({ url: "https://example.org/meta-future" }), /截止时点/);
  assert.ok(counters.rejectedUrls.includes("https://example.org/meta-future"));
});

test("request-budget creates covering indexes, distinguishes unbilled_preflight vs unknown_reserved, and exposes unknownUsageCalls", t => {
  const { db, sql } = makeSql(t);
  initializeRequestMeter(sql);
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='pi_request_meter'").all() as Array<{ name: string }>;
  const names = new Set(indexes.map((i) => i.name));
  assert.ok(names.has("pi_request_meter_op_id_idx"));
  assert.ok(names.has("pi_request_meter_at_idx"));

  const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"];
  const s1 = reserveRequest(sql, "op1", "a1", 5_000, 20_000);
  assert.ok(s1);
  s1({ stopReason: "error", usage: zeroUsage, billingState: "unbilled_preflight" });
  const afterPreflight = readMeterStatus(sql, "op1", 20_000);
  assert.equal(afterPreflight.spent, 0);
  assert.equal(afterPreflight.unknownUsageCalls, 0);

  const s2 = reserveRequest(sql, "op1", "a2", 6_000, 20_000);
  assert.ok(s2);
  s2({ stopReason: "error", usage: zeroUsage });
  const afterUnknown = readMeterStatus(sql, "op1", 20_000);
  assert.equal(afterUnknown.spent, 6_000, "unknown mid-stream error preserves conservative reserved estimate");
  assert.equal(afterUnknown.unknownUsageCalls, 1);
});

test("resolveBeforeRequestSteer prioritizes turn-wrap steer over business pacing hint and limitSkill clamps non-news DB rows", async t => {
  const { sql } = makeSql(t);
  ensureResearchTables(sql);
  saveSdkWebCounters(sql, { ...emptySdkWebCounters(), webReads: 5 });

  const steerOut = resolveBeforeRequestSteer({
    row: { run_id: "r1" } as StateRow,
    skill: {
      skillId: "business",
      version: 4,
      isActive: true,
      displayName: "公司业务分析",
      providerId: "deepseek",
      modelId: "deepseek-reasoner",
      reasoningEffort: "high",
      webSearchEnabled: true,
      maxWallMs: 20 * 60_000,
      maxTokens: 8_000_000,
      maxSearches: 20,
      maxFollowupRounds: 2,
      defaultObjective: "obj",
      instructionsMd: "inst",
      updatedBy: "system",
      createdAt: "2026-01-01",
      isDefault: true,
    },
    sql,
    turn: 40,
    elapsedMs: 60_000,
    hasDraft: false,
  });
  assert.match(steerOut.steer ?? "", /研究已进入收尾阶段/);

  // Non-news skill rows loaded from DB are clamped by limitSkill.
  const fakeDb = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({
          skill_id: "business",
          version: 5,
          is_active: 1,
          display_name: "Biz",
          provider_id: "deepseek",
          model_id: "deepseek-reasoner",
          reasoning_effort: "high",
          web_search_enabled: 1,
          max_wall_ms: 999_999_999,
          max_tokens: 999_999_999,
          max_searches: 999,
          max_followup_rounds: 99,
          default_objective: "o",
          instructions_md: "i",
          updated_by: "admin",
          created_at: "2026-01-01",
        }),
      }),
    }),
  } as unknown as D1Database;
  const clamped = await getActiveResearchSkill(fakeDb, {} as AnalysisEnv, "business");
  assert.equal(clamped.maxWallMs, 60 * 60_000);
  assert.equal(clamped.maxTokens, 16_000_000);
  assert.equal(clamped.maxSearches, 100);
  assert.equal(clamped.maxFollowupRounds, 6);
});

test("guardrails extension enforces lightweight child error circuit breaker without mutating root guardrail_json", async t => {
  const { db, sql } = makeSql(t);
  ensureResearchTables(sql);
  sql.exec(
    `INSERT INTO research_state(k,run_id,spec_json,skill_json,status,web_state_json,data_as_of,conversation_id,updated_at)
     VALUES(1,'r1','{"skillId":"business"}','{"skillId":"business"}','running','{}','2026-12-01','1',0)`,
  );
  const ext = createResearchGuardrailsExtension({
    readState: () => db.prepare("SELECT * FROM research_state WHERE k=1").get() as unknown as StateRow,
    db: () => sql,
    interrupt: async () => {},
    isRootConversation: (cid) => cid === 1,
  });
  const handlers = ext.hooks![0]!.handlers as {
    beforeTool: (call: { name: string }, api: { conversationId: number }) => Promise<{ block?: string } | undefined>;
    afterTool: (call: { name: string }, result: { isError?: boolean; output?: unknown[] }, api: { conversationId: number }) => Promise<unknown>;
  };

  for (let i = 0; i < 4; i += 1) {
    assert.equal(await handlers.beforeTool({ name: "read" }, { conversationId: 2 }), undefined);
    await handlers.afterTool({ name: "read" }, { isError: true, output: [] }, { conversationId: 2 });
  }
  const blocked = await handlers.beforeTool({ name: "read" }, { conversationId: 2 });
  assert.match(blocked?.block ?? "", /子研究工具连续失败/);
  // Root guardrail_json remains untouched.
  const rootRow = db.prepare("SELECT guardrail_json FROM research_state WHERE k=1").get() as { guardrail_json: string | null };
  assert.equal(rootRow.guardrail_json, null);
});

test("computeDocHashes reuses stored sha256 and buildBusinessReviewBatch builds targeted batches cleanly", async () => {
  const docs = [
    { id: "w1", title: "Pricing", text: "Enterprise tier costs $50/seat.", sha256: "b".repeat(64) },
  ];
  const hashes = await computeDocHashes(docs);
  assert.equal(hashes.get("w1"), "b".repeat(64));
  const draft = "# 商业模式\n\n企业版定价 50 美元 [w1]\n";
  const h1 = await reviewHash(draft, docs, [], "", hashes);
  const h2 = await reviewHash(draft, docs, [], "");
  assert.equal(h1, h2);

  const input = reviewInput(draft, docs, []);
  const batch = buildBusinessReviewBatch(input, new Map(docs.map((d) => [d.id, d.text])), input.checks, false);
  assert.equal(batch.group.length, input.checks.length);
  assert.equal(batch.payload.sources.length, 1);
});
