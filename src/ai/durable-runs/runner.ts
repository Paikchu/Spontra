import { Agent } from "agents";
import type { AnalysisEnv } from "../../operations.ts";
import { withRuns, type RunKind } from "./binding.ts";
import { invoke, type Journal, type RunState, type RunStatus, type StepRecord } from "./engine.ts";
import { PiRuntime, type PiAgentLoader, type PiResumeRequest, type PiResumeResult } from "../pi/runtime.ts";
import { piModelIds } from "../pi/model.ts";
import type { PiRuns } from "../pi/runs.ts";
import { BUSY_RECHECK_MS, isBusy, lostWake } from "./wakes.ts";

type RunRow = { kind: RunKind; id: string; params: string; created_at: number; status: RunStatus; error: string | null; output: string | null };
/** What a connected client (the admin, a chat) sees of the run, kept current with every wake. */
export type RunView = { kind: RunKind | null; id: string | null; status: RunStatus | null; step: string | null; updatedAt: string | null };
const FINAL = new Set<RunStatus>(["complete", "errored", "terminated"]);
const OUTPUT_LIMIT = 1024 * 1024;
/** Longer than one invocation can live, so the wake set before a run only fires if that invocation died or hung. */
const WATCHDOG_MS = 16 * 60_000;

/**
 * One durable run on the Agents SDK: the task's params, its status and its step journal in this Agent's SQLite, and
 * the Agent's durable schedule as the only thing that advances it. Every wake replays the task from the top against
 * the journal (engine.ts); a wake that dies without finishing is retried by the schedule.
 */
export class TaskRunner extends Agent<Env, RunView> {
  initialState: RunView = { kind: null, id: null, status: null, step: null, updatedAt: null };
  private readonly cache = new Map<string, StepRecord>();
  private busySince = 0;
  private rewake = false;
  private tables = false;
  /** The run's agent sessions: each Pi session runs through Pure PiHarness + DO Workspace. */
  private readonly pi = new PiRuntime(
    {
      name: () => {
        try { return this.name; }
        catch { return this.ctx.id.toString(); }
      },
      sql: this.ctx.storage.sql,
      storage: this.ctx.storage,
      env: this.env,
    },
    this.loaders(),
    {
      models: () => piModelIds(this.env as unknown as AnalysisEnv),
      isStopped: () => this.row()?.status === "terminated" || this.isTerminatedMarkerSet(),
      // A session that ended wakes the run, which is waiting on it, without waiting for its next check.
      onSettled: () => { void this.wake(Date.now()); },
      scheduleTraceFlush: () => this.schedule(new Date(Date.now() + 1000), "flushPiTraces"),
      scheduleRecovery: () => this.schedule(1, "recoverPiSessions"),
    },
  );
  // PiHarness.onStart opens/resumes sessions. A terminated object must stay inert even on a cold admin read.
  constructor(...args: ConstructorParameters<typeof Agent<Env, RunView>>) {
    super(...args);
    if (this.storedRun()?.status !== "terminated" && !this.isTerminatedMarkerSet()) {
      this.lifecycle.use(this.pi.harness);
    }
  }

