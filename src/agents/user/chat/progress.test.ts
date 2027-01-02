import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import type { UserAgentProgress, UserToolProgress } from "./contract.ts";
import { TurnProgress } from "./progress.ts";
import { caption, scheduledTaskProgress } from "./tool-progress.ts";

const query = (callId: string, symbol = "DEMO"): UserToolProgress => ({
  operationId: "private-op", callId, ...caption("查询", "毛利率", symbol),
  analysis: caption("分析", "毛利率", symbol),
});

const result = (toolCallId: string, text = "private-data", isError = false): Message => ({
  role: "toolResult", toolCallId, toolName: "read_company_research",
  timestamp: 0, isError, content: [{ type: "text", text }],
});

function fixture() {
  const events: UserAgentProgress[] = [];
  const turn = new TurnProgress(p => events.push(p));
  return { turn, events, latest: () => events.at(-1)?.title };
}

test("subjects require a matching, usable tool result and acceptance of that very request", () => {
  const { turn, events, latest } = fixture();
  const a = query("private-a");
  turn.tool("running", a);
  turn.tool("done", a);
  turn.prepare(1, [result(a.callId), { role: "system", content: "private-hint", timestamp: 0 }]);
  turn.arm(99);
  assert.equal(turn.requesting(), undefined);
  turn.arm(1);
  const accept = turn.requesting();
  assert.equal(latest(), "正在提交分析请求");
  turn.partial(1, { content: [{ type: "thinking", thinking: "private-reasoning" }] });
  assert.equal(events.some(p => p.phase === "thinking" || p.phase === "analyzing"), false);
  accept?.();
  assert.equal(latest(), "正在分析 DEMO 毛利率");
  const count = events.length;
  turn.partial(1, { content: [{ type: "thinking", thinking: "private-reasoning" }] });
  assert.equal(events.length, count);
  turn.partial(1, { content: [{ type: "text", text: "private-draft" }] });
  assert.equal(latest(), "正在生成内容");
  turn.response(1, "stop", true);
  assert.equal(latest(), "正在整理回复");
  assert.doesNotMatch(JSON.stringify(events), /private|callId|toolName|analysis"/);
});

test("empty, failed, historical, unmatched and superseded results cannot announce analysis", () => {
  const { turn, events } = fixture();
  const a = query("a");
  turn.tool("running", a);
  turn.tool("done", a);
  const b = query("b");
  turn.tool("running", b);
  turn.tool("error", b);
  turn.prepare(0, [result("a")]);
  turn.arm(0);
  const late = turn.requesting();
  turn.response(0, "error", false);
  late?.();
  const batches: Message[][] = [
    [result("a", " ")], [result("a", "x", true)], [result("other")], [result("b")],
    [result("a"), { role: "user", content: "unrelated", timestamp: 0 }],
  ];
  for (const [id, messages] of batches.entries()) {
    turn.prepare(id, messages);
    turn.arm(id);
    turn.requesting()?.();
    turn.partial(id + 1, { content: [{ type: "thinking", thinking: "private" }] });
    turn.partial(id, { content: [{ type: "thinking", thinking: "private", redacted: true }] });
  }
  assert.ok(events.every(p => p.phase !== "analyzing" && p.phase !== "thinking"));
});

test("concurrent calls to the same tool finish independently and a revision updates only its own caption", () => {
  const { turn, latest } = fixture();
  const a = query("a"), b = query("b", "PEER");
  turn.tool("running", a);
  turn.tool("running", b);
  turn.tool("done", b);
  assert.equal(latest(), a.title);
  turn.tool("done", a);
  turn.prepare(1, [result("a"), result("b")]);
  turn.arm(1);
  turn.requesting()?.();
  assert.equal(latest(), "正在综合分析资料");
  turn.response(1, "toolUse", false);
  const task = { operationId: "x", callId: "task", ...caption("核对", "任务变更") };
  turn.tool("running", task);
  turn.tool("running", { ...task, ...scheduledTaskProgress("pause") });
  assert.equal(latest(), "正在暂停定时任务");
  turn.tool("done", task);
  assert.equal(latest(), "正在处理");
});

test("layout masks live writing only while work is running and releases on failure", async () => {
  const { turn, latest } = fixture();
  turn.prepare(1, []);
  turn.arm(1);
  turn.requesting()?.();
  await assert.rejects(turn.withLayout(async () => {
    turn.partial(1, { content: [{ type: "text", text: "draft" }] });
    assert.equal(latest(), "正在整理图表");
    throw new Error("deadline");
  }), /deadline/);
  assert.equal(latest(), "正在生成内容");
});
