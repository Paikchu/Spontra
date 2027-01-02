import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { buildDefaultSkillConfig } from "../store/skills.ts";
import { sampleInputs } from "../skills/valuation/test-fixture.ts";
import { draftHash, prepareDraft } from "../skills/valuation/model.ts";
import { createResearchReviewTasks } from "./review-tasks.ts";
import { ensureResearchTables, readResearchState, type StateRow } from "./state-store.ts";

function makeMemoryStorage(db?: DatabaseSync) {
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
    ...(db
      ? {
          transactionSync: <T>(fn: () => T): T => {
            db.exec("BEGIN");
            try {
              const out = fn();
              db.exec("COMMIT");
              return out;
            } catch (err) {
              db.exec("ROLLBACK");
              throw err;
            }
          },
        }
      : {}),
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
  ensureResearchTables(sql);
  return { db, sql };
}

function seedState(sql: SqlStorage, row: StateRow) {
  sql.exec(
    `INSERT INTO research_state (
      k, run_id, spec_json, skill_json, status, plan_json, plan_revision, followup_round,
      progress_summary, sources_json, web_state_json, reading_json, guardrail_json,
      data_as_of, session_id, conversation_id, operation_id, model_calls, tokens_used,
      searches_used, execution_started_at, stopped, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.k, row.run_id, row.spec_json, row.skill_json, row.status, row.plan_json, row.plan_revision,
    row.followup_round, row.progress_summary, row.sources_json, row.web_state_json, row.reading_json,
    row.guardrail_json, row.data_as_of, row.session_id, row.conversation_id, row.operation_id,
    row.model_calls, row.tokens_used, row.searches_used, row.execution_started_at, row.stopped, row.updated_at,
  );
}

describe("durable review tasks", () => {
  it("checkpoints BusinessReviewTask across batches and completes with structured continuation feedback", async () => {
    const { db, sql } = makeMeterSql();
    const store = makeMemoryStorage(db);
    try {
      const skill = buildDefaultSkillConfig({} as never, "business");
      const docs = [{ id: "d1", url: "https://demo.test/price", title: "价格说明", text: "试行月费按月收取。" }];
      const draft = Array.from(
        { length: 13 },
        (_, i) => `第${i + 1}条规定按月收取试用费。[说明](https://demo.test/price)`,
      ).join("\n");
      seedState(sql, {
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
      });
      const seenBatches: number[] = [];
      const { BusinessReviewTask } = createResearchReviewTasks({
        env: () => ({} as never),
        readState: () => readResearchState(sql),
        db: () => sql,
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
        assert.equal(readResearchState(sql)?.model_calls, 5);
        assert.equal(readResearchState(sql)?.tokens_used, 250);
      } finally {
        await harness.close(BACKGROUND_CONTEXT);
      }
    } finally {
      db.close();
    }
  });

  it("ValuationReviewTask skips duplicate review calls when draft digest is unchanged", async () => {
    const { db, sql } = makeMeterSql();
    const store = makeMemoryStorage(db);
    try {
      const skill = buildDefaultSkillConfig({} as never, "valuation");
      const { proposal, basis, documents: docs } = sampleInputs("2026-09-30", "2026-10-15");
      const draft = await prepareDraft(proposal, basis, docs, null);
      seedState(sql, {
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
      });
      let calls = 0;
      const { ValuationReviewTask } = createResearchReviewTasks({
        env: () => ({} as never),
        readState: () => readResearchState(sql),
        db: () => sql,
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

  it("applies review finalization accounting and step logging once when finalize replays", async () => {
    const { db, sql } = makeMeterSql();
    const store = makeMemoryStorage(db);
    try {
      const skill = buildDefaultSkillConfig({} as never, "business");
      seedState(sql, {
        k: 1,
        run_id: "r_replay",
        spec_json: JSON.stringify({ runId: "r_replay", skillId: "business", ticker: "DEMO" }),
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
      });

      let stepInserts = 0;
      const fakeD1 = {
        prepare(query: string) {
          return {
            bind: () => ({
              first: async () => {
                if (/INSERT\s+(?:OR\s+REPLACE\s+)?INTO\s+research_steps/i.test(query)) {
                  stepInserts += 1;
                  return { seq: stepInserts };
                }
                return { next_seq: 1 };
              },
              run: async () => {
                if (/INSERT\s+(?:OR\s+REPLACE\s+)?INTO\s+research_steps/i.test(query)) stepInserts += 1;
                return { meta: { changes: 1 } };
              },
            }),
          };
        },
      } as unknown as D1Database;

      const { BusinessReviewTask } = createResearchReviewTasks({
        env: () => ({ DB: fakeD1 } as never),
        readState: () => readResearchState(sql),
        db: () => sql,
        storage: () => store,
        readReportDraft: async () => "草稿正文",
        researchMaterials: async () => ({ docs: [], entries: [] }),
        valuationDraft: async () => { throw new Error("unused"); },
      });

      const task = {
        id: 42,
        state: {
          checkpoint: {
            phase: "finalize" as const,
            round: 1,
            draftHash: "h1",
            expectedChecks: 0,
            failure: "budget" as const,
            decisions: [],
            challenges: [],
            requests: 2,
            tokens: 100,
          },
        },
      };
      const runtime = {
        commit: async () => undefined,
      };
      const finalize = BusinessReviewTask.definition.phases.finalize as unknown as (
        t: typeof task,
        r: typeof runtime,
        c: unknown,
      ) => Promise<void>;

      await finalize(task, runtime, BACKGROUND_CONTEXT);
      await finalize(task, runtime, BACKGROUND_CONTEXT);

      const finalState = readResearchState(sql);
      assert.equal(finalState?.model_calls, 2);
      assert.equal(finalState?.tokens_used, 100);
      assert.equal(stepInserts, 1);
    } finally {
      db.close();
    }
  });
});