  private isTerminatedMarkerSet(): boolean {
    const sql = this.ctx.storage.sql;
    if (!sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='run_flags'").toArray().length) return false;
    return sql.exec<{ v: string }>("SELECT v FROM run_flags WHERE k = 'terminated'").toArray()[0]?.v === "1";
  }

  private markTerminated(): void {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS run_flags (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    sql.exec("INSERT OR REPLACE INTO run_flags (k, v) VALUES ('terminated', '1')");
  }

  private storedRun(): RunRow | undefined {
    const sql = this.ctx.storage.sql;
    if (!sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='run'").toArray().length) return undefined;
    return sql.exec<RunRow>("SELECT kind, id, params, created_at, status, error, output FROM run WHERE k = 1").toArray()[0];
  }

  private loaders(): Record<string, PiAgentLoader> {
    const env = async () => {
      const { companyPolicyEnvironment } = await import("../../foundation/financials/data/company-policy.ts");
      return companyPolicyEnvironment(this.taskEnv());
    };
    return {
      "public-research": async spec => {
        const [{ createPublicResearchPiLoader }, { MACRO_RESEARCH_STRATEGY }, { INDUSTRY_RESEARCH_STRATEGY }, resolvedEnv] = await Promise.all([
          import("../../agents/market/shared/index.ts"),
          import("../../agents/market/macro/index.ts"),
          import("../../agents/market/industry/index.ts"),
          env(),
        ]);
        return createPublicResearchPiLoader({ macro: MACRO_RESEARCH_STRATEGY, industry: INDUSTRY_RESEARCH_STRATEGY })(spec, resolvedEnv);
      },
      filing: async (spec,options) => {
        const [{ filingPiLoader }, resolvedEnv] = await Promise.all([import("../../agents/company/earnings/index.ts"), env()]);
        return filingPiLoader(spec, resolvedEnv, options);
      },
      valuation: async spec => {
        const [{ valuationPiLoader }, resolvedEnv] = await Promise.all([import("../../agents/company/valuation/index.ts"), env()]);
        return valuationPiLoader(spec, resolvedEnv);
      },
      tree: async (spec,options) => {
        const [{ treePiLoader }, resolvedEnv] = await Promise.all([import("../../agents/company/business/index.ts"), env()]);
        return treePiLoader(spec, resolvedEnv, options);
      },
    };
  }

  /** The env a task runs with: the run bindings, and this run's Pi sessions. */
  private taskEnv(): AnalysisEnv {
    const runs: PiRuns = { start: (kind, spec, opening, options) => this.pi.start(kind, spec, opening, options), poll: operationId => this.pi.poll(operationId) };
    return { ...withRuns(this.env as unknown as AnalysisEnv), PI: runs };
  }

  private db() {
    if (!this.tables) {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS run (k INTEGER PRIMARY KEY CHECK (k = 1), kind TEXT NOT NULL, id TEXT NOT NULL, params TEXT NOT NULL,
        created_at INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, output TEXT, updated_at INTEGER NOT NULL,
        wake_id TEXT, wake_at INTEGER)`);
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS steps (name TEXT PRIMARY KEY, record TEXT NOT NULL)");
      this.tables = true;
    }
    return this.ctx.storage.sql;
  }

  private row(): RunRow | undefined {
    return this.db().exec<RunRow>("SELECT kind, id, params, created_at, status, error, output FROM run WHERE k = 1").toArray()[0];
  }

  private setStatus(status: RunStatus, fields: { error?: string; output?: string; step?: string | null } = {}) {
    this.db().exec("UPDATE run SET status = ?, error = ?, output = ?, updated_at = ? WHERE k = 1", status, fields.error ?? null, fields.output ?? null, Date.now());
    this.setState({ ...this.state, status, ...(fields.step !== undefined ? { step: fields.step } : {}), updatedAt: new Date().toISOString() });
  }

  async start(kind: RunKind, id: string, params: unknown, createdAt: number): Promise<void> {
    if (this.row()) throw new Error(`instance.already_exists: ${kind} ${id}`);
    this.db().exec("INSERT INTO run (k, kind, id, params, created_at, status, updated_at) VALUES (1, ?, ?, ?, ?, 'queued', ?)",
      kind, id, JSON.stringify(params ?? null), createdAt, Date.now());
    this.setState({ kind, id, status: "queued", step: null, updatedAt: new Date().toISOString() });
    await this.wake(Date.now());
  }

  async status(): Promise<RunState> {
    const row = this.row();
    if (!row) throw new Error("instance.not_found");
    // Reviving is a repair on the side: a failure there is logged, and the caller still reads the run's state.
    await this.reviveIfLost(row).catch((error: unknown) => console.error(JSON.stringify({ event: "run-revive-failed", kind: row.kind, id: row.id, error: error instanceof Error ? error.message : String(error) })));
    return { status: row.status, ...(row.error ? { error: JSON.parse(row.error) } : {}), ...(row.output ? { output: JSON.parse(row.output) } : {}) };
  }

  async startSession(kind: string, spec: unknown, opening: string, operationId: string): Promise<void> {
    if (this.isTerminatedMarkerSet()) {
      this.ctx.storage.sql.exec("DELETE FROM run_flags WHERE k = 'terminated'");
    }
    await this.pi.start(kind, spec, opening, { operationId });
  }

  /** Resumes an existing Pi session in-place on this Durable Object without clearing `/workspace/`. */
  async resumeSession(operationId: string, opts: PiResumeRequest): Promise<PiResumeResult> {
    return this.pi.resume(operationId, opts);
  }
  /** Legacy stopped-run export: only SQL reads; deliberately independent of report()/status() recovery. */
  async readPublicResearchSession(runId: string, stageName: string) {
    const { publicResearchStageSchema } = await import("../../agents/market/shared/index.ts");
    const stage = publicResearchStageSchema.parse(stageName), row = this.storedRun();
    if (!/^public-[a-f0-9]{40}$/.test(runId) || row?.kind !== "PUBLIC_RESEARCH_WORKFLOW" || row.id !== runId) throw new Error("Research run identity mismatch");
    if (row.status !== "terminated") throw new Error("Legacy storage export requires a terminated research runner");
    const session = this.pi.readEndedSession(`${runId}:${stage}`);
    if (!session) return null;
    if (session.kind !== "public-research") throw new Error("Research session kind mismatch");
    const spec = session.spec as { stage?: unknown; run?: { runId?: unknown } };
    if (spec.stage !== stage || spec.run?.runId !== runId) throw new Error("Research session identity mismatch");
    return { runId, status: row.status, session };
  }

  /** Synchronous SQL-only trace export for admin inspection; never wakes or opens PiHarness. */
  readTraceReport() {
    return this.pi.readTraceReport();
  }

  /** Scheduled after a turn ends: a wake of its own, whose trace is live, writes the turns' spans. */
  flushPiTraces() { this.pi.flushTraces(); }

  /** A run its task still polls but nothing will wake again (its last wake died) is woken now. */
  private async reviveIfLost(row: RunRow): Promise<void> {
    if (FINAL.has(row.status) || isBusy(this.busySince, Date.now())) return;
    const pending = this.db().exec<{ wake_id: string | null; wake_at: number | null }>("SELECT wake_id, wake_at FROM run WHERE k = 1").toArray()[0];
    if (!pending) return;
    if (!lostWake(pending.wake_at, Date.now()) && await this.wakeScheduled(pending.wake_id)) return;
    // How the wake was lost: none recorded, recorded but overdue, or recorded and on time but gone from the job queue.
    const lost = !pending.wake_id ? "none" : lostWake(pending.wake_at, Date.now()) ? "overdue" : "vanished";
    if (pending.wake_id) await this.cancelSchedule(pending.wake_id).catch(() => false);
    this.db().exec("UPDATE run SET wake_id = NULL, wake_at = NULL WHERE k = 1");
    console.warn(JSON.stringify({ event: "run-revived", kind: row.kind, id: row.id, lost, wakeAt: pending.wake_at }));
    await this.wake(Date.now());
  }

  /** The run's state and what each of its agent sessions did, turn by turn. */
  async report() {
    // Reading a run with an open session also repairs its wake: an alarm killed mid-run (a deploy) is retried and then
    // dropped, which leaves pi and the schedule with nothing to wake them; a check of its own settles a session that ended.
    let alarm: { at: number | null; rearmed: boolean } | null = null;
    if (this.pi.sessionsReport().some(s => s.active)) {
      // Read before the recovery below is scheduled, which arms an alarm of its own.
      const at = await this.ctx.storage.getAlarm();
      const hasRecovery = this.getSchedules().some(s => s.callback === "recoverPiSessions");
      if (!hasRecovery) {
        await this.schedule(1, "recoverPiSessions");
      }
      const rearm = at === null || at < Date.now() - 60_000;
      if (rearm) await this.ctx.storage.setAlarm(Date.now() + 1000);
      alarm = { at, rearmed: rearm };
      if (rearm) console.warn(JSON.stringify({ event: "run-alarm-rearmed", name: this.name, was: at }));
    }
    const row = this.row();
    // Admin polls use report(), not status(): restore the task replay wake as well as Pi's own alarm.
    if (row) await this.reviveIfLost(row).catch((error: unknown) => console.error(JSON.stringify({ event: "run-revive-failed", kind: row.kind, id: row.id, error: error instanceof Error ? error.message : String(error) })));
    const wake = this.db().exec<{ wake_id: string | null; wake_at: number | null }>("SELECT wake_id, wake_at FROM run WHERE k = 1").toArray()[0] ?? null;
    return { wake, status: row?.status ?? null, error: row?.error ? JSON.parse(row.error) as unknown : null, step: this.state.step, updatedAt: this.state.updatedAt, sessions: this.pi.sessionsReport(), sdkUsage: await this.pi.usageReport(), alarm };
  }

  /** Scheduled by a read: settles and delivers the sessions whose run ended unsettled (pi/runtime.ts recoverEnded). */
  async recoverPiSessions() {
    if (this.storedRun()?.status === "terminated" || this.isTerminatedMarkerSet()) return;
    const outcome = await this.pi.recoverEnded().catch((error: unknown) => [{ operationId: "", state: `failed: ${error instanceof Error ? error.message : String(error)}` }]);
    console.log(JSON.stringify({ event: "pi-recovery", outcome }));
  }

  async terminate(): Promise<void> {
    const row = this.row();
    if (row && FINAL.has(row.status) && row.status !== "terminated") return;
    this.markTerminated();
    if (row) this.setStatus("terminated", { error: JSON.stringify({ name: "Terminated", message: "terminated" }) });
    try { await this.pi.abortActive(); }
    finally {
      for (const schedule of this.getSchedules()) await this.cancelSchedule(schedule.id);
      this.db().exec("UPDATE run SET wake_id = NULL, wake_at = NULL WHERE k = 1");
    }
  }

  /**
   * The run's next wake. One wake is pending at a time: an earlier one already pending stands, a later one is replaced,
   * so a session that settles early brings the wake forward instead of starting a second chain of wakes.
   */
  private async wake(at: number): Promise<void> {
    const row = this.row();
    if (row && FINAL.has(row.status)) return;
    const pending = this.db().exec<{ wake_id: string | null; wake_at: number | null }>("SELECT wake_id, wake_at FROM run WHERE k = 1").toArray()[0];
    if (!pending) return;
    // The recorded wake stands only while its schedule still exists: an alarm whose invocation was cancelled is gone
    // from the job queue though its id is still recorded, and trusting that id leaves the run with no wake at all.
    if (pending.wake_id && pending.wake_at !== null && pending.wake_at <= at && await this.wakeScheduled(pending.wake_id)) return;
    if (pending.wake_id) await this.cancelSchedule(pending.wake_id).catch(() => false);
    const schedule = await this.schedule(new Date(at), "advance");
    const current = this.row();
    if (current && FINAL.has(current.status)) { await this.cancelSchedule(schedule.id); return; }
    this.db().exec("UPDATE run SET wake_id = ?, wake_at = ? WHERE k = 1", schedule.id, at);
  }

  /** Whether the recorded wake is still in the Agent's job queue. */
  private async wakeScheduled(id: string | null): Promise<boolean> {
    if (!id) return false;
    return !!await this.getScheduleById(id).catch(() => undefined);
  }

  /** One wake: replays the task, runs what is due, and schedules the next wake or records how the run ended. */
  async advance(): Promise<void> {
    // The wake that is due is this one; a later one still pending keeps its place.
    this.db().exec("UPDATE run SET wake_id = NULL, wake_at = NULL WHERE k = 1 AND wake_at <= ?", Date.now());
    const row = this.row();
    if (!row || FINAL.has(row.status)) return;
    // A wake that finds one running looks again soon: the first may be gone, and this wake was the only one pending.
    if (isBusy(this.busySince, Date.now())) { this.rewake = true; await this.wake(Date.now() + BUSY_RECHECK_MS); return; }
    this.busySince = Date.now();
    this.rewake = false;
    try {
      await this.wake(Date.now() + WATCHDOG_MS);
      this.setStatus("running");
      const { RUN_TASKS } = await import("./tasks.ts");
      const task = RUN_TASKS[row.kind];
      const env = this.taskEnv();
      const params = JSON.parse(row.params) as never;
      const outcome = await invoke(this.journal(), (step) => task(params, { env, step, id: row.id, timestamp: new Date(row.created_at) }));
      // Terminated while the step ran: the outcome is dropped.
      if (this.row()?.status === "terminated") return;
      if (outcome.kind === "yield") {
        this.setStatus(outcome.waiting ? "waiting" : "running");
        await this.wake(this.rewake ? Date.now() : outcome.at);
      } else if (outcome.kind === "complete") {
        const output = JSON.stringify(outcome.output ?? null);
        this.setStatus("complete", { output: output.length > OUTPUT_LIMIT ? JSON.stringify({ truncated: true }) : output, step: null });
        this.cache.clear();
      } else {
        this.setStatus("errored", { error: JSON.stringify(outcome.error) });
        console.error(JSON.stringify({ event: "run-errored", kind: row.kind, id: row.id, error: outcome.error.message.slice(0, 500) }));
      }
    } finally { this.busySince = 0; }
  }

  private journal(): Journal {
    return {
      step: (name) => {
        const cached = this.cache.get(name);
        if (cached) return cached;
        const stored = this.db().exec<{ record: string }>("SELECT record FROM steps WHERE name = ?", name).toArray()[0];
        const record = stored ? JSON.parse(stored.record) as StepRecord : undefined;
        if (record) this.cache.set(name, record);
        return record;
      },
      save: (record) => {
        this.db().exec("INSERT OR REPLACE INTO steps (name, record) VALUES (?, ?)", record.name, JSON.stringify(record));
        this.cache.set(record.name, record);
        if (record.done) this.setState({ ...this.state, step: record.name, updatedAt: new Date().toISOString() });
      },
    };
  }
}
