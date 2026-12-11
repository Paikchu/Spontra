import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { currentPiTracer, emitTurnSpans, PiTurnTraces, type TurnTrace } from "./tracing.ts";
import { within } from "./within.ts";
import { CompactionTask, createRegistry, GenerationTask, Harness, hook, ProviderDoc, UsageDoc, type ConversationId, type HookApi, type ToolRegistration } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord";
import { PiHarness } from "agents/harness/pi";
import { defaultBudgetLine, fitResult, type Recipe, type TurnRecord } from "../../lib/recipe.ts";
import { CALLS_PER_TURN } from "../tool-loop.ts";
import { runTool, toolSchema, type AnyTool, type ToolOutcome } from "../tools/registry.ts";
import { NATIVE_SEARCH_INSTRUCTION } from "../web-search/native.ts";
import { DeepSeekWebProvider } from "../web-search/deepseek.ts";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../runs/usage.ts";
import { listEndpoints } from "./endpoints.ts";
import { catalogSupportsVision, knownModelChoices, listStoredProviders, resolveModelTarget, resolveProviders } from "../providers/index.ts";
import { formatSandboxMeter } from "../sandbox/bash-tool.ts";
import { packState, unpackState } from "./state.ts";
import { installProviderRequestGate } from "./request-budget.ts";
import { classifyToolHarnessGate, isBudgetLineEscalated, normalizeUsage } from "../runs/article-trace.ts";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import { PI_PROVIDER, installPiModels, piModels, piThinkingLevel, PI_CONTEXT_WINDOW } from "./model.ts";
import type {
  TraceCompaction,
  TraceGuidanceEvent,
  TracePromptContext,
  TraceStep,
  TraceStepBudgetState,
  TraceToolCall,
  TraceToolHarnessMeta,
  TraceToolSpec,
} from "../runs/article-trace-contract.ts";

/**
 * The Pi session host: every agent run (a stage turn, an analysis) is a Pi session on `PiHarness` inside the Agent that
 * owns it. Pi keeps the exchange, its checkpoints and its compaction; this host supplies the recipe: the system prompt,
 * the tools through the existing pipeline (`runTool`: schema, policy, timeout, observation), the budgets, the cost
 * ledger, and the recipe state, stored after every call so a session continues after an eviction.
 *
 * Pi ends a run on a tool round only when every call of the round asks to terminate, so the limits that end a run
 * (turns, wall time, the allowance) are decided before the round's request goes out, and every call of that last round
 * terminates; a settled recipe terminates every call after the one that settled it.
 */

export type PiSessionTrace = {
  operationId: string;
  kind: string;
  model: string;
  effort: string;
  startedAt: string;
  endedAt: string;
  turns: number;
  spent: number;
  capped: boolean;
  promptContext?: TracePromptContext;
  steps: TraceStep[];
};

/** What a host Agent rebuilds from a session's stored spec, on start and again after an eviction. */
export type PiLoaded<S = any> = {
  recipe: Recipe<any, any, S>;
  input: unknown;
  /** Re-attaches what the stored state cannot carry (callbacks). */
  hydrate?(state: S): void;
  providerId?: string;
  model: string;
  effort: string;
  ledger: { kind: string; ticker?: string; runId?: string; userHash?: string; conversationId?: string };
  /** Reserves one model call against the allowances; false ends the run after the current round. It may mark the state. */
  reserve?(state: S, now: number): Promise<boolean>;
  /** Reserve atomically at every provider HTTP send (including retries/compaction), and fail closed on denial.
   * This hard-bounds calls, not token charges: recipe.tokens remains a reported-usage stop threshold. */
  strictBudget?: true;
  /** Returns the unused call reserved at this time, including its original budget day. */
  refund?(state: S, reservedAt: number): Promise<void>;
  record?(entry: TurnRecord): void;
  onToolStart?(name: string, args: unknown): void;
  onSessionTrace?(trace: PiSessionTrace, state: S): Promise<void>;
};
export type PiLoader = (spec: any) => Promise<PiLoaded>;
type Env = {
  DB?: D1Database;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_REVIEW_MODEL?: string;
  PI_MODEL_BASE_URL?: string;
  PI_ACTIVE_MODEL?: string;
  SEC_ANALYSIS_MODEL?: string;
  SEC_REASONING_MODEL?: string;
  AI_PROVIDERS?: string;
  AI_ENDPOINTS?: string;
  SPONTRA_PUBLIC_ORIGIN?: string;
};
/** The owning Agent's SQLite and env. */
type HostAgent = { sql: SqlStorage; env: unknown };

export type PiOutcome<O = unknown> = {
  output: O;
  reason: "finished" | "budget" | "failed" | "interrupted" | "cancelled";
  turns: number;
  asked: string | null;
  /** The allowance, not the turn budget, ended the run. */
  capped: boolean;
  trail: TurnRecord[];
  turnTraces?: TraceStep[];
  promptContext?: TracePromptContext;
  /** Uncached input plus output the session spent. */
  spent: number;
  /** The recipe state the run ended with. */
  state: unknown;
};

export type StoredPiSession = {
  operationId: string; kind: string; spec: unknown; state: unknown; active: false;
  startedAt: number; turns: number; spent: number; capped: boolean; finished: boolean;
  startupPending: boolean;
};

type Binding = {
  conversation: string; session: string; operationId: string; kind: string; spec: unknown;
  loaded: PiLoaded; tools: AnyTool<unknown>[]; system: string; state: unknown;
  startedAt: number; turns: number; quiet: number; said: string;
  lastRound: boolean; capped: boolean; finished: boolean; asked: string | null;
  /** The calls of the round in progress, from the reply that made them; when the request went out. */
  round: RoundCall[]; requestAt: number; spent: number; reservedAt: number | null;
  contextChars: number; inputTokens: number; cachedTokens: number; outputTokens: number;
};
type RoundCall = { id: string; name: string; args: unknown };
type Row = { conversation: string; session: string; operation_id: string; kind: string; spec: string; state: string; started_at: number;
  turns: number; quiet: number; last_round: number; capped: number; finished: number; asked: string | null; round: string | null; spent: number | null;
  startup: string | null; reserved_at: number | null };
type Startup = { phase: "prepared" | "model-set"; opening: string };

const text = (value: string) => [{ type: "text" as const, text: value }];
const parseArgs = (args: unknown): unknown => {
  // DeepSeek may send a call's arguments as one JSON string.
  if (typeof args !== "string") return args;
  try { return JSON.parse(args); } catch { return args; }
};
const WEB_SEARCH = "web_search";
/** How long a check waits for an ended run to resolve before it looks again on a later wake. */
const POLL_WAIT_MS = 20_000;
const PI_TURN_LIMIT = 400;
const PROMPT_CAPTURE_CHARS = 80_000;
const COMPACTION_SUMMARY_CAPTURE_CHARS = 12_000;
const COMPACTION_SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:";

type PendingTurnMeta = {
  pendingCompactions?: TraceCompaction[];
  incomingNudge?: { text: string; quietCount: number; maxQuiet: number };
  beforeRequest?: {
    turn: number;
    budgetState: TraceStepBudgetState;
    limitReasons: string[];
    compactionSummary?: string;
    compactionSummaryTruncated?: boolean;
  };
};

function messageTextOf(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const content = (msg as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => {
    if (!part || typeof part !== "object") return "";
    const rec = part as { type?: unknown; text?: unknown; thinking?: unknown; arguments?: unknown };
    if (typeof rec.text === "string") return rec.text;
    if (typeof rec.thinking === "string") return rec.thinking;
    if (rec.arguments !== undefined) return typeof rec.arguments === "string" ? rec.arguments : JSON.stringify(rec.arguments);
    return "";
  }).join("");
}

function summarizeMessagesContext(messages: readonly unknown[]): {
  messagesCount: number;
  contextChars: number;
  compactionSummary?: string;
  compactionSummaryTruncated?: boolean;
} {
  let contextChars = 0;
  let compactionSummary: string | undefined;
  let compactionSummaryTruncated = false;
  for (const msg of messages) {
    const text = messageTextOf(msg);
    contextChars += text.length;
    const role = (msg as { role?: unknown })?.role;
    if (role === "user" && text.startsWith(COMPACTION_SUMMARY_PREFIX)) {
      const trimmed = text.trim();
      compactionSummaryTruncated = trimmed.length > COMPACTION_SUMMARY_CAPTURE_CHARS;
      compactionSummary = trimmed.slice(0, COMPACTION_SUMMARY_CAPTURE_CHARS);
    }
  }
  return {
    messagesCount: messages.length,
    contextChars,
    ...(compactionSummary !== undefined ? { compactionSummary } : {}),
    ...(compactionSummaryTruncated ? { compactionSummaryTruncated: true } : {}),
  };
}

function limitReasonLabel(code: string): string {
  switch (code) {
    case "provider_allowance_capped": return "外部模型请求配额已耗尽 (capped)";
    case "turn_budget_reached": return "已达到单会话最大轮次预算";
    case "wall_time_budget_reached": return "已达到会话最大运行时长上限";
    case "token_budget_reached": return "已达到会话 Token 消耗预算上限";
    default: return code;
  }
}

export class PiHost {
  readonly registry = createRegistry();
  readonly harness: PiHarness;
  private readonly bindings = new Map<string, Binding>();
  private readonly providerSessions = new Map<string, string>();
  private restored = false;
  private tables = false;
  private readonly starting = new Map<string, Promise<void>>();
  /** Sessions whose afterRun hook is running in this instance; recovery leaves them to it. */
  private readonly ending = new Set<string>();
  private recoveryPending = false;
  /** The model registry Pi was opened with; replaced in place when the admin connects a model. */
  private piRegistry: ReturnType<typeof piModels> | null = null;

  private readonly traces = new PiTurnTraces((turn) => this.recordTurn(turn));
  private traceFlushPending = false;

