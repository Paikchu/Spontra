import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryWorkspace } from "../computer/index.ts";
import {
  canonicalToolFingerprint,
  computeWorkspaceOutDigest,
  createGuardrailState,
  evaluateAfterTool,
  evaluateBeforeTool,
  evaluateTurnProgress,
  isToolResultFailure,
  parseGuardrailState,
  recordModelRequest,
  resetGuardrailsForResume,
} from "./guardrails.ts";

test("action deduplication blocks 3rd identical call and resets after write/edit", () => {
  const state = createGuardrailState();
  const fpA = canonicalToolFingerprint("grep", { path: "/workspace/in", query: "revenue" });
  const fpB = canonicalToolFingerprint("grep", { query: "revenue", path: "/workspace/in" });
  assert.equal(fpA, fpB);

  assert.deepEqual(evaluateBeforeTool(state, { name: "grep", arguments: { path: "/workspace/in", query: "revenue" } }), {});
  assert.deepEqual(evaluateBeforeTool(state, { name: "grep", arguments: { query: "revenue", path: "/workspace/in" } }), {});

  const blocked = evaluateBeforeTool(state, { name: "grep", arguments: { path: "/workspace/in", query: "revenue" } });
  assert.ok(blocked.block?.includes("重复调用拦截"));
  assert.equal(state.stats.blockedDuplicates, 1);

  assert.deepEqual(evaluateBeforeTool(state, { name: "edit", arguments: { path: "/workspace/out/calc.js" } }), {});
  evaluateAfterTool(state, { name: "edit", arguments: {} }, { isError: false });
  assert.deepEqual(evaluateBeforeTool(state, { name: "grep", arguments: { path: "/workspace/in", query: "revenue" } }), {});
});

test("consecutive error circuit breaker catches isError and non-zero exec exitCode", () => {
  const state = createGuardrailState();
  const execCall = { name: "exec", arguments: { command: "export default () => {}" } };

  assert.equal(isToolResultFailure("exec", { isError: false, output: [{ type: "text", text: '{"exitCode":1,"stderr":"boom"}' }] }), true);
  assert.equal(isToolResultFailure("exec", { isError: false, output: [{ type: "text", text: '{"exitCode":0,"result":{}}' }] }), false);

  assert.deepEqual(evaluateAfterTool(state, execCall, { isError: true, output: [] }), {});
  assert.deepEqual(
    evaluateAfterTool(state, execCall, { isError: false, output: [{ type: "text", text: '{"exitCode":1}' }] }),
    {},
  );
  const warn3 = evaluateAfterTool(state, execCall, { isError: true, output: [] });
  assert.ok(warn3.appendWarning?.includes("已连续 3 次工具调用失败"));
  assert.equal(warn3.tripCircuit, undefined);
  assert.equal(state.stats.errorCircuitWarnings, 1);

  assert.deepEqual(
    evaluateAfterTool(state, execCall, { isError: false, output: [{ type: "text", text: '{"exitCode":0,"result":{"ok":true}}' }] }),
    {},
  );
  assert.equal(state.consecutiveErrors, 0);

  for (let i = 1; i <= 5; i += 1) {
    const stepRes = evaluateAfterTool(state, execCall, { isError: true, output: [] });
    assert.equal(stepRes.tripCircuit, undefined);
  }
  const trip = evaluateAfterTool(state, execCall, { isError: true, output: [] });
  assert.equal(trip.tripCircuit, true);
  assert.equal(state.stats.stopReason, "consecutive_errors");
  assert.equal(state.stats.maxConsecutiveErrors, 6);
});

test("stagnation monitor detects workspace delta, warns at 6 zero-delta turns, exits at 10", async () => {
  const ws = createInMemoryWorkspace();
  await ws.fs.mkdir("/workspace/out", { recursive: true });
  const state = createGuardrailState();

  const digest0 = await computeWorkspaceOutDigest(ws.fs);
  assert.deepEqual(evaluateTurnProgress(state, digest0, 1), {});

  evaluateBeforeTool(state, { name: "read", arguments: { path: "/workspace/in/filing/manifest.json" } });
  evaluateAfterTool(state,{name:"read", arguments:{}},{output:[{type:"text",text:"manifest"}]});
  assert.deepEqual(evaluateTurnProgress(state, digest0, 2), {});
  assert.equal(state.zeroDeltaTurns, 0);

  for (let turn = 3; turn <= 7; turn += 1) {
    evaluateBeforeTool(state, { name: "read", arguments: { path: "/workspace/in/filing/manifest.json" } });
    const res = evaluateTurnProgress(state, digest0, turn);
    assert.equal(res.steerMessage, undefined);
    assert.equal(res.earlyExit, undefined);
  }

  const warn = evaluateTurnProgress(state, digest0, 8);
  assert.ok(warn.steerMessage?.includes("进度停滞"));
  assert.equal(state.stats.stagnationWarnings, 1);

  await ws.fs.writeFile("/workspace/out/calc.js", "export default async () => ({ computations: [] });");
  const digest1 = await computeWorkspaceOutDigest(ws.fs);
  assert.notEqual(digest1, digest0);
  assert.deepEqual(evaluateTurnProgress(state, digest1, 9), {});
  assert.equal(state.zeroDeltaTurns, 0);

  for (let i = 1; i <= 9; i += 1) {
    evaluateTurnProgress(state, digest1, 9 + i);
  }
  const stop = evaluateTurnProgress(state, digest1, 19);
  assert.equal(stop.earlyExit, true);
  assert.equal(state.stats.stopReason, "stagnation");

  const parsed = parseGuardrailState(JSON.stringify(state));
  assert.deepEqual(parsed.stats, state.stats);
});

test("recordModelRequest counts monotonically and resetGuardrailsForResume preserves cumulative stats", () => {
  const state = createGuardrailState();
  assert.equal(recordModelRequest(state), 1);
  assert.equal(recordModelRequest(state), 2);
  state.consecutiveErrors = 5;
  state.zeroDeltaTurns = 9;
  state.lastCheckedTurn = 18;
  state.recentCalls.push({ fp: "read:abc", tool: "read" });
  state.stats.blockedDuplicates = 2;
  state.stats.stopReason = "stagnation";

  resetGuardrailsForResume(state);
  assert.equal(state.consecutiveErrors, 0);
  assert.equal(state.zeroDeltaTurns, 0);
  assert.equal(state.lastCheckedTurn, 0);
  assert.deepEqual(state.recentCalls, []);
  assert.equal(state.stats.stopReason, null);
  assert.equal(state.stats.blockedDuplicates, 2);
  assert.equal(recordModelRequest(state), 3);
});

test("new exec observations survive compaction and unsuccessful reads do not count", () => {
  const state=createGuardrailState();
  evaluateTurnProgress(state,"fixed",1);
  for (let i=0;i<12;i++) {
    const call={name:"exec",arguments:{command:"read("+i+")"}};
    evaluateAfterTool(state,call,{output:[{type:"text",text:"evidence "+i}]});
    assert.equal(evaluateTurnProgress(state,"fixed",i+2).earlyExit,undefined);
  }
  evaluateBeforeTool(state,{name:"read",arguments:{path:"missing"}});
  evaluateTurnProgress(state,"fixed",14);
  assert.equal(state.zeroDeltaTurns,1);
});
