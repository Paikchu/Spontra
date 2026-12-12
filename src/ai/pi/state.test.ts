import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { packState, unpackState } from "./state.ts";

test("packState and unpackState preserve nested Map and Set values in PiRuntime outcomes", () => {
  const outcome = {
    reason: "finished",
    turns: 12,
    state: {
      evidence: new Map([["e1111111111", { evidenceId: "e1111111111", title: "10-Q" }]]),
      dimensions: new Map([["businessQuality", { score: 8 }]]),
      seenIds: new Set(["e1111111111"]),
    },
    output: {
      refused: new Map([["item-1", 2]]),
    },
  };

  const restored = unpackState<typeof outcome>(packState(outcome));
  assert.ok(restored.state.evidence instanceof Map);
  assert.ok(restored.state.dimensions instanceof Map);
  assert.ok(restored.state.seenIds instanceof Set);
  assert.ok(restored.output.refused instanceof Map);
  assert.deepEqual([...restored.state.evidence.values()], [{ evidenceId: "e1111111111", title: "10-Q" }]);
  assert.equal(restored.state.dimensions.get("businessQuality")?.score, 8);
  assert.equal(restored.state.seenIds.has("e1111111111"), true);
  assert.equal(restored.output.refused.get("item-1"), 2);
});

test("unpackState stays backward-compatible with legacy plain-JSON outcomes", () => {
  const legacy = JSON.stringify({ reason: "finished", turns: 3, spent: 500, state: { ok: true } });
  const parsed = unpackState<{ reason: string; turns: number; spent: number; state: { ok: boolean } }>(legacy);
  assert.deepEqual(parsed, { reason: "finished", turns: 3, spent: 500, state: { ok: true } });
});

test("PiRuntime persists and parses pi_runtime_runs.outcome via packState/unpackState", () => {
  const source = readFileSync(new URL("./runtime.ts", import.meta.url), "utf8");
  assert.match(source, /\bpackState\(outcome\)/);
  assert.match(source, /\bunpackState<PiRuntimeOutcome/);
  assert.doesNotMatch(source, /\bJSON\.stringify\(\s*outcome\s*\)/);
  assert.doesNotMatch(source, /\bJSON\.parse\(\s*\w+\.outcome\s*\)/);
});