  constructor(private readonly agent: HostAgent, private readonly loaders: Record<string, PiLoader>,
    private readonly options: { models: () => string[]; isStopped?: () => boolean; onSettled?: (operationId: string) => void; /** Ask for `flushTraces` to run in an invocation of its own. */ scheduleTraceFlush?: () => Promise<unknown>;
      /** Ask for `recoverEnded` to run in an invocation of its own. */ scheduleRecovery?: () => Promise<unknown> }) {
    this.harness = new PiHarness({
      harness: async ({ storage, context, onWake }) => {
        await this.restore();
        await this.mountModels();
        return Harness.open(storage, {
          models: this.piRegistry!, registry: this.registry,
          // Pi idle while a session is still open means its run ended without an answer (a turn limit, a failure), which
          // runs no afterRun hook: the session is settled by recovery instead of waiting for someone to read it.
          onWake: (wake) => { onWake?.(wake); if (!wake.active) this.noticeIdle(); },
          // One call at a time, as the loop ran them; a failed run is withdrawn so its result reads unanswered.
          settings: { toolExecution: "sequential", afterFailedRun: "withdraw" },
        }, context);
      },
      // Every recipe's own budget ends its run first (the last round); pi's limit only backstops a budget that fails, so it
      // sits above the largest budget (a periodic filing's 100 turns). A run pi cuts off at its limit runs no afterRun hook.
      defaults: { model: { provider: PI_PROVIDER, id: options.models()[0]! }, maxTurns: PI_TURN_LIMIT },
    });
  }

  private get env(): Env { return this.agent.env as Env; }

  private db() {
    const sql = this.agent.sql;
    if (!this.tables) {
      sql.exec(`CREATE TABLE IF NOT EXISTS pi_bindings (conversation TEXT PRIMARY KEY, session TEXT NOT NULL, operation_id TEXT NOT NULL,
        kind TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL, started_at INTEGER NOT NULL, turns INTEGER NOT NULL DEFAULT 0,
        quiet INTEGER NOT NULL DEFAULT 0, last_round INTEGER NOT NULL DEFAULT 0, capped INTEGER NOT NULL DEFAULT 0,
        finished INTEGER NOT NULL DEFAULT 0, asked TEXT, round TEXT, active INTEGER NOT NULL DEFAULT 1)`);
      sql.exec("CREATE TABLE IF NOT EXISTS pi_trail (conversation TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (conversation, seq))");
      sql.exec("CREATE TABLE IF NOT EXISTS pi_turn_traces (conversation TEXT NOT NULL, turn INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (conversation, turn))");
      sql.exec("CREATE TABLE IF NOT EXISTS pi_session_prompts (conversation TEXT PRIMARY KEY, payload TEXT NOT NULL)");
      // The outcome of each call of the round in progress, so a call Pi replays after an eviction is not run twice.
      sql.exec("CREATE TABLE IF NOT EXISTS pi_calls (conversation TEXT NOT NULL, call_id TEXT NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY (conversation, call_id))");
      sql.exec("CREATE TABLE IF NOT EXISTS pi_trace_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn TEXT NOT NULL)");
      // Sessions created before the token budget have no such column; adding it twice is the only failure and is harmless.
      try { sql.exec("ALTER TABLE pi_bindings ADD COLUMN spent INTEGER NOT NULL DEFAULT 0"); } catch { /* present */ }
      // NULL means submitted (including bindings created before startup checkpoints existed).
      try { sql.exec("ALTER TABLE pi_bindings ADD COLUMN startup TEXT"); } catch { /* present */ }
      try { sql.exec("ALTER TABLE pi_bindings ADD COLUMN reserved_at INTEGER"); } catch { /* present */ }
      this.tables = true;
    }
    return sql;
  }

