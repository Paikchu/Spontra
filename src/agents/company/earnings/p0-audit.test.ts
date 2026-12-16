import assert from "node:assert/strict";
import test from "node:test";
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
