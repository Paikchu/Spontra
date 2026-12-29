import type { CheckInput, CheckResult, Observation } from "./check.ts";
import { nextRun, planTask, TaskInputError, taskTitle, type ScheduledTask, type TaskCommand, type TaskPlan, type TaskStatus } from "./plan.ts";

type TaskRow = {
  task_id: string;
  status: TaskStatus;
  plan_json: string;
  schedule_id: string | null;
  next_run_at: number | null;
  scheduled_for: number | null;
  created_at: number;
  started_at: number;
  updated_at: number;
  last_run_at: number | null;
  last_notified_at: number | null;
  last_outcome: ScheduledTask["lastOutcome"];
  failures: number;
  observation_json: string;
};

export type TaskNotice = {
  taskId: string;
  eventKey: string;
  title: string;
  summary: string;
  links?: CheckResult["links"];
  ticker: string | null;
};
type Delivery = { briefingId: string; threadItemId: string };
type Host = {
  db(): SqlStorage;
  transaction<T>(callback: () => T): T;
  arm(id: string, when: number): Promise<string>;
  cancel(scheduleId: string): Promise<unknown>;
  validate(plan: TaskPlan): Promise<Observation | undefined>;
  check(input: CheckInput): Promise<CheckResult>;
  deliver(notice: TaskNotice): Delivery | null;
  now(): number;
};

