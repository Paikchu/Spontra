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
  first({stopReason:"toolUse",usage:{input:10,cacheRead:30,cacheWrite:5,output:5} as AssistantMessage["usage"]});
  // A duplicate callback must never erase a completed bill.
  first({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  initializeRequestMeter(sql);
  // Billed total (including cached input) is 10 + 30 + 5 + 5 = 50.
  assert.equal(reserveRequest(sql,"run","resume",51,100),null);
  const retry = reserveRequest(sql,"run","resume",50,100);
  assert.ok(retry);
  retry({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  assert.equal(reserveRequest(sql,"run","retry",1,100),null);
  assert.ok(reserveRequest(sql,"other","first",100,100));
  db.close();
});

test("filing prompts see the request limit before the turn limit, including cached input, without spending a reservation",async () => {
  const {filingBudgetNotice} = await import("./request-budget.ts");
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query:string, ...params:(string|number|null)[]) {
    const rows = db.prepare(query).all(...params);
    return {toArray:()=>rows};
  }} as unknown as SqlStorage;
  initializeRequestMeter(sql);
  assert.equal(filingBudgetNotice(sql,"run",1000),undefined);
  const first = reserveRequest(sql,"run","a",100,1000)!;
  first({stopReason:"toolUse",usage:{input:10,cacheRead:80,cacheWrite:0,output:10} as AssistantMessage["usage"]});
  assert.match(filingBudgetNotice(sql,"run",1000)!,/9 model requests/);
  assert.ok(reserveRequest(sql,"run","b",650,1000));
  assert.match(filingBudgetNotice(sql,"run",1000)!,/nearly exhausted/);
  assert.equal(filingBudgetNotice(sql,"unrelated",1000),undefined);
  assert.ok(reserveRequest(sql,"run","b",250,1000));
  assert.equal(reserveRequest(sql,"run","b",1,1000),null);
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

test("large full-text investigations receive a writing and revision reminder before the last calls",async()=>{
  const {filingBudgetNotice} = await import("./request-budget.ts");
  const estimate = (spent:number,last:number) => {
    const sql = {exec:()=>({toArray:()=>[{spent,last}]})} as unknown as SqlStorage;
    return filingBudgetNotice(sql, "filing", 10_000);
  };
  assert.equal(estimate(2_000,200), undefined);
  assert.match(estimate(4_000,160)!,/writing out\/metrics/);
  assert.match(estimate(6_000,200)!,/verify the draft/);
  assert.match(estimate(9_800,200)!,/nearly exhausted/);
});
