import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { boundNewsTranscript, newsOutputAllowance, planNewsRequest } from "./budget.ts";

function assistantWithUsage(input: number, output: number): AssistantMessage {
  return { role: "assistant", content: [{ type: "text", text: "read sources" }], timestamp: 1,
    stopReason: "toolUse", usage: { input: input - 3840, cacheRead: 3840, cacheWrite: 0, output, totalTokens: input + output },
  } as AssistantMessage;
}

const defaults = { spent: 0, calls: 0, turn: 1, elapsedMs: 500, maxWallMs: 90000, maxTokens: 48000, finalizing: false, repair: false };

test("a cheap direct response retains the original cap, while reserving the next enlarged input and conclusion", () => {
  const messages = [{ role: "user", content: "a".repeat(21000), timestamp: 0 }] as Message[];
  const plan = planNewsRequest({ ...defaults, messages });
  assert.equal(plan.phase, "research");
  assert.ok(plan.reserveAfter > plan.inputEstimate + 4096);
  assert.equal(newsOutputAllowance(plan, 48000, 0, plan.inputEstimate), 2400);
});

test("known oversized AVGO/SPCX context shapes stop research before spending the final-call budget", () => {
  for (const [spent, input, output] of [[16966,10201,481],[21444,13656,1008],[18111,11368,372]]) {
    const messages = [assistantWithUsage(input, output), {
      role:"toolResult", toolCallId:"tool", toolName:"exec", timestamp:2, isError:false,
      content:[{type:"text",text:"b".repeat(12000)}],
    }] as Message[];
    const plan = planNewsRequest({ ...defaults, messages, spent, calls:2, turn:3 });
    assert.equal(plan.phase, "final");
    assert.equal(plan.reason, "token_reserve");
    assert.equal(plan.reserveAfter, 0);
    const cap = newsOutputAllowance(plan, 48000, spent, plan.inputEstimate + 128);
    assert.ok(cap >= 2800 && cap <= 4096);
    assert.ok(spent + plan.inputEstimate + 128 + cap <= 48000);
  }
});

test("actual physical limit, repair, time and sticky final state force conclusion independently of logical turns", () => {
  const messages = [assistantWithUsage(6305,455)];
  for (const [override, expected] of [
    [{ calls:3 }, "call_limit"], [{ turn:4 }, "call_limit"],
    [{ repair:true }, "repair"], [{ finalizing:true }, "finalizing"],
    [{ elapsedMs:63000 }, "time"],
  ] as const) {
    const plan = planNewsRequest({ ...defaults, messages, ...override });
    assert.equal(plan.phase, "final");
    assert.equal(plan.reason, expected);
  }
});

test("budget never expands and a near-exhausted final response cannot spend unavailable tokens", () => {
  const plan = planNewsRequest({ ...defaults, messages:[assistantWithUsage(6305,455)], finalizing:true });
  assert.equal(newsOutputAllowance(plan, 48000, 41000, 6800), 200);
  assert.equal(newsOutputAllowance(plan, 48000, 48000, 10000), 0);
});

test("bounded model-visible transcript retains both source identifiers, leaves original tool results immutable, and signals omission", () => {
  const original = [{ role: "toolResult", toolCallId: "a", toolName: "exec", timestamp:2, isError:false,
    content: [{ type:"text", text:"sourceA https://a.example.org " + "中文".repeat(8000) + " tailA" }] },
  { role: "toolResult", toolCallId: "b", toolName: "exec", timestamp:3, isError:false,
    content: [{ type:"text", text:"sourceB https://b.example.org " + "英文".repeat(8000) + " tailB" }] }] as Message[];
  const result = boundNewsTranscript(original);
  const content = result.map(m => m.role === "toolResult" ? m.content[0] : null).map(p => p?.type === "text" ? p.text : "");
  assert.match(content[0], /sourceA[\s\S]*新闻研究预算/);
  assert.match(content[0], /tailA$/);
  assert.match(content[1], /sourceB[\s\S]*新闻研究预算/);
  assert.match(content[1], /tailB$/);
  assert.ok(content.reduce((n,t) => n + new TextEncoder().encode(t).length,0) <= 12000);
  assert.ok(original[0].role === "toolResult" && original[0].content[0].type === "text" && original[0].content[0].text.length > 10000);
});
