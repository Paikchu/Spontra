import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { initializeRequestMeter, reserveRequest } from "./request-budget.ts";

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
