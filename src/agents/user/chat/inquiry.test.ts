import assert from "node:assert/strict";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import { collectInquiries, ensureInquiryLinks } from "./inquiry.ts";

// Keep the real reader, owner check, pending table and delivery code. Replace
// only the Cloudflare agent lookup, which is unavailable to the Node runner.
const host = "data:text/javascript,export const getAgentByName=(agents,name)=>agents.get(name)";
const resolve: modules.ResolveHookSync = function resolve(id, context, next) {
  if (id === "agents" && context.parentURL?.endsWith("/research/reader.ts")) return { shortCircuit: true, url: host };
  return next(id, context);
};
const hooks = modules.registerHooks?.({ resolve });
if (!hooks) modules.register("data:text/javascript," + encodeURIComponent(`const host=${JSON.stringify(host)};export ${resolve}`));

test("existing status polls expose only live known phases and stop on delivery", async t => {
  t.after(() => hooks?.deregister());
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = { exec(query: string, ...args: SQLInputValue[]) {
    const rows = db.prepare(query).all(...args);
    return { toArray: () => rows };
  } } as unknown as SqlStorage;
  ensureInquiryLinks(sql);
  const owner = "a".repeat(24);
  const a = "pr_" + "1".repeat(32);
  const b = "pr_" + "2".repeat(32);
  const agents = new Map();
  let polls = 0;
  const add = (id: string, read: () => unknown) => {
    db.prepare("INSERT INTO user_inquiries(id,topic,requested_at) VALUES(?,?,?)").run(id, "private", Date.now());
    agents.set("INQUIRY:" + id, { async inquiryStatus(caller: string) {
      polls++;
      return caller === owner ? read() : null;
    } });
  };
  let first: unknown = { status: "pending", phase: "planning", instructions: "secret" };
  let second: unknown = { status: "pending", phase: "collecting" };
  const deliveries: string[] = [];
  const read = (caller = owner) => collectInquiries(sql, { RESEARCH_AGENTS: agents } as unknown as AnalysisEnv,
    caller, id => deliveries.push(id));
  add(a, () => first);
  assert.deepEqual(await read(), new Map([[a, "planning"]]));
  assert.equal(polls, 1);
  add(b, () => { if (second instanceof Error) throw second; return second; });
  assert.deepEqual(await read(), new Map([[a, "planning"], [b, "collecting"]]));
  assert.equal(polls, 3);
  assert.equal((await read("b".repeat(24))).size, 0);
  first = { status: "pending", phase: "raw model text" };
  second = new Error("offline");
  assert.equal((await read()).size, 0);
  first = { status: "pending" };
  second = { status: "pending", phase: "reviewing" };
  assert.deepEqual(await read(), new Map([[b, "reviewing"]]));
  assert.deepEqual(deliveries, []);
  first = { status: "failed", reason: "offline" };
  second = { status: "completed", title: "report", summary: "summary", asOf: "2026-12-01" };
  assert.equal((await read()).size, 0);
  assert.deepEqual(deliveries.sort(), [a, b]);
  const finished = polls;
  assert.equal((await read()).size, 0);
  assert.equal(polls, finished);
  assert.equal(deliveries.length, 2);
});
