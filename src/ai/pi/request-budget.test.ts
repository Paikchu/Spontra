import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { initializeRequestMeter, installProviderRequestGate, reserveRequest } from "./request-budget.ts";

test("a retry and a continuation share the first attempt's token allowance", () => {
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query:string, ...params:(string|number|null)[]) {
    const rows = db.prepare(query).all(...params);
    return {toArray:()=>rows};
  }} as unknown as SqlStorage;
  initializeRequestMeter(sql);
  const first = reserveRequest(sql,"run","first",80,100);
  assert.ok(first);
  assert.equal(reserveRequest(sql,"run","parallel",25,100),null);
  first({stopReason:"toolUse",usage:{input:40,cacheRead:30,cacheWrite:5,output:5} as AssistantMessage["usage"]});
  // A duplicate callback must never erase a completed bill.
  first({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  initializeRequestMeter(sql);
  // Billed uncached is 40 + 5 + 5 = 50 (cacheRead=30 is recorded but not charged against limit).
  assert.equal(reserveRequest(sql,"run","resume",51,100),null);
  const retry = reserveRequest(sql,"run","resume",50,100);
  assert.ok(retry);
  retry({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  assert.equal(reserveRequest(sql,"run","retry",1,100),null);
  assert.ok(reserveRequest(sql,"other","first",100,100));
  db.close();
});

test("installProviderRequestGate enforces maxTokens window bounds and releases retry_superseded attempts", async () => {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...params: (string | number | null)[]) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  initializeRequestMeter(sql);

  let settledCount = 0;
  let capturedMaxTokens: number | undefined;
  const fakeModels = {
    streamSimple(_model: unknown, _context: unknown, options: { maxTokens?: number; fetch?: typeof fetch }) {
      capturedMaxTokens = options.maxTokens;
      const promise = (async () => {
        const r = options.fetch ? await options.fetch("https://example.test/v1/chat", {}) : null;
        assert.ok(r);
        return {
          stopReason: "stop",
          usage: { input: 20, cacheRead: 15, cacheWrite: 0, output: 10 },
        } as AssistantMessage;
      })();
      return { result: () => promise };
    },
  } as unknown as Models;

  installProviderRequestGate(fakeModels, async () => async (estimate) => {
    const settle = reserveRequest(sql, "gate-op", `a_${settledCount++}`, estimate, 5000)!;
    assert.ok(settle);
    return settle;
  });

  const okRes = await fakeModels.streamSimple(
    { id: "m1", contextWindow: 4000, maxTokens: 30000 } as never,
    { systemPrompt: "sys", tools: [], messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
    { fetch: async () => new Response("ok") } as never,
  ).result();
  assert.equal(okRes.stopReason, "stop");
  assert.ok(capturedMaxTokens !== undefined && capturedMaxTokens <= 16384 && capturedMaxTokens >= 256);

  await assert.rejects(
    fakeModels.streamSimple(
      { id: "m1", contextWindow: 600, maxTokens: 1024 } as never,
      { systemPrompt: "x".repeat(4000), tools: [], messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
      { fetch: async () => new Response("ok") } as never,
    ).result(),
    /Context window exhausted/,
  );

  // retry_superseded clears unsettled reservation so remaining limit stays available
  const r1 = reserveRequest(sql, "retry-op", "attempt1", 90, 100)!;
  r1({ stopReason: "retry_superseded" as AssistantMessage["stopReason"], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"] });
  assert.ok(reserveRequest(sql, "retry-op", "attempt2", 100, 100));
  db.close();
});