export function ensureScheduledTasks(db: SqlStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_scheduled_tasks (
    task_id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL, plan_json TEXT NOT NULL, schedule_id TEXT, next_run_at INTEGER,
    scheduled_for INTEGER, created_at INTEGER NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    last_run_at INTEGER, last_notified_at INTEGER, last_outcome TEXT,
    failures INTEGER NOT NULL DEFAULT 0, observation_json TEXT NOT NULL DEFAULT '{}'
  )`);
}

function view(row: TaskRow): ScheduledTask {
  const plan: TaskPlan = JSON.parse(row.plan_json);
  const iso = (ms: number | null) => ms == null ? null : new Date(ms).toISOString();
  return {
    ...plan, taskId: row.task_id, title: taskTitle(plan.source), status: row.status,
    createdAt: new Date(row.created_at).toISOString(), nextRunAt: iso(row.next_run_at),
    lastRunAt: iso(row.last_run_at), lastNotifiedAt: iso(row.last_notified_at),
    lastOutcome: row.last_outcome, failures: row.failures,
  };
}

export class ScheduledTasks {
  private readonly host: Host;
  private readonly running = new Map<string, AbortController>();

  constructor(host: Host) {
    this.host = host;
  }

  private read(id: string) {
    return this.host.db().exec<TaskRow>("SELECT * FROM user_scheduled_tasks WHERE task_id=?", id).toArray()[0];
  }

  list(): ScheduledTask[] {
    return this.host.db().exec<TaskRow>(`SELECT * FROM user_scheduled_tasks WHERE status!='cancelled'
      ORDER BY status='completed', updated_at DESC LIMIT 15`).toArray().map(view);
  }

  private async arm(id: string, at: number) {
    try { return await this.host.arm(id, at); }
    catch { throw new TaskInputError("暂时无法注册执行时间，请稍后重试。"); }
  }

  private async cancel(id: string | null) {
    // A late callback checks its schedule ID before reading or committing.
    if (!id) return;
    this.running.get(id)?.abort();
    await this.host.cancel(id).catch(() => undefined);
  }

  async manage(command: TaskCommand, messageId: string, timezone: string, signal?: AbortSignal) {
    const { operation, taskId } = command;
    const db = this.host.db();
    signal?.throwIfAborted();
    if (!["create", "update"].includes(operation) && Object.keys(command).some(k => k !== "operation" && k !== "taskId")) {
      throw new TaskInputError("只有创建或修改任务时才能指定新的条件和时间。");
    }
    if (operation === "list") return { tasks: this.list() };
    if (operation === "create" ? taskId : !taskId) throw new TaskInputError("请先列出任务，核对任务编号。");
    const old = taskId ? this.read(taskId) : undefined;
    if (taskId && (!old || old.status === "cancelled" || old.status === "completed")) {
      throw new TaskInputError("未找到可修改的任务，请先查看定时任务。");
    }
    if (old && (operation === "pause" || operation === "cancel")) {
      db.exec(`UPDATE user_scheduled_tasks SET status=?, schedule_id=NULL, next_run_at=NULL,
        scheduled_for=NULL, updated_at=? WHERE task_id=?`,
      operation === "pause" ? "paused" : "cancelled", this.host.now(), old.task_id);
      const task = view(this.read(old.task_id)!);
      await this.cancel(old.schedule_id);
      return { task };
    }
    if (operation === "resume" && old?.status !== "paused") throw new TaskInputError("只有暂停的任务才能恢复。");
    const previous: TaskPlan | undefined = old && JSON.parse(old.plan_json);
    const plan = planTask(command, timezone, previous);
    const encoded = JSON.stringify(plan);
    const prior = () => db.exec<TaskRow>(`SELECT * FROM user_scheduled_tasks WHERE client_message_id=?
      OR (status IN ('active','paused') AND plan_json=?) LIMIT 1`, messageId, encoded).toArray()[0];
    const checkQuota = () => {
      const counts = db.exec<{ open: number; recent: number }>(`SELECT count(*) FILTER (WHERE status IN ('active','paused')) AS open,
        count(*) FILTER (WHERE created_at>?) AS recent FROM user_scheduled_tasks`, this.host.now() - 86_400_000).toArray()[0]!;
      if (counts.open >= 10 || counts.recent >= 24) throw new TaskInputError("最多保留 10 个未结束的任务，每 24 小时最多新建 24 个。");
    };
    if (!old) {
      const duplicate = prior();
      if (duplicate) return { task: view(duplicate), existing: true };
      checkQuota();
    }
    const baseline = JSON.stringify(await this.host.validate(plan) ?? {});
    signal?.throwIfAborted();
    const now = this.host.now();
    const id = old?.task_id ?? "tsk_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const active = operation !== "update" || old?.status !== "paused";
    // A failed one-off has no future slot. Explicitly resuming it retries the
    // original check, while a manually paused reminder needs a new time.
    const retryOnce = operation === "resume" && old?.failures && plan.schedule.kind === "once";
    const retryAt = Math.ceil(now / 1000) * 1000 + 3000;
    const due = retryOnce && (!plan.until || retryAt <= Date.parse(plan.until))
      ? retryAt : active ? nextRun(plan, now) : null;
    if (active && !due) throw new TaskInputError("指定时间已过或截止前没有执行时间，请调整时间。");
    // Install the wake first. Registration failure leaves the old task intact.
    const wake = due ? await this.arm(id, due) : null;
    try {
      signal?.throwIfAborted();
      if (!old) {
        const duplicate = prior();
        if (duplicate) {
          await this.cancel(wake);
          return { task: view(duplicate), existing: true };
        }
        checkQuota();
        db.exec(`INSERT INTO user_scheduled_tasks
          (task_id,client_message_id,status,plan_json,schedule_id,next_run_at,scheduled_for,created_at,started_at,updated_at,observation_json)
          VALUES (?,?,'active',?,?,?,?,?,?,?,?)`, id, messageId, encoded, wake, due, due, now, now, now, baseline);
      } else {
        const current = this.read(id);
        if (!current || current.schedule_id !== old.schedule_id || current.status !== old.status || current.plan_json !== old.plan_json) {
          throw new TaskInputError("任务状态已变化，请重新查看。");
        }
        const changed = JSON.stringify(previous?.source) !== JSON.stringify(plan.source);
        db.exec(`UPDATE user_scheduled_tasks SET status=?, plan_json=?, schedule_id=?, next_run_at=?, scheduled_for=?,
          started_at=?, updated_at=?, failures=0, observation_json=?, last_run_at=?, last_outcome=?, last_notified_at=?
          WHERE task_id=?`, active ? "active" : "paused", encoded, wake, due, due,
        changed || operation === "resume" ? now : old.started_at, now, changed ? baseline : old.observation_json,
        changed ? null : old.last_run_at, changed ? null : old.last_outcome, changed ? null : old.last_notified_at, id);
      }
    } catch (error) {
      await this.cancel(wake);
      throw error;
    }
    const task = view(this.read(id)!);
    await this.cancel(old?.schedule_id ?? null);
    return { task };
  }

  async fire(id: string, scheduleId: string): Promise<Delivery | null> {
    const row = this.read(id);
    if (!row || row.status !== "active" || row.schedule_id !== scheduleId || !row.next_run_at ||
      row.next_run_at > this.host.now() || this.running.has(scheduleId)) return null;
    const controller = new AbortController();
    this.running.set(scheduleId, controller);
    try {
      return await this.execute(row, scheduleId, controller.signal);
    } finally {
      this.running.delete(scheduleId);
    }
  }

  private async execute(row: TaskRow, scheduleId: string, signal: AbortSignal): Promise<Delivery | null> {
    const plan: TaskPlan = JSON.parse(row.plan_json);
    const id = row.task_id;
    const current = () => this.read(id)?.schedule_id === scheduleId;
    const expired = () => plan.until && Date.parse(plan.until) < this.host.now();
    if (expired()) {
      this.host.db().exec(`UPDATE user_scheduled_tasks SET status='completed', schedule_id=NULL,
        next_run_at=NULL, scheduled_for=NULL, updated_at=? WHERE task_id=?`, this.host.now(), id);
      return null;
    }
    const previous: Observation = JSON.parse(row.observation_json);
    const runId = `${id}_${row.next_run_at}`;
    const result = await this.host.check({
      plan, startedAt: row.started_at, now: this.host.now(), previous, runId, signal,
    }).catch(() => null);
    if (!current()) return null;
    const now = this.host.now();
    const failures = result ? 0 : row.failures + 1;
    // Keep the original slot across retries, so a transient outage doesn't
    // shift every future check or replay a backlog of missed occurrences.
    const retry = [5, 15][failures - 1];
    let due = result ? (plan.stopAfterMatch && result.matched ? null : nextRun(plan, now, row.scheduled_for!))
      : retry ? Math.ceil(now / 1000) * 1000 + retry * 60_000 : null;
    if (plan.until && due && due > Date.parse(plan.until)) due = null;
    let status: TaskStatus = due ? "active" : result || expired() ? "completed" : "paused";
    let wake: string | null = null;
    if (due) {
      try { wake = await this.arm(id, due); }
      catch { status = "paused"; due = null; }
    }
    // Pause/cancel/update can interleave with either network or scheduler I/O.
    if (!current()) {
      await this.cancel(wake);
      return null;
    }
    const announce = result && (result.matched || plan.notify === "always");
    const problem = status === "paused" || (!result && !due);
    const notice = announce || problem;
    try {
      return this.host.transaction(() => {
        this.host.db().exec(`UPDATE user_scheduled_tasks SET status=?, schedule_id=?, next_run_at=?, scheduled_for=?,
          updated_at=?, last_run_at=?, last_notified_at=?, last_outcome=?, failures=?, observation_json=? WHERE task_id=?`,
        status, wake, due, result ? due : row.scheduled_for, now, now, notice ? now : row.last_notified_at,
        !result || problem ? "error" : announce ? "notified" : "quiet", failures,
        result ? JSON.stringify(result.observation) : row.observation_json, id);
        if (!notice) return null;
        const summary = [
          announce ? result.summary : "",
          problem ? (result ? "未能安排下次检查。" : "暂时无法完成核查，不能判断是否有变化。") : "",
          status === "paused" ? "任务已暂停，可在聊天中恢复。" : "",
          status === "completed" ? "本任务已结束。" : "",
        ].filter(Boolean).join("\n");
        return this.host.deliver({
          taskId: id,
          eventKey: "scheduled-task:" + runId, title: plan.source.kind === "reminder" ? "投资提醒" : taskTitle(plan.source), summary,
          links: announce ? result.links : undefined, ticker: "ticker" in plan.source ? plan.source.ticker : null,
        });
      });
    } catch (error) {
      await this.cancel(wake);
      throw error;
    }
  }
}
