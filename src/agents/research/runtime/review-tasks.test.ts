import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { initializeRequestMeter } from "../../../ai/pi/request-budget.ts";
import { buildDefaultSkillConfig } from "../store/skills.ts";
import { sampleInputs } from "../skills/valuation/test-fixture.ts";
import { draftHash, prepareDraft } from "../skills/valuation/model.ts";
import { createResearchReviewTasks } from "./review-tasks.ts";
import type { StateRow } from "./state-store.ts";

function makeMemoryStorage() {
  const kv = new Map<string, unknown>();
  return {
    kv,
    get: async <T>(key: string) => kv.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => { kv.set(key, structuredClone(value)); },
    transaction: async <T>(fn: (tx: { get<V>(k: string): Promise<V | undefined>; put<V>(k: string, v: V): Promise<void> }) => Promise<T>) =>
      fn({
        get: async <V>(k: string) => kv.get(k) as V | undefined,
        put: async <V>(k: string, v: V) => { kv.set(k, structuredClone(v)); },
      }),
  };
}

function makeMeterSql() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);
  return { db, sql };
}

describe("durable review tasks", () => {
  it("checkpoints BusinessReviewTask across batches and completes with structured continuation feedback", async () => {
    const { db, sql } = makeMeterSql();
    const store = makeMemoryStorage();
    try {
      const skill = buildDefaultSkillConfig({} as never, "business");
      const docs = [{ id: "d1", url: "https://demo.test/price", title: "价格说明", text: "试行月费按月收取。" }];
      const draft = Array.from(
        { length: 13 },
        (_, i) => `第${i + 1}条规定按月收取试用费。[说明](https://demo.test/price)`,
      ).join("\n");
      let row: StateRow = {
        k: 1,
        run_id: "r_biz",
        spec_json: JSON.stringify({ runId: "r_biz", skillId: "business", ticker: "DEMO" }),
        skill_json: JSON.stringify(skill),
        status: "running",
        plan_json: null,
        plan_revision: 1,
        followup_round: 0,
        progress_summary: null,
        sources_json: "[]",
        web_state_json: JSON.stringify({ used: { searches: 0, webReads: 0 }, hits: [], fetched: {} }),
        reading_json: null,
        guardrail_json: null,
        data_as_of: "2026-12-01",
        session_id: "1",
        conversation_id: "1",
        operation_id: "op",
        model_calls: 0,
        tokens_used: 0,
        searches_used: 0,
        execution_started_at: Date.now(),
        stopped: 0,
        updated_at: Date.now(),
      };
      const seenBatches: number[] = [];
      const { BusinessReviewTask } = createResearchReviewTasks({
        env: () => ({} as never),
        readState: () => row,
        db: () => ({
          exec(query: string, ...args: SQLInputValue[]) {
            if (query.startsWith("UPDATE research_state SET model_calls")) {
              row = { ...row, model_calls: Number(args[0]), tokens_used: Number(args[1]), progress_summary: String(args[2]) };
              return { toArray: () => [] };
            }
            return sql.exec(query, ...args);
          },
        } as unknown as SqlStorage),
        storage: () => store,
        readReportDraft: async () => draft,
        researchMaterials: async () => ({ docs, entries: [] }),
        valuationDraft: async () => { throw new Error("unused"); },
        verifyBatch: async ({ batchIndex, batch, signatures }) => {
          seenBatches.push(batchIndex);
          return {
            requests: 1,
            tokens: 50,
            decisions: batch.group.map((c) => ({
              id: c.id,
              line: c.line,
              sourceIds: c.sourceIds,
              verdict: c.line === 1 ? "X" : "S",
              reason: c.line === 1 ? "需补充试行期" : undefined,
              signature: signatures[c.id - 1],
            })),
            challenges: batch.group
              .filter((c) => c.line === 1)
              .map(() => ({ line: 1, sourceId: "d1", objection: "需补充试行期" })),
          };
        },
      });

      const faux = fauxProvider({ provider: "faux", models: [{ id: "m", reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 4_096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
      const models = createModels();
      models.setProvider(faux.provider);
      const registry = createRegistry();
      registry.install(defineExtension({ name: "reviews", tasks: [BusinessReviewTask] }));

      const storage = new MemoryStorage();
      const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
      try {
        const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
        const taskId = await harness.commit(
          (tx) => tx.createTask(BusinessReviewTask, { runId: "r_biz" }, { conversationId: conv.id, ownership: { kind: "conversation" } }),
          BACKGROUND_CONTEXT,
        );
        const settled = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
        assert.equal(settled.state.outcome.status, "completed");
        // 13 cited checks (3 batches of 6) + 8 inference checks (2 batches of 4) = 5 checkpointed batches.
        assert.deepEqual([...seenBatches].sort((a, b) => a - b), [0, 1, 2, 3, 4]);
        assert.equal(typeof (settled.state.outcome.result as { continue?: string }).continue, "string");
        assert.match((settled.state.outcome.result as { continue: string }).continue, /需补充试行期/);
        assert.equal(row.model_calls, 5);
        assert.equal(row.tokens_used, 250);
      } finally {
        await harness.close(BACKGROUND_CONTEXT);
      }
    } finally {
      db.close();
    }
  });

  it("ValuationReviewTask skips duplicate review calls when draft digest is unchanged", async () => {
    const { db, sql } = makeMeterSql();
    const store = makeMemoryStorage();
    try {
      const skill = buildDefaultSkillConfig({} as never, "valuation");
      const { proposal, basis, documents: docs } = sampleInputs("2026-09-30", "2026-10-15");
      const draft = await prepareDraft(proposal, basis, docs, null);
      const row: StateRow = {
        k: 1,
        run_id: "r_val",
        spec_json: JSON.stringify({ runId: "r_val", skillId: "valuation", ticker: "DEMO" }),
        skill_json: JSON.stringify(skill),
        status: "running",
        plan_json: null,
        plan_revision: 1,
        followup_round: 0,
        progress_summary: null,
        sources_json: "[]",
        web_state_json: JSON.stringify({ used: { searches: 0, webReads: 0 }, hits: [], fetched: {} }),
        reading_json: null,
        guardrail_json: null,
        data_as_of: "2026-10-15",
        session_id: "1",
        conversation_id: "1",
        operation_id: "op",
        model_calls: 0,
        tokens_used: 0,
        searches_used: 0,
        execution_started_at: Date.now(),
        stopped: 0,
        updated_at: Date.now(),
      };
      let calls = 0;
      let valRow = row;
      const { ValuationReviewTask } = createResearchReviewTasks({
        env: () => ({} as never),
        readState: () => valRow,
        db: () => ({
          exec(query: string, ...args: SQLInputValue[]) {
            if (query.startsWith("UPDATE research_state SET model_calls")) {
              valRow = { ...valRow, model_calls: Number(args[0]), tokens_used: Number(args[1]), progress_summary: String(args[2]) };
              return { toArray: () => [] };
            }
            return sql.exec(query, ...args);
          },
        } as unknown as SqlStorage),
        storage: () => store,
        readReportDraft: async () => "",
        researchMaterials: async () => ({ docs, entries: [] }),
        valuationDraft: async () => ({ draft, docs }),
        runValuationReview: async ({ round }) => {
          calls += 1;
          return {
            digest: await draftHash(draft),
            round,
            status: "reviewed",
            checks: [
              { key: "method", pass: true, reason: "合理" },
              { key: "capital", pass: false, reason: "股数需核对" },
              { key: "drivers", pass: true, reason: "合理" },
              { key: "forecast", pass: true, reason: "合理" },
              { key: "risk", pass: true, reason: "合理" },
            ],
            reviewedAt: new Date().toISOString(),
            requests: 1,
            tokens: 100,
          };
        },
      });

      const faux = fauxProvider({ provider: "faux", models: [{ id: "m", reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 4_096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
      const models = createModels();
      models.setProvider(faux.provider);
      const registry = createRegistry();
      registry.install(defineExtension({ name: "reviews", tasks: [ValuationReviewTask] }));

      const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
      try {
        const conv = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
        const firstId = await harness.commit(
          (tx) => tx.createTask(ValuationReviewTask, { runId: "r_val" }, { conversationId: conv.id, ownership: { kind: "conversation" } }),
          BACKGROUND_CONTEXT,
        );
        const first = await harness.waitForTask(firstId, BACKGROUND_CONTEXT);
        assert.match((first.state.outcome.result as { continue: string }).continue, /股数需核对/);
        assert.equal(calls, 1);

        const secondId = await harness.commit(
          (tx) => tx.createTask(ValuationReviewTask, { runId: "r_val" }, { conversationId: conv.id, ownership: { kind: "conversation" } }),
          BACKGROUND_CONTEXT,
        );
        const second = await harness.waitForTask(secondId, BACKGROUND_CONTEXT);
        assert.deepEqual(second.state.outcome.result, {});
        assert.equal(calls, 1);
      } finally {
        await harness.close(BACKGROUND_CONTEXT);
      }
    } finally {
      db.close();
    }
  });
});
