import assert from "node:assert/strict";
import test from "node:test";
import { parseJson } from "./d1-support.ts";

test("parseJson parses valid JSON with and without fallback", () => {
  assert.deepEqual(parseJson<{ a: number }>('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJson<{ a: number }>('{"a":1}', { a: 0 }), { a: 1 });
  assert.deepEqual(parseJson<string[]>('["x","y"]', []), ["x", "y"]);
  assert.equal(parseJson<number>("42"), 42);
  assert.equal(parseJson<boolean>("false", true), false);
});

test("parseJson preserves JSON null even when a non-null fallback is provided", () => {
  assert.equal(parseJson<{ a: number } | null>("null", { a: 1 }), null);
  assert.equal(parseJson<string | null>("null"), null);
});

test("parseJson returns null without fallback on invalid, empty, or nullish input", () => {
  assert.equal(parseJson("{invalid"), null);
  assert.equal(parseJson(""), null);
  assert.equal(parseJson(null), null);
  assert.equal(parseJson(undefined), null);
});

test("parseJson returns fallback on invalid, empty, or nullish input", () => {
  const fallback = { ok: false };
  assert.deepEqual(parseJson("{invalid", fallback), fallback);
  assert.deepEqual(parseJson("", fallback), fallback);
  assert.deepEqual(parseJson(null, fallback), fallback);
  assert.deepEqual(parseJson(undefined, fallback), fallback);
});

test("parseJson preserves exact falsy fallback values", () => {
  assert.equal(parseJson<number>("{invalid", 0), 0);
  assert.equal(parseJson<number>("", 0), 0);
  assert.equal(parseJson<boolean>(null, false), false);
  assert.equal(parseJson<string>(undefined, ""), "");
  assert.equal(parseJson<string | null>("{invalid", null), null);
  assert.equal(parseJson<string | undefined>("{invalid", undefined), undefined);
});