  /** Starts one session on the stored spec; the same operation id joins the run already started. */
  async start(kind: string, spec: unknown, opening: string, options: { operationId: string; session?: string }): Promise<{ operationId: string; session: string; refused?: "capped" }> {
    this.assertRunning();
    const existing = this.db().exec<Row>("SELECT * FROM pi_bindings WHERE operation_id = ?", options.operationId).toArray()[0];
    if (existing) {
      await this.ensureStarted(existing.operation_id);
      return { operationId: existing.operation_id, session: existing.session, ...(existing.capped && !existing.session ? { refused: "capped" as const } : {}) };
    }
    const loaded = await this.loaders[kind]!(spec);
    this.assertRunning();
    const state = loaded.recipe.open(loaded.input);
    loaded.hydrate?.(state);
    // The first call is reserved before the session starts; each later one before the round ahead of it. A refused
    // start never reaches Pi: it is recorded as settled on its budget, so the caller reads an ordinary outcome.
    const reservedAt = Date.now();
    if (loaded.strictBudget && !loaded.reserve) throw new Error("pi: strict budget requires a reservation gate");
    if (!loaded.strictBudget && loaded.reserve && !await loaded.reserve(state, reservedAt)) {
      this.db().exec("INSERT OR REPLACE INTO pi_bindings (conversation, session, operation_id, kind, spec, state, started_at, last_round, capped, active) VALUES (?, '', ?, ?, ?, ?, ?, 1, 1, 0)",
        `refused:${options.operationId}`, options.operationId, kind, JSON.stringify(spec ?? null), packState(state), Date.now());
      return { operationId: options.operationId, session: "", refused: "capped" };
    }
    let bound = false;
    try {
      this.assertRunning();
      const session = options.session ? this.harness.sessions.get(options.session) : await this.harness.sessions.create();
      const conversation = String((await this.harness.conversation(session.id)).id);
      this.assertRunning();
      // One run per session at a time: a second would take over the first one's recipe and state.
      const running = this.db().exec<{ operation_id: string }>("SELECT operation_id FROM pi_bindings WHERE conversation = ? AND active = 1", conversation).toArray()[0];
      if (running) throw new Error(`pi: session ${session.id} is still running ${running.operation_id}`);
      this.db().exec("INSERT OR REPLACE INTO pi_bindings (conversation, session, operation_id, kind, spec, state, started_at, startup, reserved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        conversation, session.id, options.operationId, kind, JSON.stringify(spec ?? null), packState(state), Date.now(), JSON.stringify({ phase: "prepared", opening } satisfies Startup), loaded.reserve && !loaded.strictBudget ? reservedAt : null);
      this.db().exec("DELETE FROM pi_trail WHERE conversation = ?", conversation);
      this.db().exec("DELETE FROM pi_turn_traces WHERE conversation = ?", conversation);
      this.db().exec("DELETE FROM pi_calls WHERE conversation = ?", conversation);
      this.db().exec("DELETE FROM pi_session_prompts WHERE conversation = ?", conversation);
      const b = this.bind({ conversation, session: session.id, operationId: options.operationId, kind, spec, loaded, state, startedAt: Date.now(),
        turns: 0, quiet: 0, lastRound: false, capped: false, finished: false, asked: null, round: [], requestAt: 0, spent: 0, reservedAt: loaded.reserve && !loaded.strictBudget ? reservedAt : null,
        contextChars: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
      this.saveSessionPrompt(conversation, this.buildSessionPromptContext(b, opening));
      bound = true;
      await this.ensureStarted(options.operationId);
      return { operationId: options.operationId, session: session.id };
    } catch (error) {
      if (!bound && !loaded.strictBudget) await loaded.refund?.(state, reservedAt);
      throw error;
    }
  }

  private async ensureStarted(operationId: string): Promise<void> {
    const pending = this.starting.get(operationId);
    if (pending) return pending;
    const work = this.resumeStart(operationId);
    this.starting.set(operationId, work);
    try { await work; } finally { this.starting.delete(operationId); }
  }

  /** A binding is only a prepared start; Pi must durably accept its input before callers can join it. */
  private async resumeStart(operationId: string): Promise<void> {
    const row = this.db().exec<Row>("SELECT * FROM pi_bindings WHERE operation_id = ?", operationId).toArray()[0];
    if (!row?.startup) return;
    this.assertRunning();
    const startup = JSON.parse(row.startup) as Startup;
    const session = this.harness.sessions.get(row.session);
    if (startup.phase === "prepared") {
      const b = await this.bound(row.conversation);
      if (!b) throw new Error(`pi: session ${row.conversation} cannot be rebuilt`);
      await this.mountModels();
      this.env.PI_ACTIVE_MODEL = b.loaded.model;
      const target = this.resolvedProviderFor(b.loaded.model, b.loaded.providerId);
      const clampTargetEffort = (effort: string) =>
        target.supportedEfforts.includes(effort as never)
          ? effort
          : target.supportedEfforts[0] ?? "off";
      await (await this.harness.conversation(session.id)).configure({
        model: { provider: target.piProviderId, modelId: b.loaded.model },
        thinkingLevel: (target.fixedThinkingLevel as ReturnType<typeof piThinkingLevel>)
          ?? (target.supportedEfforts.length
            ? (clampTargetEffort(piThinkingLevel(b.loaded.model, b.loaded.effort)) as ReturnType<typeof piThinkingLevel>)
            : "off"),
      }, BACKGROUND_CONTEXT);
      this.assertRunning();
      this.db().exec("UPDATE pi_bindings SET startup = ? WHERE operation_id = ?", JSON.stringify({ phase: "model-set", opening: startup.opening } satisfies Startup), operationId);
    }
    // The operation id is Pi's idempotency key: replay is safe if submit succeeded but its acknowledgement was lost.
    try { await session.submit(startup.opening, { operationId }); }
    // Termination can interleave with submit, including a lost acknowledgement.
    finally { if (this.options.isStopped?.()) await session.abort(); }
    this.db().exec("UPDATE pi_bindings SET startup = NULL WHERE operation_id = ?", operationId);
  }

  /** Loads providers & models the admin connected and puts them on the registry Pi already holds. */
  private async mountModels() {
    const [endpoints, providers] = this.env.DB
      ? await Promise.all([listEndpoints(this.env.DB), listStoredProviders(this.env.DB)])
      : [[], []];
    this.env.AI_ENDPOINTS = JSON.stringify(endpoints);
    this.env.AI_PROVIDERS = JSON.stringify(providers);
    const ids = [...this.options.models(), ...knownModelChoices(this.env, endpoints, providers)];
    if (this.piRegistry) installPiModels(this.piRegistry, this.env, ids, endpoints, providers);
    else {
      this.piRegistry = piModels(this.env, ids, endpoints, providers);
      installProviderRequestGate(this.piRegistry, async providerSession => {
        const conversation = providerSession ? this.providerSessions.get(providerSession) : undefined;
        const b = conversation ? await this.bound(conversation) : undefined;
        if (!b) {
          // A strict run may not fall through to an unmetered request if restoring the hook's binding failed.
          if ([...this.bindings.values()].some(binding => binding.loaded.strictBudget)) throw new Error("pi: missing strict request identity");
          return null;
        }
        return b.loaded.strictBudget ? () => this.reserveStrictRequest(b) : null;
      });
    }
  }

  private async rememberProviderSession(api: HookApi, context: Context) {
    const provider = await api.snapshot(ProviderDoc, api.conversationId, context);
    if (provider) this.providerSessions.set(provider.sessionId, String(api.conversationId));
  }

  private async reserveStrictRequest(b: Binding) {
    const { budget } = b.loaded.recipe;
    const blocked = this.options.isStopped?.() || b.capped || b.finished || b.turns > budget.turns ||
      Date.now() - b.startedAt >= budget.wallMs || (budget.tokens !== undefined && b.spent >= budget.tokens);
    // Reservations are deliberately not refunded after transport starts: a failed response can still be charged.
    if (blocked || !b.loaded.reserve || !await b.loaded.reserve(b.state, Date.now())) {
      b.lastRound = true;
      b.capped = true;
      this.persist(b);
      // A standalone strict session has no task polling it; terminate SDK retries on a recovery wake.
      this.noticeIdle();
      throw new Error("pi: public research allowance exhausted or task stopped");
    }
  }

  private assertRunning() {
    if (this.options.isStopped?.()) throw new Error("pi: task terminated");
  }

  /** Waits for the session's run and settles the recipe. */
  async finish<O>(operationId: string, signal?: AbortSignal): Promise<PiOutcome<O>> {
    await this.ensureStarted(operationId);
    const session = this.sessionOf(operationId);
    if (session === undefined) throw new Error(`pi: no session for operation ${operationId}`);
    // A refused start has no session; it settles on its budget at once.
    if (session === "") return this.settle<O>(operationId, { status: "done" });
    const result = await this.harness.sessions.get(session).wait(operationId, signal);
    return this.settle<O>(operationId, result);
  }

  /** The outcome once the run has ended, else null; for a caller that checks back instead of waiting. */
  async poll<O>(operationId: string): Promise<PiOutcome<O> | null> {
    const session = this.sessionOf(operationId);
    if (session === "") return this.finish<O>(operationId);
    // The check must return, whatever Pi's promises do: on time it means "look again on the next wake".
    return within(POLL_WAIT_MS, async (signal) => {
      // A transport denial is persisted before the SDK sees its connection error. End only that capped operation:
      // the SDK may otherwise retry it indefinitely, despite every further provider request being correctly blocked.
      const row = this.db().exec<Row>("SELECT * FROM pi_bindings WHERE operation_id = ?", operationId).toArray()[0];
      if (row && await this.abortCapped(row)) return this.settle<O>(operationId, { status: "done" });
      await this.ensureStarted(operationId);
      const pending = await this.harness.pending({ session }).catch(() => []);
      if (pending.some((p) => p.operationId === operationId)) return null;
      return this.finish<O>(operationId, signal);
    });
  }

  /** A finished turn waits in storage until an invocation with a live trace writes its spans. */
  private recordTurn(turn: TurnTrace) {
    this.db().exec("INSERT INTO pi_trace_queue (turn) VALUES (?)", JSON.stringify(turn));
    if (this.traceFlushPending || !this.options.scheduleTraceFlush) return;
    this.traceFlushPending = true;
    void this.options.scheduleTraceFlush().catch(() => { this.traceFlushPending = false; });
  }

  /** Writes the spans of the turns recorded so far; called from an invocation of its own, so they reach the trace. */
  flushTraces() {
    this.traceFlushPending = false;
    const rows = this.db().exec<{ seq: number; turn: string }>("SELECT seq, turn FROM pi_trace_queue ORDER BY seq LIMIT 200").toArray();
    for (const row of rows) emitTurnSpans(currentPiTracer(), JSON.parse(row.turn) as TurnTrace);
    if (rows.length) this.db().exec("DELETE FROM pi_trace_queue WHERE seq <= ?", rows.at(-1)!.seq);
  }

  /** What each session of this Agent did, turn by turn, for the admin. */
  sessionsReport(): Array<{ operationId: string; kind: string; turns: number; spent: number; active: boolean; capped: boolean; lastRound: boolean; trail: TurnRecord[] }> {
    return this.db().exec<Row & { active: number }>("SELECT * FROM pi_bindings ORDER BY started_at").toArray().map((row) => ({
      operationId: row.operation_id, kind: row.kind, turns: row.turns, spent: row.spent ?? 0, active: !!row.active, capped: !!row.capped, lastRound: !!row.last_round,
      trail: this.db().exec<{ entry: string }>("SELECT entry FROM pi_trail WHERE conversation = ? ORDER BY seq", row.conversation).toArray().map((r) => JSON.parse(r.entry) as TurnRecord),
    }));
  }

  /** Storage-only trace read: never opens PiHarness, hydrates recipes, or schedules alarms. */
  readTraceReport(): {
    sessions: Array<{
      operationId: string;
      kind: string;
      startedAt: number;
      turns: number;
      spent: number;
      active: boolean;
      capped: boolean;
      promptContext?: TracePromptContext | null;
      turnTraces: TraceStep[];
      trail: TurnRecord[];
    }>;
  } {
    const sql = this.agent.sql;
    const hasTable = (name: string) => sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name).toArray().length > 0;
    if (!hasTable("pi_bindings")) return { sessions: [] };
    const hasTurnTraces = hasTable("pi_turn_traces");
    const hasSessionPrompts = hasTable("pi_session_prompts");
    const hasTrail = hasTable("pi_trail");
    const rows = sql.exec<Row & { active: number }>("SELECT * FROM pi_bindings ORDER BY started_at").toArray();
    return {
      sessions: rows.map(row => {
        const promptRow = hasSessionPrompts
          ? sql.exec<{ payload: string }>("SELECT payload FROM pi_session_prompts WHERE conversation = ?", row.conversation).toArray()[0]
          : undefined;
        return {
          operationId: row.operation_id,
          kind: row.kind,
          startedAt: row.started_at,
          turns: row.turns,
          spent: row.spent ?? 0,
          active: !!row.active,
          capped: !!row.capped,
          promptContext: promptRow ? JSON.parse(promptRow.payload) as TracePromptContext : null,
          turnTraces: hasTurnTraces
            ? sql.exec<{ payload: string }>("SELECT payload FROM pi_turn_traces WHERE conversation = ? AND turn > 0 ORDER BY turn", row.conversation).toArray().map(r => JSON.parse(r.payload) as TraceStep)
            : [],
          trail: hasTrail
            ? sql.exec<{ entry: string }>("SELECT entry FROM pi_trail WHERE conversation = ? ORDER BY seq", row.conversation).toArray().map(r => JSON.parse(r.entry) as TurnRecord)
            : [],
        };
      }),
    };
  }

  /** Storage only: never opens Pi, rebuilds a recipe, settles it, or schedules a wake. */
  readEndedSession(operationId: string): StoredPiSession | null {
    const sql = this.agent.sql;
    if (!sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='pi_bindings'").toArray().length) return null;
    if (sql.exec<{ n: number }>("SELECT COUNT(*) n FROM pi_bindings WHERE active = 1").toArray()[0]!.n) throw new Error("Research still has active sessions; storage export refused");
    const row = sql.exec<Row & { active: number }>("SELECT * FROM pi_bindings WHERE operation_id = ?", operationId).toArray()[0];
    if (!row) return null;
    return { operationId: row.operation_id, kind: row.kind, spec: JSON.parse(row.spec), state: unpackState(row.state), active: false,
      startedAt: row.started_at, turns: row.turns, spent: row.spent ?? 0, capped: !!row.capped, finished: !!row.finished, startupPending: row.startup != null };
  }

  /** SDK ledger includes summarization attempts omitted by ordinary afterResponse hooks. Read only. */
  async usageReport() {
    const sessions = await Promise.all(this.db().exec<Row>("SELECT * FROM pi_bindings ORDER BY started_at").toArray().map(async row => {
      try {
        const conversation = await this.harness.conversation(row.session);
        const usage = await (await this.harness.pi()).snapshot(UsageDoc, conversation.id, BACKGROUND_CONTEXT) ?? { models: {}, tools: {} };
        return { operationId: row.operation_id, session: row.session, status: "available" as const, usage };
      } catch { return { operationId: row.operation_id, session: row.session, status: "unavailable" as const, usage: null }; }
    }));
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
    for (const session of sessions) for (const usage of Object.values(session.usage?.models ?? {})) {
      for (const key of Object.keys(tokens) as Array<keyof typeof tokens>) tokens[key] += typeof usage[key] === "number" ? usage[key] : 0;
    }
    return { source: "pi.usage", includesCompaction: true, status: sessions.some(s => !s.usage) ? "partial" : "available", tokens, sessions,
      scope: "SDK-reported committed model responses including compaction; in-flight or unreported provider charges excluded. Not a provider monetary invoice. D1 ai_usage remains the separate ordinary-turn ledger." };
  }

  /**
   * Sessions whose run ended while nobody was there to settle it (the object was replaced mid-run, as on a deploy):
   * a recipe with its own ending (deliver, record) gets it now, so a standalone session never stays open with its
   * work done. A session whose operation pi still holds is left to pi, which resumes it.
   */
  async recoverEnded(): Promise<Array<{ operationId: string; state: string }>> {
    const out: Array<{ operationId: string; state: string }> = [];
    this.recoveryPending = false;
    for (const row of this.db().exec<Row>("SELECT * FROM pi_bindings WHERE active = 1").toArray()) {
      if (row.startup) { out.push({ operationId: row.operation_id, state: "starting" }); continue; }
      if (this.ending.has(row.conversation)) { out.push({ operationId: row.operation_id, state: "ending" }); continue; }
      // Reuse the polling path's strict-budget abort before asking whether the SDK is still retrying.
      await this.abortCapped(row);
      if (!this.db().exec<{ active: number }>("SELECT active FROM pi_bindings WHERE conversation=?", row.conversation).toArray()[0]?.active) { out.push({ operationId: row.operation_id, state: "ended" }); continue; }
      const pending = await this.harness.pending({ session: row.session }).catch(() => null);
      if (!pending) { out.push({ operationId: row.operation_id, state: "unknown" }); continue; }
      const held = pending.find(p => p.operationId === row.operation_id);
      if (held) { out.push({ operationId: row.operation_id, state: held.status }); continue; }
      const b = await this.bound(row.conversation);
      if (!b?.loaded.recipe.afterRun) { out.push({ operationId: row.operation_id, state: "ended" }); continue; }
      const result = await within(POLL_WAIT_MS, signal => this.harness.sessions.get(row.session).wait(row.operation_id, signal)).catch(() => null);
      console.warn(JSON.stringify({ event: "pi-recovered-ended", kind: row.kind, operationId: row.operation_id, turns: b.turns, result: result ? { status: result.status, reason: result.reason ?? null } : null }));
      await this.endRecipe(b);
      out.push({ operationId: row.operation_id, state: "recovered" });
    }
    return out;
  }

  private async abortCapped(row: Row): Promise<boolean> {
    if (!row.capped || !row.session) return false;
    const binding = await this.bound(row.conversation);
    if (!binding?.loaded.strictBudget) return false;
    await this.harness.sessions.get(row.session).abort(row.operation_id);
    return true;
  }

  /** Recovery and the SDK's afterRun hook can converge on the same operation; its ending runs only once. */
  private async endRecipe(b: Binding): Promise<void> {
    if (!b.loaded.recipe.afterRun || this.ending.has(b.conversation) || !this.db().exec<{ active: number }>("SELECT active FROM pi_bindings WHERE conversation=?", b.conversation).toArray()[0]?.active) return;
    this.ending.add(b.conversation);
    try {
      await this.guard(async () => { await b.loaded.recipe.afterRun!(b.state); });
      this.persist(b);
      if (b.loaded.onSessionTrace) {
        await this.guard(async () => { await b.loaded.onSessionTrace!(this.exportSessionTrace(b), b.state); });
      }
      await this.close(b);
      this.options.onSettled?.(b.operationId);
    } finally { this.ending.delete(b.conversation); }
  }

  /** Pi has nothing running: a session still open here ended unsettled, so recovery is asked for once. */
  private noticeIdle() {
    if (this.recoveryPending || !this.options.scheduleRecovery) return;
    if (!this.db().exec<{ n: number }>("SELECT COUNT(*) n FROM pi_bindings WHERE active = 1 AND startup IS NULL").toArray()[0]?.n) return;
    this.recoveryPending = true;
    void this.options.scheduleRecovery().catch(() => { this.recoveryPending = false; });
  }

  async abort(operationId: string): Promise<void> {
    const session = this.sessionOf(operationId);
    if (session) await this.harness.sessions.get(session).abort(operationId);
  }

  /** Abort every live session, including sessions restored from storage after an eviction. */
  async abortActive(): Promise<void> {
    const rows = this.db().exec<Row>("SELECT * FROM pi_bindings WHERE active = 1").toArray();
    const results = await Promise.allSettled(rows.map(async row => {
      await this.harness.sessions.get(row.session).abort();
      this.db().exec("UPDATE pi_bindings SET active = 0, startup = NULL WHERE conversation = ?", row.conversation);
      this.bindings.delete(row.conversation);
    }));
    this.install();
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "pi: failed to abort active sessions");
  }

  private sessionOf(operationId: string): string | undefined {
    return this.db().exec<{ session: string }>("SELECT session FROM pi_bindings WHERE operation_id = ?", operationId).toArray()[0]?.session;
  }

  private async settle<O>(operationId: string, result: { status: string; reason?: string }): Promise<PiOutcome<O>> {
    const row = this.db().exec<Row>("SELECT * FROM pi_bindings WHERE operation_id = ?", operationId).toArray()[0];
    if (!row) throw new Error(`pi: no session for operation ${operationId}`);
    const b = await this.bound(row.conversation, true);
    if (!b) throw new Error(`pi: session ${row.conversation} cannot be rebuilt`);
    const settled = b.loaded.recipe.settled(b.state);
    const reason: PiOutcome["reason"] = b.asked || settled ? "finished"
      : result.status === "unanswered" ? (result.reason === "interrupted" ? "interrupted" : /abort|withdraw|cancel/.test(result.reason ?? "") ? "cancelled" : "failed")
      : b.lastRound ? "budget" : "failed";
    if (result.status === "unanswered") this.trail(b, { turn: b.turns, thought: "", action: "invalid", input: "", observation: `run ended: ${result.reason ?? "unanswered"}` });
    const trail = this.db().exec<{ entry: string }>("SELECT entry FROM pi_trail WHERE conversation = ? ORDER BY seq", b.conversation).toArray().map((r) => JSON.parse(r.entry) as TurnRecord);
    const turnTraces = this.turnTracesWithPendingCompactions(b);
    const promptContext = this.readSessionPrompt(b.conversation) ?? this.buildSessionPromptContext(b, null);
    const output = b.loaded.recipe.settle(b.state, reason) as O;
    if (b.loaded.onSessionTrace) {
      await this.guard(async () => { await b.loaded.onSessionTrace!(this.exportSessionTrace(b), b.state); });
    }
    await this.close(b);
    return { output, reason, turns: b.turns, asked: b.asked, capped: b.capped, trail, turnTraces, promptContext, spent: b.spent, state: b.state };
  }

  private async close(b: Binding) {
    if (b.loaded.recipe.onClose) {
      await this.guard(async () => { await b.loaded.recipe.onClose!(b.state); });
    }
    if (b.reservedAt !== null) {
      await b.loaded.refund?.(b.state, b.reservedAt);
      b.reservedAt = null;
      this.persist(b);
    }
    this.traces.endTurn(b.conversation);
    this.db().exec("UPDATE pi_bindings SET active = 0 WHERE conversation = ?", b.conversation);
    this.db().exec("DELETE FROM pi_calls WHERE conversation = ?", b.conversation);
    this.bindings.delete(b.conversation);
    this.install();
  }

  /** Rebuilds the sessions still running after a wake, before Pi resumes them. */
  private async restore() {
    if (this.restored) return;
    this.restored = true;
    // A session whose recipe cannot be rebuilt now is skipped, not fatal: the harness still opens for the others, and
    // the session is rebuilt on its next section or call.
    for (const row of this.db().exec<Row>("SELECT * FROM pi_bindings WHERE active = 1").toArray()) {
      try { await this.bound(row.conversation); }
      catch (error) { console.error(JSON.stringify({ event: "pi-restore", conversation: row.conversation, kind: row.kind, error: error instanceof Error ? error.message : String(error) })); }
    }
    this.install();
  }

  private async bound(conversation: string, anyState = false): Promise<Binding | undefined> {
    const held = this.bindings.get(conversation);
    if (held) return held;
    const row = this.db().exec<Row>(`SELECT * FROM pi_bindings WHERE conversation = ?${anyState ? "" : " AND active = 1"}`, conversation).toArray()[0];
    if (!row || !this.loaders[row.kind]) return undefined;
    const spec = JSON.parse(row.spec) as unknown;
    const loaded = await this.loaders[row.kind]!(spec);
    // Another hook or startup may have bound this conversation while its loader awaited D1.
    // Share that live state instead of replacing it with the snapshot read before the await.
    const current = this.bindings.get(conversation);
    if (current) return current;
    const state = unpackState<unknown>(row.state);
    loaded.hydrate?.(state);
    const priorTraces = this.readTurnTraces(conversation);
    const inputTokens = priorTraces.reduce((sum, step) => sum + (step.usage?.uncachedInputTokens ?? 0) + (step.usage?.cacheWriteTokens ?? 0), 0);
    const cachedTokens = priorTraces.reduce((sum, step) => sum + (step.usage?.cachedTokens ?? 0), 0);
    const outputTokens = priorTraces.reduce((sum, step) => sum + (step.usage?.outputTokens ?? 0), 0);
    const contextChars = priorTraces.at(-1)?.guidance?.budgetState?.contextChars ?? 0;
    const b = this.bind({ conversation, session: row.session, operationId: row.operation_id, kind: row.kind, spec, loaded, state,
      startedAt: row.started_at, turns: row.turns, quiet: row.quiet, lastRound: !!row.last_round, capped: !!row.capped, finished: !!row.finished, asked: row.asked,
      round: row.round ? JSON.parse(row.round) as RoundCall[] : [], requestAt: 0, spent: row.spent ?? 0, reservedAt: row.reserved_at,
      contextChars, inputTokens, cachedTokens, outputTokens });
    if (!anyState) this.install();
    return b;
  }

  private bind(fields: Omit<Binding, "tools" | "system" | "said">): Binding {
    const { recipe, input } = fields.loaded;
    const tools = recipe.tools(fields.state).filter((t) => recipe.policy.allow.includes(t.name));
    const native = tools.some((t) => t.nativeSearch);
    const b: Binding = { ...fields, tools, system: recipe.system(input) + (native ? `\n${NATIVE_SEARCH_INSTRUCTION.replace("native web_search", WEB_SEARCH)}` : ""), said: "" };
    this.bindings.set(b.conversation, b);
    this.install();
    return b;
  }

  private persist(b: Binding) {
    this.db().exec("UPDATE pi_bindings SET state = ?, turns = ?, quiet = ?, last_round = ?, capped = ?, finished = ?, asked = ?, round = ?, spent = ?, reserved_at = ? WHERE conversation = ?",
      packState(b.state), b.turns, b.quiet, b.lastRound ? 1 : 0, b.capped ? 1 : 0, b.finished ? 1 : 0, b.asked, JSON.stringify(b.round), b.spent, b.reservedAt, b.conversation);
  }

  private trail(b: Binding, entry: TurnRecord) {
    try { b.loaded.record?.(entry); } catch { /* A trail write never fails a call. */ }
    this.db().exec("INSERT INTO pi_trail (conversation, seq, entry) VALUES (?, (SELECT COALESCE(MAX(seq), -1) + 1 FROM pi_trail WHERE conversation = ?), ?)",
      b.conversation, b.conversation, JSON.stringify(entry));
  }

  private readTurnTraces(conversation: string): TraceStep[] {
    return this.db().exec<{ payload: string }>("SELECT payload FROM pi_turn_traces WHERE conversation = ? AND turn > 0 ORDER BY turn", conversation)
      .toArray().map(r => JSON.parse(r.payload) as TraceStep);
  }

  private readTurnTraceRow(conversation: string, turn: number): TraceStep | null {
    const row = this.db().exec<{ payload: string }>("SELECT payload FROM pi_turn_traces WHERE conversation = ? AND turn = ?", conversation, turn).toArray()[0];
    return row ? JSON.parse(row.payload) as TraceStep : null;
  }

  private saveTurnTrace(conversation: string, step: TraceStep) {
    this.db().exec("INSERT OR REPLACE INTO pi_turn_traces (conversation, turn, payload) VALUES (?, ?, ?)", conversation, step.step, JSON.stringify(step));
  }

  private buildSessionPromptContext(b: Binding, opening: string | null): TracePromptContext {
    const { recipe } = b.loaded;
    const tools: TraceToolSpec[] = b.tools.map(t => {
      if (t.nativeSearch) {
        return {
          name: WEB_SEARCH,
          description: "Search the web (never for SEC filings). Results become source IDs you can read.",
          requiredParams: ["query"],
          concurrent: false,
          strict: true,
        };
      }
      const schema = toolSchema(t);
      const concurrent = Boolean(recipe.concurrent?.includes(t.name));
      return {
        name: t.name,
        description: t.description.slice(0, 500),
        ...(schema.input_schema.required?.length ? { requiredParams: schema.input_schema.required } : {}),
        ...(concurrent ? { concurrent: true } : {}),
        ...(t.strict === false ? { strict: false } : { strict: true }),
      };
    });
    const rawCallsPerTurn = recipe.callsPerTurn ?? CALLS_PER_TURN;
    return {
      id: `session:${b.operationId}`,
      source: "captured",
      phase: recipe.id,
      model: b.loaded.model,
      effort: b.loaded.effort,
      systemPrompt: b.system.slice(0, PROMPT_CAPTURE_CHARS),
      systemPromptChars: b.system.length,
      ...(b.system.length > PROMPT_CAPTURE_CHARS ? { systemPromptTruncated: true } : {}),
      ...(opening !== null ? {
        openingPrompt: opening.slice(0, PROMPT_CAPTURE_CHARS),
        openingPromptChars: opening.length,
        ...(opening.length > PROMPT_CAPTURE_CHARS ? { openingPromptTruncated: true } : {}),
      } : {}),
      nudgePrompt: recipe.nudge,
      limits: {
        maxTurns: recipe.budget.turns,
        hardTurnCap: PI_TURN_LIMIT,
        wallMs: recipe.budget.wallMs,
        maxTokens: recipe.budget.tokens ?? null,
        maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
        contextWindow: PI_CONTEXT_WINDOW,
        callsPerTurn: Number.isFinite(rawCallsPerTurn) ? rawCallsPerTurn : null,
        resultChars: recipe.resultChars ?? 12_000,
        maxQuietTurns: 2,
        strictBudget: Boolean(b.loaded.strictBudget),
        toolExecution: (recipe.concurrent?.length ?? 0) > 0 ? "hybrid" : "sequential",
        ...(recipe.concurrent?.length ? { concurrentTools: [...recipe.concurrent] } : {}),
        outputFormat: "tool_loop",
      },
      tools,
    };
  }

  private readSessionPrompt(conversation: string): TracePromptContext | null {
    const row = this.db().exec<{ payload: string }>("SELECT payload FROM pi_session_prompts WHERE conversation = ?", conversation).toArray()[0];
    if (!row) return null;
    try { return JSON.parse(row.payload) as TracePromptContext; } catch { return null; }
  }

  private saveSessionPrompt(conversation: string, context: TracePromptContext) {
    this.db().exec("INSERT OR REPLACE INTO pi_session_prompts (conversation, payload) VALUES (?, ?)", conversation, JSON.stringify(context));
  }

  private readPendingMeta(conversation: string): PendingTurnMeta {
    const row = this.db().exec<{ payload: string }>("SELECT payload FROM pi_turn_traces WHERE conversation = ? AND turn = 0", conversation).toArray()[0];
    if (!row) return {};
    try { return JSON.parse(row.payload) as PendingTurnMeta; } catch { return {}; }
  }

  private savePendingMeta(conversation: string, meta: PendingTurnMeta) {
    this.db().exec("INSERT OR REPLACE INTO pi_turn_traces (conversation, turn, payload) VALUES (?, 0, ?)", conversation, JSON.stringify(meta));
  }

  private drainPendingMeta(conversation: string): PendingTurnMeta {
    const meta = this.readPendingMeta(conversation);
    this.db().exec("DELETE FROM pi_turn_traces WHERE conversation = ? AND turn = 0", conversation);
    return meta;
  }

  private appendCompaction(b: Binding, compaction: TraceCompaction) {
    const meta = this.readPendingMeta(b.conversation);
    this.savePendingMeta(b.conversation, {
      ...meta,
      pendingCompactions: [...(meta.pendingCompactions ?? []), compaction],
    });
  }

  private turnTracesWithPendingCompactions(b: Binding): TraceStep[] {
    const steps = this.readTurnTraces(b.conversation);
    const pendingCompactions = this.readPendingMeta(b.conversation).pendingCompactions;
    if (!pendingCompactions?.length || steps.length === 0) return steps;
    const last = steps[steps.length - 1]!;
    const compactionEvents: TraceGuidanceEvent[] = pendingCompactions.map(c => ({
      kind: "compaction",
      timing: "after",
      tone: "warn",
      label: "上下文触发压缩",
      text: `${c.reason}（摘要 ${c.entries} 条）${c.instructions ? ` · ${c.instructions}` : ""}`,
      meta: { reason: c.reason, entries: c.entries },
    }));
    const promptContextId = last.guidance?.promptContextId ?? last.promptContextId ?? `session:${b.operationId}`;
    const updatedLast: TraceStep = {
      ...last,
      compactions: [...(last.compactions ?? []), ...pendingCompactions],
      guidance: {
        ...(last.guidance ?? { source: "captured", promptContextId }),
        events: [...(last.guidance?.events ?? []), ...compactionEvents],
      },
    };
    return [...steps.slice(0, -1), updatedLast];
  }

  private exportSessionTrace(b: Binding): PiSessionTrace {
    return {
      operationId: b.operationId,
      kind: b.kind,
      model: b.loaded.model,
      effort: b.loaded.effort,
      startedAt: new Date(b.startedAt).toISOString(),
      endedAt: new Date().toISOString(),
      turns: b.turns,
      spent: b.spent,
      capped: b.capped,
      promptContext: this.readSessionPrompt(b.conversation) ?? this.buildSessionPromptContext(b, null),
      steps: this.turnTracesWithPendingCompactions(b),
    };
  }

  /** The tools, prompt and hooks of every running session; Pi reads the registry at each request. */
  private install() {
    const tools = new Map<string, ToolRegistration>();
    for (const b of this.bindings.values()) for (const t of b.tools) {
      const name = t.nativeSearch ? WEB_SEARCH : t.name;
      if (tools.has(name)) continue;
      const parameters = t.nativeSearch
        ? { type: "object", properties: { query: { type: "string", description: "What to search the web for." } }, required: ["query"], additionalProperties: false }
        : toolSchema(t).input_schema;
      tools.set(name, {
        name, description: t.nativeSearch ? "Search the web (never for SEC filings). Results become source IDs you can read." : t.description,
        parameters, replay: "safe", prepareArguments: parseArgs as never,
        execute: async (args: unknown, api: { conversationId: ConversationId; callId: string }, context: { abortSignal?: AbortSignal }) =>
          this.call(String(api.conversationId), api.callId, name, args, context.abortSignal ?? new AbortController().signal),
      } as unknown as ToolRegistration);
    }
    this.registry.install({
      name: "spontra",
      sections: [{ key: "recipe", tag: false, render: async (input: { conversationId: ConversationId }) => (await this.bound(String(input.conversationId)))?.system }],
      tools: [...tools.values()],
      hooks: [hook(GenerationTask, {
        beforeRequest: async (request: { messages: readonly unknown[] }, api: HookApi, context: Context) => {
          await this.guard(() => this.rememberProviderSession(api, context));
          await this.guard(() => this.beforeRequest(String(api.conversationId), request?.messages));
        },
        afterResponse: async (message: PiAssistant, api: { conversationId: ConversationId }) => { await this.guard(() => this.afterResponse(String(api.conversationId), message)); },
        onYield: async (answer: PiAssistant, api: { conversationId: ConversationId }) => this.onYield(String(api.conversationId), answer),
        afterRun: async (_run: unknown, api: { conversationId: ConversationId }) => {
          const b = this.bindings.get(String(api.conversationId));
          if (b) {
            // A recipe with its own ending has nobody coming to settle it, so its session closes here.
            // What the ending did to the state (a document the harness delivered) is kept for whoever settles the run.
            if (b.loaded.recipe.afterRun) {
              await this.endRecipe(b);
            } else this.options.onSettled?.(b.operationId);
          }
          return undefined;
        },
      } as never), hook(CompactionTask, {
        beforeCompact: async (compaction: { reason: string; entries: readonly unknown[]; instructions?: string }, api: HookApi, context: Context) => {
          await this.guard(() => this.rememberProviderSession(api, context));
          await this.guard(async () => {
            const b = await this.bound(String(api.conversationId));
            if (b) {
              this.trail(b, { turn: b.turns, thought: "", action: "compaction", input: compaction.reason, observation: `${compaction.entries.length} entries summarised.` });
              this.appendCompaction(b, {
                reason: compaction.reason,
                entries: compaction.entries.length,
                at: new Date().toISOString(),
                ...(typeof compaction.instructions === "string" && compaction.instructions.trim()
                  ? { instructions: compaction.instructions.trim().slice(0, 1000) }
                  : {}),
              });
            }
          });
          return undefined;
        },
      } as never)],
    } as never);
  }

  private async guard(work: () => Promise<void>) {
    try { await work(); } catch (error) { console.error(JSON.stringify({ event: "pi-host", error: error instanceof Error ? error.message : String(error) })); }
  }

  private resolvedProviderFor(modelId: string, providerId?: string) {
    return resolveModelTarget(this.env, modelId, { providerId });
  }

  /** One model request: the turn is counted, and whether the round it brings is the last is decided now. */
  private async beforeRequest(conversation: string, messages?: readonly unknown[]) {
    const b = await this.bound(conversation);
    if (!b) return;
    this.env.PI_ACTIVE_MODEL = b.loaded.model;
    // Provider retries can arrive without a preceding tool round or yield.
    if (!b.loaded.strictBudget && b.reservedAt === null && b.loaded.reserve && !await b.loaded.reserve(b.state, Date.now())) {
      b.lastRound = true;
      b.capped = true;
    }
    b.reservedAt = null;
    b.turns++;
    b.loaded.recipe.onTurn?.(b.state, b.turns);
    b.round = [];
    b.requestAt = Date.now();
    this.traces.beginTurn(b, b.loaded.model, b.turns, this.resolvedProviderFor(b.loaded.model, b.loaded.providerId).providerId);
    this.db().exec("DELETE FROM pi_calls WHERE conversation = ?", conversation);
    const { budget } = b.loaded.recipe;
    const elapsedMs = Date.now() - b.startedAt;
    const limitReasons: string[] = [];
    if (b.capped) limitReasons.push("provider_allowance_capped");
    if (b.turns >= budget.turns) limitReasons.push("turn_budget_reached");
    if (elapsedMs > budget.wallMs) limitReasons.push("wall_time_budget_reached");
    if (budget.tokens !== undefined && b.spent >= budget.tokens) limitReasons.push("token_budget_reached");
    if (limitReasons.length) b.lastRound = true;
    this.persist(b);

    const pending = this.readPendingMeta(b.conversation);
    const msgSummary = Array.isArray(messages) ? summarizeMessagesContext(messages) : null;
    if (msgSummary) b.contextChars = msgSummary.contextChars;
    const budgetState: TraceStepBudgetState = {
      turn: b.turns,
      maxTurns: budget.turns,
      turnsRemaining: Math.max(0, budget.turns - b.turns),
      elapsedMs,
      wallMs: budget.wallMs,
      spentTokens: b.spent,
      ...(budget.tokens !== undefined ? { maxTokens: budget.tokens } : {}),
      ...(msgSummary ? { messagesCount: msgSummary.messagesCount, contextChars: msgSummary.contextChars } : {}),
      lastRound: b.lastRound,
      capped: b.capped,
      quietCount: b.quiet,
    };
    this.savePendingMeta(b.conversation, {
      ...pending,
      beforeRequest: {
        turn: b.turns,
        budgetState,
        limitReasons,
        ...(pending.pendingCompactions?.length && msgSummary?.compactionSummary ? {
          compactionSummary: msgSummary.compactionSummary,
          ...(msgSummary.compactionSummaryTruncated ? { compactionSummaryTruncated: true } : {}),
        } : {}),
      },
    });
  }

  private async afterResponse(conversation: string, message: PiAssistant) {
    const b = await this.bound(conversation);
    if (!b) return;
    b.said = (message.content ?? []).flatMap((c) => c.type === "text" && typeof c.text === "string" ? [c.text] : []).join(" ").trim();
    const rawThinking = (message.content ?? [])
      .flatMap((c) => c.type === "thinking" && typeof c.thinking === "string" ? [c.thinking.trim()] : [])
      .filter(Boolean)
      .join("\n\n");
    const thinkingTruncated = rawThinking.length > 40_000;
    const thinking = thinkingTruncated ? rawThinking.slice(0, 40_000) : rawThinking;
    b.round = (message.content ?? []).flatMap((c) => c.type === "toolCall" && typeof c.id === "string" && typeof c.name === "string" ? [{ id: c.id, name: c.name, args: parseArgs(c.arguments) }] : []);
    const durationMs = b.requestAt ? Date.now() - b.requestAt : 0;
    const endedMs = Date.now();
    const startedAt = new Date(endedMs - durationMs).toISOString();
    const endedAt = new Date(endedMs).toISOString();
    const u = message.usage ?? {};
    b.spent += (u.input ?? 0) + (u.cacheWrite ?? 0) + (u.output ?? 0);
    b.inputTokens += (u.input ?? 0) + (u.cacheWrite ?? 0);
    b.cachedTokens += (u.cacheRead ?? 0);
    b.outputTokens += (u.output ?? 0);
    this.persist(b);
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    const totalInput = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
    const pendingMeta = this.drainPendingMeta(b.conversation);
    const pendingCompactions = (pendingMeta.pendingCompactions ?? []).map((compaction, idx, arr) =>
      idx === arr.length - 1 && pendingMeta.beforeRequest?.compactionSummary
        ? {
            ...compaction,
            summaryText: pendingMeta.beforeRequest.compactionSummary,
            ...(pendingMeta.beforeRequest.compactionSummaryTruncated ? { summaryTruncated: true } : {}),
          }
        : compaction,
    );
    const promptContextId = `session:${b.operationId}`;
    const events: TraceGuidanceEvent[] = [];
    for (const c of pendingCompactions) {
      events.push({
        kind: "compaction",
        timing: "before",
        tone: "warn",
        label: "上下文压缩注入",
        text: c.summaryText || `${c.reason}（摘要 ${c.entries} 条）`,
        meta: { reason: c.reason, entries: c.entries },
        ...(c.summaryTruncated ? { truncated: true } : {}),
      });
    }
    if (pendingMeta.incomingNudge) {
      events.push({
        kind: "nudge",
        timing: "before",
        tone: "warn",
        label: `上轮无工具调用 · 系统催促续跑 (${pendingMeta.incomingNudge.quietCount}/${pendingMeta.incomingNudge.maxQuiet})`,
        text: pendingMeta.incomingNudge.text,
      });
    }
    const beforeReq = pendingMeta.beforeRequest?.turn === b.turns ? pendingMeta.beforeRequest : undefined;
    if (beforeReq?.limitReasons.length) {
      events.push({
        kind: "limit-hit",
        timing: "before",
        tone: "error",
        label: "触发预算上限 · 本轮为最后回合",
        text: beforeReq.limitReasons.map(limitReasonLabel).join("；"),
      });
    }
    const budgetState: TraceStepBudgetState = beforeReq?.budgetState ?? {
      turn: b.turns,
      maxTurns: b.loaded.recipe.budget.turns,
      turnsRemaining: Math.max(0, b.loaded.recipe.budget.turns - b.turns),
      elapsedMs: Date.now() - b.startedAt,
      wallMs: b.loaded.recipe.budget.wallMs,
      spentTokens: b.spent,
      ...(b.loaded.recipe.budget.tokens !== undefined ? { maxTokens: b.loaded.recipe.budget.tokens } : {}),
      lastRound: b.lastRound,
      capped: b.capped,
      quietCount: b.quiet,
    };
    const provider = this.resolvedProviderFor(b.loaded.model, b.loaded.providerId).providerId;
    this.saveTurnTrace(b.conversation, {
      step: b.turns,
      phase: b.loaded.recipe.id,
      kind: "pi-turn",
      model: b.loaded.model,
      provider,
      effort: b.loaded.effort,
      startedAt,
      endedAt,
      llmDurationMs: durationMs,
      toolDurationMs: 0,
      totalDurationMs: durationMs,
      ...(message.stopReason ? { stopReason: String(message.stopReason) } : {}),
      ...(failed ? { error: String(message.errorMessage ?? message.stopReason).slice(0, 1000) } : {}),
      usage: normalizeUsage({
        inputTokens: totalInput,
        cachedTokens: u.cacheRead ?? 0,
        uncachedInputTokens: (u.input ?? 0) + (u.cacheWrite ?? 0),
        outputTokens: u.output ?? 0,
        reasoningTokens: typeof u.reasoning === "number" ? u.reasoning : null,
        cacheWriteTokens: u.cacheWrite ?? 0,
        totalTokens: totalInput + (u.output ?? 0),
      }),
      thinking,
      ...(thinkingTruncated ? { thinkingTruncated: true } : {}),
      text: b.said.slice(0, 20_000),
      tools: [],
      ...(pendingCompactions.length ? { compactions: pendingCompactions } : {}),
      promptContextId,
      guidance: {
        source: "captured",
        promptContextId,
        budgetState,
        ...(events.length ? { events } : {}),
      },
    });
    this.traces.endChat(b.conversation, { inputTokens: totalInput, outputTokens: u.output ?? 0, cacheReadTokens: u.cacheRead ?? 0, cacheCreationTokens: u.cacheWrite ?? 0, ...(message.stopReason ? { finishReason: String(message.stopReason) } : {}), error: failed });
    if (!b.round.length) this.traces.endTurn(b.conversation);
    if (failed) this.trail(b, { turn: b.turns, thought: "", action: "invalid", input: "", observation: String(message.errorMessage ?? message.stopReason).slice(0, 1000) });
    await recordAiUsage(this.env, aiUsageFromMetrics({
      stage: `${b.loaded.ledger.kind}-t${b.turns}`, model: b.loaded.model, mode: "pi-turn", finishReason: message.stopReason,
      usage: {
        prompt_tokens: totalInput, completion_tokens: u.output ?? 0,
        prompt_tokens_details: { cached_tokens: u.cacheRead ?? 0 },
        ...(u.reasoning === undefined ? {} : { completion_tokens_details: { reasoning_tokens: u.reasoning } }),
      },
      ...(failed ? { error: String(message.errorMessage ?? message.stopReason).slice(0, 200) } : {}),
    }, { at: startedAt, durationMs, provider, ...b.loaded.ledger }));
  }

  /** A reply that called no tool: runs `onSubmit` gate when present, or nudges twice at most. */
  private async onYield(conversation: string, answer: PiAssistant) {
    const b = await this.bound(conversation);
    if (!b || b.finished || b.lastRound) return undefined;
    const promptContextId = `session:${b.operationId}`;
    const turnRow = this.readTurnTraceRow(b.conversation, b.turns);
    const appendYieldEvent = (event: TraceGuidanceEvent) => {
      if (!turnRow) return;
      const existing = turnRow.guidance?.events ?? [];
      turnRow.guidance = {
        ...(turnRow.guidance ?? { source: "captured", promptContextId }),
        events: [...existing, event],
      };
      this.saveTurnTrace(b.conversation, turnRow);
    };

    if (b.loaded.recipe.onSubmit) {
      const supportsVision = catalogSupportsVision(b.loaded.model);
      const verdict = await b.loaded.recipe.onSubmit(b.state, b.said, { supportsVision });
      if (verdict.ok) {
        b.finished = true;
        this.persist(b);
        this.trail(b, { turn: b.turns, thought: b.said, action: "submit", input: "", observation: "Submit gate passed." });
        appendYieldEvent({
          kind: "terminate",
          timing: "after",
          tone: "info",
          label: "提交门禁通过",
          text: "交付物通过确定性校验，结束会话。",
        });
        return undefined;
      }
      this.trail(b, { turn: b.turns, thought: b.said, action: "submit", input: "", observation: verdict.feedback, failed: true });
      this.persist(b);
      await this.reserveNext(b);
      if (b.lastRound) {
        appendYieldEvent({
          kind: "limit-hit",
          timing: "after",
          tone: "error",
          label: "预算或配额耗尽 · 停止催促",
          text: b.capped ? "请求配额已耗尽，系统不再催促续跑。" : "会话预算已达上限，系统不再催促续跑。",
        });
        return undefined;
      }
      appendYieldEvent({
        kind: "nudge",
        timing: "after",
        tone: "warn",
        label: "提交门禁未通过 · 退回修正",
        text: verdict.feedback,
      });
      const pending = this.readPendingMeta(b.conversation);
      this.savePendingMeta(b.conversation, {
        ...pending,
        incomingNudge: { text: verdict.feedback, quietCount: b.quiet, maxQuiet: 2 },
      });
      void answer;
      if (supportsVision && verdict.images?.length) {
        return {
          continue: [
            { type: "text" as const, text: verdict.feedback },
            ...verdict.images.map((img) => ({
              type: "image" as const,
              data: img.base64,
              mimeType: img.mimeType,
            })),
          ],
        };
      }
      return { continue: verdict.feedback };
    }

    this.trail(b, { turn: b.turns, thought: b.said, action: "none", input: "", observation: "The reply called no tool." });
    if (++b.quiet >= 2) {
      this.persist(b);
      appendYieldEvent({
        kind: "limit-hit",
        timing: "after",
        tone: "error",
        label: "无工具调用达上限 (2/2) · 终止会话",
        text: "模型连续 2 轮未调用工具，系统停止催促并结束本会话。",
      });
      return undefined;
    }
    this.persist(b);
    void answer;
    await this.reserveNext(b);
    if (b.lastRound) {
      appendYieldEvent({
        kind: "limit-hit",
        timing: "after",
        tone: "error",
        label: "预算或配额耗尽 · 停止催促",
        text: b.capped ? "请求配额已耗尽，系统不再催促续跑。" : "会话预算已达上限，系统不再催促续跑。",
      });
      return undefined;
    }
    appendYieldEvent({
      kind: "nudge",
      timing: "after",
      tone: "warn",
      label: `无工具调用 · 系统注入催促 (${b.quiet}/2)`,
      text: b.loaded.recipe.nudge,
    });
    const pending = this.readPendingMeta(b.conversation);
    this.savePendingMeta(b.conversation, {
      ...pending,
      incomingNudge: { text: b.loaded.recipe.nudge, quietCount: b.quiet, maxQuiet: 2 },
    });
    return { continue: b.loaded.recipe.nudge };
  }

  /**
   * One call of a round. The round's first call runs every call of the round in order, as the loop did, so whether the
   * round settles the recipe is known before any call answers, and every call of a settling round terminates. Each
   * outcome is stored, so a call Pi replays after an eviction is answered without running again.
   */
  private async call(conversation: string, callId: string, name: string, args: unknown, signal: AbortSignal) {
    const b = await this.bound(conversation);
    if (!b) return { output: text("This session has ended."), isError: true, control: { terminate: true } };
    const listed = b.round.some((c) => c.id === callId);
    // A call missing from the round as recorded (a reply recorded before an eviction lost it) runs on its own.
    if (!listed) b.round = [...b.round, { id: callId, name, args }];
    const outcomes = await this.runRound(b, signal, listed ? undefined : { id: callId, args });
    const outcome = outcomes.get(callId) ?? { observation: "Not run.", error: true };
    const terminate = b.finished || b.lastRound;
    const left = b.loaded.recipe.budget.turns - b.turns;
    const meterLine = b.loaded.recipe.meter
      ? formatSandboxMeter({
          turn: b.turns,
          maxTurns: b.loaded.recipe.budget.turns,
          contextChars: b.contextChars,
          contextWindowChars: PI_CONTEXT_WINDOW * 4,
          inputTokens: b.inputTokens,
          cachedTokens: b.cachedTokens,
          outputTokens: b.outputTokens,
          elapsedMs: Date.now() - b.startedAt,
          wallMs: b.loaded.recipe.budget.wallMs,
        })
      : defaultBudgetLine(left);
    const budgetLine = terminate ? "" : `\n\n${b.loaded.recipe.budgetLine?.(b.state, left) ?? meterLine}`;
    return { output: text(`${fitResult(outcome.observation, b.loaded.recipe.resultChars)}${budgetLine}`), ...(outcome.error ? { isError: true } : {}), ...(terminate ? { control: { terminate: true } } : {}) };
  }

  private async runRound(b: Binding, signal: AbortSignal, own?: { id: string; args: unknown }): Promise<Map<string, ToolOutcome>> {
    const stored = new Map(this.db().exec<{ call_id: string; outcome: string }>("SELECT call_id, outcome FROM pi_calls WHERE conversation = ?", b.conversation)
      .toArray().map((r) => [r.call_id, JSON.parse(r.outcome) as ToolOutcome]));
    // Calls that only read may run together: a run of them next to each
    // other in the round starts at once, and each is still recorded in the round's order.
    const together = new Set(b.loaded.recipe.concurrent ?? []);
    const limit = b.loaded.recipe.callsPerTurn ?? CALLS_PER_TURN;
    const resultLimit = b.loaded.recipe.resultChars ?? 12_000;
    const promptContextId = `session:${b.operationId}`;
    type TimedOutcome = { outcome: ToolOutcome; startedAt: string; durationMs: number; concurrent: boolean };
    const started = new Map<string, Promise<TimedOutcome>>();
    const run = async (call: { id: string; name: string }, args: unknown, concurrent: boolean): Promise<TimedOutcome> => {
      b.loaded.onToolStart?.(call.name, args);
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();
      const outcome = await this.traces.tool(b, call.name, call.id, () => call.name === WEB_SEARCH ? this.search(b, args, signal)
        : runTool(b.tools, b.loaded.recipe.policy, { name: call.name, input: args }, { state: b.state, signal, recipe: b.loaded.recipe.id, stage: (_n, work) => work() }));
      return { outcome, startedAt, durationMs: Math.max(0, Date.now() - startedMs), concurrent };
    };
    for (const [index, call] of b.round.entries()) {
      this.assertRunning();
      signal.throwIfAborted();
      if (stored.has(call.id)) continue;
      const args = own?.id === call.id ? own.args : call.args;
      if (!b.finished && together.has(call.name) && !started.has(call.id)) {
        const batch: RoundCall[] = [];
        for (let k = index; k < b.round.length && k < limit && together.has(b.round[k]!.name); k++) {
          const next = b.round[k]!;
          if (stored.has(next.id) || started.has(next.id)) continue;
          batch.push(next);
        }
        const isConcurrent = batch.length > 1;
        for (const next of batch) {
          const work = run(next, own?.id === next.id ? own.args : next.args, isConcurrent);
          work.catch(() => undefined);
          started.set(next.id, work);
        }
      }
      const wasFinishedBeforeCall = b.finished;
      let executed: TimedOutcome;
      if (wasFinishedBeforeCall) executed = { outcome: { observation: "Not run: the analysis is already settled." }, startedAt: new Date().toISOString(), durationMs: 0, concurrent: false };
      else if (index >= limit) executed = { outcome: { observation: `Not run: at most ${limit} calls run per turn; call it again.`, error: true }, startedAt: new Date().toISOString(), durationMs: 0, concurrent: false };
      else if (started.has(call.id)) executed = await started.get(call.id)!;
      else executed = await run(call, args, false);
      let outcome = executed.outcome;
      if (outcome.asked) { b.asked = outcome.asked; outcome = { observation: "Waiting for the reader to confirm." }; }
      if (b.asked || b.loaded.recipe.settled(b.state)) b.finished = true;
      b.quiet = 0;
      const rawArgs = JSON.stringify(args ?? {});
      const maxObs = outcome.error ? 10_000 : 6_000;
      const resultTruncatedForModel = outcome.observation.length > resultLimit;
      const gate = wasFinishedBeforeCall
        ? { gateCategory: "already-settled" as const, gateLabel: "已结算跳过" }
        : index >= limit
          ? { gateCategory: "calls-per-turn" as const, gateLabel: "超出单轮调用上限" }
          : outcome.error
            ? classifyToolHarnessGate(call.name, outcome.observation)
            : null;
      const harness: TraceToolHarnessMeta | undefined = (resultTruncatedForModel || gate)
        ? {
            ...(resultTruncatedForModel ? {
              resultTruncatedForModel: true,
              originalObservationChars: outcome.observation.length,
              modelResultLimitChars: resultLimit,
            } : {}),
            ...(gate ?? {}),
          }
        : undefined;
      const traceTool: TraceToolCall = {
        callId: call.id,
        name: call.name.slice(0, 64),
        args: rawArgs.slice(0, 4000),
        observation: outcome.observation.slice(0, maxObs),
        durationMs: executed.durationMs,
        startedAt: executed.startedAt,
        error: Boolean(outcome.error),
        ...(executed.concurrent ? { concurrent: true } : {}),
        ...(rawArgs.length > 4000 || outcome.observation.length > maxObs ? { truncated: true } : {}),
        ...(harness ? { harness } : {}),
      };
      const turnRow = this.readTurnTraceRow(b.conversation, b.turns) ?? {
        step: b.turns,
        phase: b.loaded.recipe.id,
        kind: "pi-turn" as const,
        model: b.loaded.model,
        provider: this.resolvedProviderFor(b.loaded.model, b.loaded.providerId).providerId,
        effort: b.loaded.effort,
        startedAt: executed.startedAt,
        endedAt: new Date().toISOString(),
        llmDurationMs: 0,
        toolDurationMs: 0,
        totalDurationMs: 0,
        usage: normalizeUsage({}),
        thinking: "",
        text: index === 0 ? b.said.slice(0, 20_000) : "",
        tools: [],
        promptContextId,
        guidance: { source: "captured" as const, promptContextId },
      };
      const nowIso = new Date().toISOString();
      const startMs = turnRow.startedAt ? Date.parse(turnRow.startedAt) : Number.NaN;
      const totalDurationMs = Number.isFinite(startMs)
        ? Math.max(turnRow.llmDurationMs, Date.now() - startMs)
        : turnRow.llmDurationMs + turnRow.tools.reduce((s, t) => s + (t.durationMs ?? 0), 0) + executed.durationMs;
      turnRow.tools = [...turnRow.tools, traceTool];
      turnRow.endedAt = nowIso;
      turnRow.totalDurationMs = totalDurationMs;
      turnRow.toolDurationMs = Math.max(0, totalDurationMs - turnRow.llmDurationMs);
      this.saveTurnTrace(b.conversation, turnRow);

      this.trail(b, { turn: b.turns, thought: index === 0 ? b.said : "", action: call.name.slice(0, 40), input: rawArgs.slice(0, 4000), observation: outcome.observation.slice(0, outcome.error ? 12_000 : 4000), ...(outcome.error ? { failed: true } : {}) });
      this.db().exec("INSERT OR REPLACE INTO pi_calls (conversation, call_id, outcome) VALUES (?, ?, ?)", b.conversation, call.id, JSON.stringify(outcome));
      this.persist(b);
      stored.set(call.id, outcome);
    }
    await this.reserveNext(b);
    const turnRow = this.readTurnTraceRow(b.conversation, b.turns);
    if (turnRow) {
      const terminate = b.finished || b.lastRound;
      const left = b.loaded.recipe.budget.turns - b.turns;
      const rawBudgetLine = terminate ? "" : (b.loaded.recipe.budgetLine?.(b.state, left) ?? defaultBudgetLine(left));
      const beforeEvents = (turnRow.guidance?.events ?? []).filter(e => e.timing === "before");
      const postEvents: TraceGuidanceEvent[] = [];
      for (const tool of turnRow.tools) {
        if (tool.harness?.resultTruncatedForModel) {
          const orig = tool.harness.originalObservationChars ?? tool.observation.length;
          const cap = tool.harness.modelResultLimitChars ?? resultLimit;
          postEvents.push({
            kind: "truncation",
            timing: "during",
            tone: "warn",
            label: `工具返回截断 · ${tool.name}`,
            text: `[Result cut: ${Math.max(0, orig - cap)} of ${orig} characters not shown. Ask for a narrower part.]`,
            meta: { originalChars: orig, limitChars: cap },
          });
        }
        if (tool.harness?.gateCategory) {
          postEvents.push({
            kind: "harness-gate",
            timing: "during",
            tone: "error",
            label: `${tool.harness.gateLabel ?? "系统拦截"} · ${tool.name}`,
            text: tool.observation.slice(0, 800),
            meta: { category: tool.harness.gateCategory, tool: tool.name },
          });
        }
      }
      const escalated = rawBudgetLine ? isBudgetLineEscalated(rawBudgetLine, left) : false;
      if (rawBudgetLine) {
        postEvents.push({
          kind: escalated ? "budget-escalation" : "budget-line",
          timing: "after",
          tone: escalated ? "warn" : "info",
          label: escalated ? "系统动态催促与预算引导" : "系统尾部预算引导",
          text: rawBudgetLine,
        });
      }
      if (terminate) {
        const lastTool = turnRow.tools.at(-1);
        if (lastTool) lastTool.harness = { ...lastTool.harness, terminated: true };
        postEvents.push({
          kind: "terminate",
          timing: "after",
          tone: b.finished ? "info" : "error",
          label: "系统终止控制 (terminate)",
          text: b.asked
            ? "等待用户确认，本轮后挂起会话"
            : b.finished
              ? "任务已结算，本轮后结束会话"
              : b.capped
                ? "触发请求配额熔断，强制终止"
                : "触发轮次/时长/Token 预算上限，强制终止",
        });
      }
      turnRow.promptContextId = promptContextId;
      turnRow.guidance = {
        source: "captured",
        promptContextId,
        ...(turnRow.guidance?.budgetState ? { budgetState: { ...turnRow.guidance.budgetState, lastRound: b.lastRound, capped: b.capped, quietCount: b.quiet } } : {}),
        ...(rawBudgetLine ? { budgetLine: rawBudgetLine, budgetEscalated: escalated } : {}),
        ...((beforeEvents.length + postEvents.length) > 0 ? { events: [...beforeEvents, ...postEvents] } : {}),
      };
      this.saveTurnTrace(b.conversation, turnRow);
    }
    this.traces.endTurn(b.conversation);
    return stored;
  }

  /** Reserve only after a round needs another request; a settling round spends no extra allowance. */
  private async reserveNext(b: Binding) {
    if (b.loaded.strictBudget || b.finished || b.lastRound || b.reservedAt !== null || !b.loaded.reserve) return;
    const reservedAt = Date.now();
    if (await b.loaded.reserve(b.state, reservedAt)) b.reservedAt = reservedAt;
    else { b.lastRound = true; b.capped = true; }
    this.persist(b);
  }

  /** The web search the native server tool did, as a client call to DeepSeek's search API, fed to the recipe's search tool. */
  private async search(b: Binding, args: unknown, signal: AbortSignal): Promise<ToolOutcome> {
    const native = b.tools.find((t) => t.nativeSearch)!;
    if (native.nativeSearch!.remaining(b.state) <= 0) return { observation: "No web searches are left; use the sources you have.", error: true };
    const query = typeof (args as { query?: unknown })?.query === "string" ? (args as { query: string }).query : "";
    let batch: { query: string; hits: unknown[]; error: string | null };
    try {
      const deepseekKey = resolveProviders(this.env).providers.find((p) => p.protocol === "deepseek" && p.hasKey)?.apiKey || this.env.DEEPSEEK_API_KEY;
      if (!deepseekKey) throw new Error("search is not configured");
      const ledger = b.loaded.ledger;
      const provider = new DeepSeekWebProvider({
        apiKey: deepseekKey,
        signal,
        record: (call) => recordAiUsage(this.env, aiUsageFromMetrics({ stage: call.stage, model: "search-fetch-api", ...(call.error ? { error: call.error } : {}) },
          { at: new Date(Date.now() - call.durationMs).toISOString(), durationMs: call.durationMs, provider: "deepseek", kind: ledger.kind, searchCalls: call.searchCalls,
            ...(ledger.ticker ? { ticker: ledger.ticker } : {}), ...(ledger.runId ? { runId: ledger.runId } : {}), ...(ledger.userHash ? { userHash: ledger.userHash } : {}), ...(ledger.conversationId ? { conversationId: ledger.conversationId } : {}) })),
      });
      const data = await provider.search({ query, maxResults: 8, excludeDomains: [SEC_DOMAIN, ...native.nativeSearch!.excluded ?? []] });
      batch = { query, hits: data.results.map((h) => ({ title: h.title, url: h.url, snippet: h.snippet, publishedAt: h.publishedAt ?? null, score: h.score ?? null })), error: null };
    } catch (error) {
      batch = { query, hits: [], error: `Web search failed (${error instanceof Error ? error.message.slice(0, 120) : "error"}); use another query or existing sources.` };
    }
    signal.throwIfAborted();
    return runTool(b.tools, b.loaded.recipe.policy, { name: native.name, input: batch }, { state: b.state, signal, recipe: b.loaded.recipe.id, stage: (_n, work) => work() });
  }
}

type PiAssistant = { content?: Array<{ type: string; text?: unknown; thinking?: unknown; id?: unknown; name?: unknown; arguments?: unknown }>; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number };
  stopReason?: string; errorMessage?: string };
