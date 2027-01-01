import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalToolFingerprint,
  createGuardrailState,
  evaluateAfterTool,
  evaluateBeforeTool,
  isToolResultFailure,
  parseGuardrailState,
  recordModelRequest,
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

  const parsed = parseGuardrailState(JSON.stringify(state));
  assert.deepEqual(parsed.stats, state.stats);
});

test("recordModelRequest counts monotonically", () => {
  const state = createGuardrailState();
  assert.equal(recordModelRequest(state), 1);
  assert.equal(recordModelRequest(state), 2);
  assert.equal(recordModelRequest(state), 3);
});
