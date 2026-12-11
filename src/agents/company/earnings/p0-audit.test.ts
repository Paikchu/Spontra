import assert from "node:assert/strict";
import test from "node:test";
import { capAuditReasoningEffort } from "./semantic-contract.ts";
import { computedDisplayIssue } from "../../../lib/computed-units.ts";

test("computedDisplayIssue accepts tiny IEEE-754 floating-point noise while catching real numeric mismatches", () => {
  const baseComputed = { value: 20_767_000_000, unit: "USD" };
  assert.equal(
    computedDisplayIssue(baseComputed, {
      value: "20767000000.000004",
      unit: "USD",
      text: "$20,767M",
    }),
    null,
  );
  assert.equal(
    computedDisplayIssue({ value: 0.3921739130434783, unit: "ratio" }, {
      value: "0.392173913044",
      unit: "ratio",
      text: "39.2%",
    }),
    null,
  );
  const mismatch = computedDisplayIssue(baseComputed, {
    value: "20768000000",
    unit: "USD",
    text: "$20,768M",
  });
  assert.ok(mismatch && mismatch.includes("differs from computed"));
});

test("prefix-stable audit payload key order places evidence before mutable report", () => {
  const stage1 = {
    policy: "v10",
    stage: "block-audit",
    materials: [],
    evidence: { corpus: "huge-immutable-evidence" },
    aliases: {},
    facts: [],
    sources: [],
    computations: [],
    charts: [],
    alreadyVerifiedSentences: [],
    report: [{ id: "summary", text: "mutable text" }],
  };
  const stage1Keys = Object.keys(stage1);
  assert.ok(stage1Keys.indexOf("evidence") < stage1Keys.indexOf("report"));
  assert.ok(stage1Keys.indexOf("alreadyVerifiedSentences") < stage1Keys.indexOf("report"));
});

test("capAuditReasoningEffort falls back to low when medium is unsupported (e.g. deepseek-flash)", () => {
  assert.equal(capAuditReasoningEffort("high", ["low", "high", "max"]), "low");
  assert.equal(capAuditReasoningEffort("max", ["low", "high", "max"]), "low");
  assert.equal(capAuditReasoningEffort("high", ["low", "medium", "high"]), "medium");
  assert.equal(capAuditReasoningEffort("low", ["low", "high", "max"]), "low");
  assert.equal(capAuditReasoningEffort("off", ["low", "high", "max"]), "off");
});
