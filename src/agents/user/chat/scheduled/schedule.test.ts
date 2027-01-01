import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { checkScheduledTask, type CheckInput, type CheckResult } from "./check.ts";
import { nextRun, planTask, taskCommand, type TaskCommand, type TaskPlan } from "./plan.ts";
import { ensureScheduledTasks, ScheduledTasks, type TaskNotice } from "./store.ts";
import type { AnalysisEnv } from "../../../../operations.ts";

const source = { kind: "price", ticker: "TEST", operator: "lt", threshold: 100 } as const;
const request: TaskCommand = { operation: "create", source, schedule: { kind: "interval", minutes: 60 } };
const start = Date.parse("2026-01-07T15:00:00Z");
const minute = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...params: SQLInputValue[]) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
  ensureScheduledTasks(sql);
  const wakes = new Map<string, { taskId: string; at: number }>();
  const notices: TaskNotice[] = [];
  const calls: CheckInput[] = [];
  let serial = 0;
  const host = {
    time: start,
    price: 99,
    now() { return host.time; },
    db: () => sql,
    transaction<T>(fn: () => T) {
      db.exec("BEGIN");
      try {
        const value = fn();
        db.exec("COMMIT");
        return value;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async arm(taskId: string, at: number) {
      const id = "wake-" + ++serial;
      wakes.set(id, { taskId, at });
      return id;
    },
    async cancel(id: string) { return wakes.delete(id); },
    async validate() { return undefined; },
    async check(input: CheckInput): Promise<CheckResult> {
      calls.push(input);
      return checkScheduledTask({} as AnalysisEnv, input, "user", async () =>
        Response.json({ chart: { result: [{ meta: { symbol: "TEST", regularMarketTime: input.now / 1000,
          currency: "USD", regularMarketPrice: host.price } }] } }));
    },
    deliver(notice: TaskNotice) {
      notices.push(notice);
      return { briefingId: "brief", threadItemId: "message" };
    },
  };
  const tasks = new ScheduledTasks(host);
  const manage = (cmd = request, message = crypto.randomUUID() as string) => tasks.manage(cmd, message, "Asia/Shanghai");
  const next = () => {
    const [id, wake] = [...wakes][0]!;
    host.time = wake.at;
    wakes.delete(id);
    return () => tasks.fire(wake.taskId, id);
  };
  return { db, host, tasks, manage, next, wakes, notices, calls };
}

test("calendar follows user wall time through DST, including skipped and repeated times", () => {
  const calendar = (time: string, weekdays?: number[], zone = "America/New_York") =>
    planTask({ ...request, schedule: { kind: "calendar", time, weekdays } }, zone);
  const at = (plan: TaskPlan, after: string) => iso(nextRun(plan, Date.parse(after))!);
  assert.equal(at(calendar("09:30", [1, 2, 3, 4, 5]), "2026-03-06T14:30:00Z"), "2026-03-09T13:30:00.000Z");
  assert.equal(at(calendar("02:30"), "2026-03-08T03:00:00Z"), "2026-03-09T06:30:00.000Z");
  assert.equal(at(calendar("01:30"), "2026-11-01T04:00:00Z"), "2026-11-01T05:30:00.000Z");
  assert.equal(at(calendar("01:30"), "2026-11-01T05:30:00Z"), "2026-11-02T06:30:00.000Z");
  assert.equal(at(calendar("00:05", [1], "Pacific/Kiritimati"), "2026-01-04T10:00:00Z"), "2026-01-04T10:05:00.000Z");
  assert.equal(at(calendar("09:15", [5], "Asia/Shanghai"), "2026-12-31T03:00:00Z"), "2027-01-01T01:15:00.000Z");
});

test("rejects unsupported instructions, private search terms, ambiguous times and unsafe frequencies", () => {
  for (const bad of [
    { schedule: { kind: "calendar", time: "24:30" } },
    { schedule: { kind: "once", at: "2026-12-31T13:30" } },
    { schedule: { kind: "interval", minutes: 14 } },
    { source: { kind: "trade", ticker: "TEST" } },
    { source: { kind: "sec", ticker: "TEST", forms: ["unknown"] } },
    { source: { kind: "web", query: "my account owner@example.org", condition: "new data" } },
    { source: { kind: "web", query: "oops", condition: "我的持仓成本" } },
    { source: { ...source, url: "https://example.org" } },
    { taskId: "wrong" }, { userId: "other" },
  ]) assert.equal(taskCommand.safeParse({ ...request, ...bad }).success, false);
  assert.throws(() => planTask({ ...request, timezone: "Invalid/Zone" }, "UTC"), /时区/);
  assert.throws(() => planTask({ ...request, source: { ...source, threshold: undefined } }, "UTC"), /方向/);
  assert.throws(() => planTask({ ...request, source: { kind: "web", query: "retail", condition: "new data" },
    schedule: { kind: "interval", minutes: 30 } }, "UTC"), /一小时/);
});

test("replays and repeated create calls resolve to one durable task with a single wake", async t => {
  const { host, manage, wakes, tasks, notices } = fixture(t);
  const first = await manage(request, "create-once");
  const { taskId } = first.task!;
  assert.equal((await manage(request, "create-once")).task?.taskId, taskId);
  assert.equal((await manage()).existing, true);
  assert.equal(wakes.size, 1);
  assert.deepEqual(new ScheduledTasks(host).list(), tasks.list());
  const [[id, { at }]] = wakes;
  assert.equal(await tasks.fire(taskId, id), null);
  host.time = at;
  wakes.delete(id);
  const restarted = new ScheduledTasks(host);
  await Promise.all([restarted.fire(taskId, id), restarted.fire(taskId, id)]);
  await restarted.fire(taskId, id);
  assert.equal(notices.length, 1);
  assert.equal(wakes.size, 1);
  assert.equal(restarted.list()[0].nextRunAt, iso(at + 60 * minute));
  assert.equal(restarted.list()[0].lastNotifiedAt, iso(at));
});

test("price alerts rearm after recovery, explicit reports always deliver, no catch-up storm", async t => {
  const { host, manage, tasks, next, notices } = fixture(t);
  const { taskId } = (await manage()).task!;
  for (const price of [102, 100, 99, 98, 101, 97]) {
    host.price = price;
    await next()();
  }
  assert.deepEqual(notices.map(n => n.summary.split("美")[0].trim()), [
    "TEST 常规交易时段最近报价为 99", "TEST 常规交易时段最近报价为 97",
  ]);
  await manage({ operation: "update", taskId, notify: "always" });
  const fire = next();
  host.time += 131 * minute;
  await fire();
  assert.equal(notices.length, 3);
  assert.equal(tasks.list()[0].nextRunAt, iso(host.time + 49 * minute));
});

test("an update that cannot be scheduled preserves the old plan and cancellation fences late work", async t => {
  const { host, manage, tasks, next, notices, wakes } = fixture(t);
  const { taskId } = (await manage()).task!;
  const original = tasks.list();
  const arm = host.arm;
  host.arm = async () => { throw Error("schedule unavailable"); };
  await assert.rejects(manage({ operation: "update", taskId, schedule: { kind: "interval", minutes: 30 } }), /注册/);
  assert.deepEqual(tasks.list(), original);
  host.arm = arm;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const check = host.check;
  let cancelled = false;
  host.check = async input => {
    input.signal?.addEventListener("abort", () => { cancelled = true; });
    await pending;
    return check(input);
  };
  const run = next()();
  await manage({ operation: "cancel", taskId });
  assert.ok(cancelled);
  release();
  await run;
  assert.deepEqual(tasks.list(), []);
  assert.equal(notices.length, 0);
  assert.equal(wakes.size, 0);
});

test("a change while the next timer is being registered cannot resurrect a paused task", async t => {
  const { host, manage, tasks, next, notices, wakes } = fixture(t);
  const { taskId } = (await manage()).task!;
  const arm = host.arm;
  host.arm = async (id, at) => {
    await manage({ operation: "pause", taskId });
    return arm(id, at);
  };
  await next()();
  assert.equal(tasks.list()[0].status, "paused");
  assert.equal(notices.length, 0);
  assert.equal(wakes.size, 0);
  await assert.rejects(manage({ operation: "resume", taskId, source: { ...source, threshold: 500 } }), /修改任务/);
});

test("when a delivery fails the task and observation roll back together, allowing a single retry", async t => {
  const { host, manage, tasks, next, notices, wakes } = fixture(t);
  await manage();
  const before = tasks.list();
  const deliver = host.deliver;
  host.deliver = () => { throw Error("inbox failed"); };
  const fire = next();
  await assert.rejects(fire(), /inbox failed/);
  assert.deepEqual(tasks.list(), before);
  assert.equal(wakes.size, 0);
  host.deliver = deliver;
  await fire();
  await fire();
  assert.equal(notices.length, 1);
  assert.equal(wakes.size, 1);
});

test("two delayed retries keep a failed observation separate from no change, then pause once", async t => {
  const { host, manage, tasks, next, notices, wakes } = fixture(t);
  const { taskId } = (await manage()).task!;
  const check = host.check;
  host.check = async () => { throw Error("private error text"); };
  for (const retryMinutes of [5, 15]) {
    await next()();
    const task = tasks.list()[0];
    assert.equal(task.lastOutcome, "error");
    assert.equal(task.nextRunAt, iso(host.time + retryMinutes * minute));
    assert.equal(notices.length, 0);
  }
  await next()();
  assert.equal(tasks.list()[0].status, "paused");
  assert.equal(wakes.size, 0);
  assert.equal(notices.length, 1);
  assert.match(notices[0].summary, /无法完成核查/);
  assert.ok(!JSON.stringify(notices).includes("private error text"));
  host.check = check;
  await manage({ operation: "resume", taskId });
  await next()();
  assert.equal(notices.length, 2);
  assert.equal(tasks.list()[0].failures, 0);
});

test("one-off checks complete even without a match, recurring checks can stop on first hit or expiry", async t => {
  const { host, tasks, manage, next, notices, wakes } = fixture(t);
  await assert.rejects(manage({ ...request, schedule: { kind: "once", at: iso(start) } }), /已过/);
  const once = (await manage({ ...request, schedule: { kind: "once", at: iso(start + 1000) } })).task!;
  host.price = 101;
  await next()();
  assert.equal(tasks.list().find(x => x.taskId === once.taskId)?.status, "completed");
  assert.equal(wakes.size, 0);
  assert.match(notices[0].summary, /未达到/);
  await manage({ ...request, stopAfterMatch: true });
  await next()();
  assert.equal(notices.length, 1);
  host.price = 98;
  await next()();
  assert.equal(notices.length, 2);
  assert.equal(wakes.size, 0);
  await manage({ ...request, until: iso(host.time + 61 * minute) });
  const fire = next();
  host.time += 2 * minute;
  await fire();
  assert.equal(notices.length, 2);
  assert.equal(wakes.size, 0);
  assert.ok(tasks.list().every(task => task.status === "completed"));
});

test("outages do not move the interval phase or reset an existing price condition", async t => {
  const { host, tasks, manage, next, notices } = fixture(t);
  await manage();
  await next()();
  const check = host.check;
  host.check = async () => { throw Error("feed down"); };
  await next()();
  host.check = check;
  await next()();
  assert.equal(tasks.list()[0].lastOutcome, "quiet");
  assert.equal(tasks.list()[0].nextRunAt, iso(start + 3 * 60 * minute));
  assert.equal(notices.length, 1);
});

test("cannot race the per-user task limit or leave an unregistered alarm", async t => {
  const { tasks, manage, wakes } = fixture(t);
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    manage({ ...request, source: { ...source, threshold: i + 5 } })));
  assert.equal(results.filter(r => r.status === "rejected").length, 2);
  assert.equal(tasks.list().length, 10);
  assert.equal(wakes.size, 10);
});

test("a rejected rearm pauses with a truthful notice but does not discard the current finding", async t => {
  const { host, tasks, manage, next, notices } = fixture(t);
  await manage();
  host.arm = async () => { throw Error("offline"); };
  await next()();
  assert.equal(tasks.list()[0].status, "paused");
  assert.match(notices[0].summary, /99 美元/);
  assert.match(notices[0].summary, /未能安排/);
});

test("a failed one-off may be retried on explicit resume without turning into a recurring check", async t => {
  const { host, tasks, manage, next, notices, wakes } = fixture(t);
  const { taskId } = (await manage({ ...request, schedule: { kind: "once", at: iso(start + minute) } })).task!;
  const check = host.check;
  host.check = async () => { throw new Error("timeout"); };
  for (let n = 0; n < 3; n++) await next()();
  assert.equal(tasks.list()[0].status, "paused");
  host.check = check;
  await manage({ operation: "resume", taskId });
  await next()();
  assert.equal(notices.length, 2);
  assert.equal(wakes.size, 0);
  assert.equal(tasks.list()[0].status, "completed");
});
