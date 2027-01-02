import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { initializeRequestMeter, installProviderRequestGate, researchBudgetNotice, reserveRequest } from "./request-budget.ts";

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
  first({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  initializeRequestMeter(sql);
  assert.equal(reserveRequest(sql,"run","resume",51,100),null);
  const retry = reserveRequest(sql,"run","resume",50,100);
  assert.ok(retry);
  retry({stopReason:"error",usage:{} as AssistantMessage["usage"]});
  assert.equal(reserveRequest(sql,"run","retry",1,100),null);
  assert.ok(reserveRequest(sql,"other","first",100,100));
  db.close();
});

test("research prompts see the request limit before the turn limit, including cached input, without spending a reservation",async () => {
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query:string, ...params:(string|number|null)[]) {
    const rows = db.prepare(query).all(...params);
    return {toArray:()=>rows};
  }} as unknown as SqlStorage;
  initializeRequestMeter(sql);
  assert.equal(researchBudgetNotice(sql,"run",1000),undefined);
  const first = reserveRequest(sql,"run","a",100,1000)!;
  first({stopReason:"toolUse",usage:{input:10,cacheRead:80,cacheWrite:0,output:10} as AssistantMessage["usage"]});
  assert.match(researchBudgetNotice(sql,"run",1000)!,/9 次/);
  assert.ok(reserveRequest(sql,"run","b",650,1000));
  assert.match(researchBudgetNotice(sql,"run",1000)!,/强制收束/);
  assert.equal(researchBudgetNotice(sql,"unrelated",1000),undefined);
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
  let acceptedCount = 0;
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
    return Object.assign(settle, { onAccepted: () => { acceptedCount++; } });
  });

  const okRes = await fakeModels.streamSimple(
    { id: "m1", contextWindow: 4000, maxTokens: 30000 } as never,
    { systemPrompt: "sys", tools: [], messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
    { fetch: async () => new Response("ok") } as never,
  ).result();
  assert.equal(okRes.stopReason, "stop");
  assert.equal(acceptedCount, 1);
  assert.ok(capturedMaxTokens !== undefined && capturedMaxTokens <= 16384 && capturedMaxTokens >= 256);

  await fakeModels.streamSimple(
    { id: "m1", contextWindow: 4000, maxTokens: 1024 } as never,
    { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
    { fetch: async () => new Response("rejected", { status: 403 }) } as never,
  ).result();
  assert.equal(acceptedCount, 1);

  await assert.rejects(
    fakeModels.streamSimple(
      { id: "m1", contextWindow: 600, maxTokens: 1024 } as never,
      { systemPrompt: "x".repeat(4000), tools: [], messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
      { fetch: async () => new Response("ok") } as never,
    ).result(),
    /Context window exhausted/,
  );

  const r1 = reserveRequest(sql, "retry-op", "attempt1", 90, 100)!;
  r1({ stopReason: "retry_superseded" as AssistantMessage["stopReason"], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"] });
  assert.ok(reserveRequest(sql, "retry-op", "attempt2", 100, 100));
  db.close();
});

test("budget notices ask for Markdown at the soft and hard research limits", () => {
  function noticeAt(spent: number, last: number) {
    const sql = { exec: () => ({ toArray: () => [{ spent, last }] }) } as unknown as SqlStorage;
    return researchBudgetNotice(sql, "research", 10_000);
  }

  assert.equal(noticeAt(6_499, 100), undefined);
  assert.match(noticeAt(6_500, 100)!, /report\.md/);
  assert.match(noticeAt(8_000, 100)!, /强制收束/);
  assert.equal(noticeAt(4_500, 500), undefined);
  assert.match(noticeAt(5_000, 500)!, /10 次/);
  assert.match(noticeAt(4_000, 1_500)!, /强制收束/);
});


test("a capped operation counts every reserved provider request including superseded retries", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const sql = { exec(query: string, ...args: (string|number|null)[]) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    } } as unknown as SqlStorage;
    initializeRequestMeter(sql);
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as AssistantMessage["usage"];
    for (let i = 0; i < 4; i++) {
      const settle = reserveRequest(sql, "news", "same-logical-turn", 10, 1000, 4);
      assert.ok(settle);
      settle({ stopReason: "retry_superseded" as AssistantMessage["stopReason"], usage });
    }
    initializeRequestMeter(sql);
    assert.equal(reserveRequest(sql, "news", "next", 10, 1000, 4), null);
    assert.ok(reserveRequest(sql, "different-news", "next", 10, 1000, 4));
    assert.ok(reserveRequest(sql, "news", "uncapped", 10, 1000));
  } finally { db.close(); }
});
