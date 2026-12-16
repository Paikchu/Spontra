import { finishReadingRequest, nextReading, restoreReading, type ReadingPass } from "./reading.ts";
import { bindReviewStorage, reviewBudgetSpent } from "../analysis/review.ts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  createRegistry,
  GenerationTask,
  Harness,
  hook,
  ProviderDoc,
  ToolTask,
  UsageDoc,
  type EntryRecord,
  type HookApi,
  type ToolExecutionResult,
  type ToolHookCall,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { WORKSPACE_IN, WORKSPACE_OUT, WORKSPACE_REVIEW, type WorkspaceFile } from "../computer/contract.ts";
import { mountWorkspaceFiles, resetWorkspacePaths } from "../computer/fs-helpers.ts";
import { appendOperatorSources, type OperatorSourceRecord } from "../computer/operator-sources.ts";
import { createComputerPiTools, createTaskWorkspace, type HostModuleDispatch } from "../computer/workspace.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { resolveModelTarget } from "../providers/index.ts";
import type { TracePromptContext, TraceStep, TraceToolSpec } from "../runs/article-trace-contract.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../runs/usage.ts";
import { listEndpoints } from "./endpoints.ts";
import { installPiModels, PI_PROVIDER, piModels, piThinkingLevel } from "./model.ts";
import { listStoredProviders } from "../providers/index.ts";
import { DEFAULT_REQUEST_TOKEN_LIMIT, filingBudgetNotice, installProviderRequestGate, reserveRequest, initializeRequestMeter } from "./request-budget.ts";
import {
  computeWorkspaceOutDigest,
  DEFAULT_GUARDRAIL_CONFIG,
  evaluateAfterTool,
  evaluateBeforeTool,
  evaluateTurnProgress,
  parseGuardrailState,
  recordModelRequest,
  resetGuardrailsForResume,
  type GuardrailState,
  type GuardrailStats,
} from "./guardrails.ts";
import { buildPromptContext, projectPiEntriesToTraceSteps, type PiSessionTrace } from "./trace-export.ts";
import { packState, unpackState } from "./state.ts";
import { currentPiTracer, emitTurnSpans, PiTurnTraces, type TurnTrace } from "./tracing.ts";
import { within } from "./within.ts";

export type PiRuntimeOutcome<O = unknown> = {
  output: O;
  reason: "finished" | "budget" | "failed" | "interrupted" | "cancelled";
  turns: number;
  asked: string | null;
  capped: boolean;
  turnTraces: TraceStep[];
  promptContext?: TracePromptContext;
  spent: number;
  state: unknown;
  guardrails?: GuardrailStats;
};

export type PiAgentSpec<TResult = unknown> = {
  kind: string;
  phase: string;
  label?: string;
  model: string;
  providerId?: string;
  effort: string;
  maxTurns: number;
  wallMs: number;
  maxTokens?: number;
  systemPrompt: string;
  workspaceFiles: WorkspaceFile[];
  enableExec?: boolean;
  resumePrompt?: string;
  bailoutHint?: string;
  /** Private host data, persisted outside the model-writable filesystem. */
  hostState?: {
    web: import("../computer/contract.ts").WorkspaceWebState;
    evidence?: Map<string, unknown>;
    review?: import("../analysis/index.ts").ReviewState;
    reading?: ReadingPass;
    preview?: { digest: string | null; mobileShots: string[] };
  };
  /** Optional host module handlers scoped to the workspace for this run. */
  hostModules?(workspace: ReturnType<typeof createTaskWorkspace>): HostModuleDispatch;
  ledger: { kind: string; ticker?: string; runId?: string; userHash?: string; conversationId?: string };
  strictBudget?: true;
  reserve?(now: number): Promise<boolean>;
  /** Optional deterministic pre-finish check run at most once if the agent stops before passing. */
  validateBeforeFinish?(workspace: ReturnType<typeof createTaskWorkspace>): Promise<{ ok: boolean; feedback?: string }>;
  /** Finalize deliverables, publish artifacts, and write run status once the Pi session finishes or stops. */
  finalize(ctx: {
    workspace: ReturnType<typeof createTaskWorkspace>;
    status: "done" | "unanswered";
    reason?: string;
    answerText: string;
    sessionTrace: PiSessionTrace;
    capped: boolean;
    /** Only a refusal by this attempt's cumulative token meter, never a stop or an account failure. */
    tokenLimitReached?: boolean;
    isStopped?: () => boolean;
  }): Promise<{ output: TResult; state: unknown; ok: boolean }>;
};

export type EndedPiSession = {
  operationId: string;
  kind: string;
  spec: unknown;
  state: unknown;
  active: boolean;
  startedAt: number;
  turns: number;
  spent: number;
  capped: boolean;
  finished: boolean;
  startupPending: boolean;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PiAgentLoader = (spec: any, options?: { skipWorkspaceFiles?: boolean }) => Promise<PiAgentSpec<any>>;

export type PiResumeRequest = {
  /** Unique idempotency operationId for this resumed run (e.g. `${baseOpId}:resume:${resumeId}`). */
  resumeOperationId: string;
  /** Optional follow-up user message (guidance, URLs to fetch, supplemental file index). */
  followUpPrompt?: string;
  /** Optional workspace files to mount WITHOUT clearing existing workspace contents. */
  extraFiles?: WorkspaceFile[];
  /** Optional operator source records to merge into `/workspace/in/operator/sources.json`. */
  operatorSources?: Array<OperatorSourceRecord & { content?: string }>;
  /** Optional shallow patch merged onto stored `spec` (undefined deletes keys). */
  specPatch?: Record<string, unknown>;
};

export type PiResumeResult =
  | {
      ok: true;
      operationId: string;
      resumeOperationId: string;
      session: string;
      model: string;
      provider: string;
      mode: "continue" | "submit";
    }
  | {
      ok: false;
      code: "not_found" | "already_running" | "already_done_needs_input" | "unsupported";
      error: string;
    };

export type RuntimeAgentOwner = {
  name: () => string;
  sql: SqlStorage;
  storage: DurableObjectStorage;
  env: unknown;
};

type RunRow = {
  operation_id: string;
  session_id: string;
  conversation_id: string;
  kind: string;
  phase: string;
  label: string | null;
  model: string;
  provider: string;
  effort: string;
  max_turns: number;
  wall_ms: number;
  strict_budget: number;
  spec: string;
  started_at: number;
  status: "running" | "done" | "failed" | "cancelled";
  repairs: number;
  capped: number;
  outcome: string | null;
  guardrail_state?: string | null;
  active_operation_id?: string | null;
  opening_prompt?: string | null;
};

const POLL_WAIT_MS = 20_000;

/**
 * Pure Pi Durable runtime inside a `TaskRunner` Durable Object:
 * - Zero custom tool loop / Recipe / nudge / truncation wrappers
 * - Uses `@cloudflare/computer` (`Workspace` + `CodemodeBackend`) + native `createPiTools`
 * - Derives Admin Trace steps losslessly from Pi's native transcript entries
 */
export class PiRuntime {
  readonly registry = createRegistry();
  readonly harness: PiHarness;
  readonly workspace: ReturnType<typeof createTaskWorkspace>;

  private readonly loadedByOp = new Map<string, PiAgentSpec<unknown>>();
  private readonly opByConversation = new Map<string, string>();
  private readonly hostModulesByOp = new Map<string, HostModuleDispatch>();
  private readonly providerSessions = new Map<string, string>();
  private readonly finishing = new Set<string>();
  private readonly activeToolStarts = new Map<string, number>();
  private readonly hostStateDigests = new Map<string, string>();

  private piRegistry: ReturnType<typeof piModels> | null = null;
  private tablesReady = false;
  private recoveryPending = false;
  private traceFlushPending = false;
  private readonly traces = new PiTurnTraces((turn) => this.enqueueTrace(turn));
  private installedTools: ToolRegistration[] = [];

  constructor(
    private readonly agent: RuntimeAgentOwner,
    private readonly loaders: Record<string, PiAgentLoader>,
    private readonly options: {
      models: () => string[];
      isStopped?: () => boolean;
      onSettled?: (operationId: string) => void;
      scheduleTraceFlush?: () => Promise<unknown>;
      scheduleRecovery?: () => Promise<unknown>;
    },
  ) {
    const env = this.env;
    this.workspace = createTaskWorkspace({
      storage: agent.storage as unknown as Parameters<typeof createTaskWorkspace>[0]["storage"],
      loader: env.LOADER,
      sessionId: agent.name(),
      dispatch: async (opId) => {
        if (opId && this.hostModulesByOp.has(opId)) {
          return this.hostModulesByOp.get(opId)!;
        }
        if (this.hostModulesByOp.size === 1) {
          return [...this.hostModulesByOp.values()][0]!;
        }
        // Re-hydrate after DO hibernation / cold alarm wake before serving a codemode host call.
        const row = opId
          ? this.rowByOp(opId)
          : this.hasTable("pi_runtime_runs")
            ? this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1").toArray()[0]
            : undefined;
        if (row) {
          await this.ensureLoaded(row);
          if (this.hostModulesByOp.has(row.operation_id)) {
            return this.hostModulesByOp.get(row.operation_id)!;
          }
        }
        return {};
      },
    });

    this.installExtensions();

    this.harness = new PiHarness({
      harness: async ({ storage, context, instrument }) => {
        await this.mountModels();
        const opts = instrument({
          models: this.piRegistry!,
          registry: this.registry,
          settings: {
            toolExecution: "parallel",
            afterFailedRun: "withdraw",
          },
        });
        const wiredWake = opts.onWake;
        return Harness.open(
          storage,
          {
            ...opts,
            onWake: (wake) => {
              wiredWake?.(wake);
              if (!wake.active) this.noticeIdle();
            },
          },
          context,
        );
      },
      defaults: {
        model: { provider: PI_PROVIDER, id: options.models()[0]! },
        maxTurns: 140,
      },
    });
  }

  private get env(): AnalysisEnv {
    return this.agent.env as AnalysisEnv;
  }

  private db(): SqlStorage {
    const sql = this.agent.sql;
    if (!this.tablesReady) {
      sql.exec(`CREATE TABLE IF NOT EXISTS pi_runtime_runs (
        operation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        phase TEXT NOT NULL,
        label TEXT,
        model TEXT NOT NULL,
        provider TEXT NOT NULL,
        effort TEXT NOT NULL,
        max_turns INTEGER NOT NULL,
        wall_ms INTEGER NOT NULL,
        strict_budget INTEGER NOT NULL DEFAULT 0,
        spec TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        repairs INTEGER NOT NULL DEFAULT 0,
        capped INTEGER NOT NULL DEFAULT 0,
        outcome TEXT,
        guardrail_state TEXT,
        active_operation_id TEXT
      )`);
      try {
        sql.exec("ALTER TABLE pi_runtime_runs ADD COLUMN guardrail_state TEXT");
      } catch {
        // Column already exists on initialized tables.
      }
      try {
        sql.exec("ALTER TABLE pi_runtime_runs ADD COLUMN active_operation_id TEXT");
      } catch {
        // Column already exists on initialized tables.
      }
      try {
        sql.exec("ALTER TABLE pi_runtime_runs ADD COLUMN opening_prompt TEXT");
      } catch {
        // Column already exists on initialized tables.
      }
      sql.exec("CREATE TABLE IF NOT EXISTS pi_trace_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn TEXT NOT NULL)");
      sql.exec("CREATE TABLE IF NOT EXISTS pi_host_state (operation_id TEXT, section TEXT, item TEXT, payload TEXT, PRIMARY KEY(operation_id,section,item))");
      initializeRequestMeter(sql);
      this.tablesReady = true;
    }
    return sql;
  }

  private loadGuardrailState(row: RunRow): GuardrailState {
    return parseGuardrailState(row.guardrail_state);
  }

  private saveGuardrailState(operationId: string, state: GuardrailState) {
    this.db().exec("UPDATE pi_runtime_runs SET guardrail_state = ? WHERE operation_id = ?", JSON.stringify(state), operationId);
  }

  private activeOpIdOf(row: RunRow): string {
    return row.active_operation_id || row.operation_id;
  }

  private installExtensions() {
    this.installedTools = createComputerPiTools(this.workspace, {
      metadataForConversation: (convId) => {
        const opId = this.opByConversation.get(convId) ?? this.rowByConversation(convId)?.operation_id;
        return opId ? { operationId: opId } : undefined;
      },
    });

    this.registry.install({
      name: "spontra.workspace",
      tools: this.installedTools,
    });

    this.registry.install({
      name: "spontra.guardrails",
      hooks: [
        hook(ToolTask, {
          beforeTool: async (call: ToolHookCall, api: HookApi) => {
            if (call.parent) return undefined;
            const convId = String(api.conversationId);
            const row = this.rowByConversation(convId);
            if (!row) return undefined;
            this.activeToolStarts.set(`${convId}:${call.id || call.name}`, Date.now());
            const loaded = await this.ensureLoaded(row);
            if (call.name === "exec" && loaded?.enableExec === false) {
              return { block: "exec is disabled for this task; use direct file tools or conclude directly." };
            }
            const gs = this.loadGuardrailState(this.rowByConversation(convId) ?? row);
            const verdict = evaluateBeforeTool(gs, call);
            this.saveGuardrailState(row.operation_id, gs);
            return verdict.block ? { block: verdict.block } : undefined;
          },
          afterTool: async (call: ToolHookCall, result: ToolExecutionResult, api: HookApi) => {
            if (call.parent) return undefined;
            const convId = String(api.conversationId);
            const row = this.rowByConversation(convId);
            if (!row) return undefined;
            const toolKey = `${convId}:${call.id || call.name}`;
            const toolStartedAt = this.activeToolStarts.get(toolKey);
            this.activeToolStarts.delete(toolKey);
            this.traces.recordTool(convId, {
              name: call.name,
              callId: call.id || call.name,
              durationMs: toolStartedAt ? Math.max(0, Date.now() - toolStartedAt) : 0,
              error: Boolean(result.isError),
            });
            const loaded = await this.ensureLoaded(row);
            const gs = this.loadGuardrailState(this.rowByConversation(convId) ?? row);
            if (call.name === "exec") this.persistHostState(row.operation_id, this.activeOpIdOf(row));
            const verdict = evaluateAfterTool(gs, call, result, {
              ...DEFAULT_GUARDRAIL_CONFIG,
              ...(loaded?.bailoutHint ? { bailoutHint: loaded.bailoutHint } : {}),
            });
            this.saveGuardrailState(row.operation_id, gs);
            if (verdict.tripCircuit) {
              this.db().exec("UPDATE pi_runtime_runs SET capped = 1 WHERE operation_id = ?", row.operation_id);
              await this.harness.sessions.get(row.session_id).abort(this.activeOpIdOf(row)).catch(() => undefined);
            }
            if (!verdict.appendWarning) return undefined;
            return {
              ...result,
              output: [...(result.output ?? []), { type: "text", text: verdict.appendWarning }],
            };
          },
        }),
      ],
    });

    this.registry.install({
      name: "spontra.runtime",
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async (req, api: HookApi, context: Context) => {
            const convId = String(api.conversationId);
            const provider = await api.snapshot(ProviderDoc, api.conversationId, context).catch(() => null);
            if (provider) this.providerSessions.set(provider.sessionId, convId);
            const initialRow = this.rowByConversation(convId);
            if (!initialRow) return undefined;
            this.env.PI_ACTIVE_MODEL = initialRow.model;
            if (Date.now() - initialRow.started_at > initialRow.wall_ms || this.options.isStopped?.()) {
              this.db().exec("UPDATE pi_runtime_runs SET capped = 1 WHERE operation_id = ?", initialRow.operation_id);
              await this.harness.sessions.get(initialRow.session_id).abort(this.activeOpIdOf(initialRow)).catch(() => undefined);
              return undefined;
            }
            const loaded = await this.ensureLoaded(initialRow);
            const outDigest = await computeWorkspaceOutDigest(this.workspace.fs);
            const row = this.rowByConversation(convId) ?? initialRow;
            const gs = this.loadGuardrailState(row);
            const monotonicTurn = recordModelRequest(gs);
            const turnInSlice = gs.resumeRequests ?? monotonicTurn;
            const reading = loaded?.hostState?.reading;
            if (reading && reading.completed < reading.pages.length) gs.newInfoSinceCheck = true;
            const progress = evaluateTurnProgress(gs, outDigest, turnInSlice, {
              ...DEFAULT_GUARDRAIL_CONFIG,
              ...(loaded?.bailoutHint ? { bailoutHint: loaded.bailoutHint } : {}),
            });
            this.saveGuardrailState(row.operation_id, gs);
            if (progress.earlyExit) {
              this.db().exec("UPDATE pi_runtime_runs SET capped = 1 WHERE operation_id = ?", row.operation_id);
              await this.harness.sessions.get(row.session_id).abort(this.activeOpIdOf(row)).catch(() => undefined);
              return undefined;
            }
            this.traces.beginTurn({ kind: row.kind, conversation: convId }, row.model, monotonicTurn, row.provider);
            if (loaded && !loaded.strictBudget && loaded.reserve) {
              const allowed = await loaded.reserve(Date.now()).catch(() => false);
              if (!allowed) {
                this.db().exec("UPDATE pi_runtime_runs SET capped = 1 WHERE operation_id = ?", row.operation_id);
                await this.harness.sessions.get(row.session_id).abort(this.activeOpIdOf(row)).catch(() => undefined);
                return undefined;
              }
            }
            const remaining = row.max_turns - turnInSlice;
            if (!progress.steerMessage && (remaining === 8 || remaining === 4)) {
              progress.steerMessage = "Only "+remaining+" turns remain. Stop exploration, verify and finish now. State unresolved gaps explicitly.";
            }
            const reviewState=loaded?.hostState?.review;
            if(reviewState){
              const lastReview=reviewState.rounds.at(-1);
              if (reading && !lastReview && turnInSlice === Math.floor(row.max_turns / 3)) {
                progress.steerMessage = "One third of your turns used. Write out/metrics.json and start the report now. Save enough time for preview and independent corrections.";
              }
              if (lastReview?.verdict==="approve")progress.steerMessage="Independent review passed. Submit the exact approved draft immediately.";
              else if(remaining===30 || remaining===16 || remaining===8) progress.steerMessage="Reserve time for independent review. Stop broad exploration and submit a technically checked draft. Resolve objections with evidence.";
              else if(gs.zeroDeltaTurns>=4 && gs.zeroDeltaTurns<6)progress.steerMessage="Recent searches added little new evidence. Test a competing explanation, or move to verification.";
            }
            if (row.kind === "filing" && (!row.strict_budget||reviewState)) {
              const notice = filingBudgetNotice(this.db(),row.operation_id,loaded?.maxTokens ?? DEFAULT_REQUEST_TOKEN_LIMIT);
              if (notice) progress.steerMessage = [progress.steerMessage,notice].filter(Boolean).join("\n");
            }
            const images = await reading?.pages[reading.completed]?.images?.() ?? [];
            if (reading && reading.completed < reading.pages.length) {
              progress.steerMessage = nextReading(reading) ?? progress.steerMessage;
              this.persistHostState(row.operation_id, this.activeOpIdOf(row));
            }
            if (progress.steerMessage) {
              return {
                messages: [
                  ...req.messages,
                  {
                    role: "user",
                    content: [{ type: "text", text: progress.steerMessage }, ...images],
                    timestamp: Date.now(),
                  },
                ] as Message[],
              };
            }
            return undefined;
          },
          afterResponse: async (message: AssistantMessage, api: HookApi) => {
            const convId = String(api.conversationId);
            const row = this.rowByConversation(convId);
            if (!row) return;
            const loaded = await this.ensureLoaded(row);
            const reading = loaded?.hostState?.reading;
            if (reading?.pending !== undefined) {
              finishReadingRequest(reading, message.stopReason);
              this.persistHostState(row.operation_id, this.activeOpIdOf(row));
            }
            const u = message.usage;
            const inputTokens = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
            const outputTokens = u?.output ?? 0;
            const failed = message.stopReason === "error" || message.stopReason === "aborted";
            const startedAt = new Date(typeof message.timestamp === "number" ? message.timestamp : Date.now()).toISOString();
            const durationMs = typeof message.durationMs === "number" ? Math.max(0, Math.round(message.durationMs)) : 0;
            const gsAfter = this.loadGuardrailState(this.rowByConversation(convId) ?? row);
            const turnCount = Math.max(1, gsAfter.totalRequests ?? gsAfter.lastCheckedTurn ?? 1);
            this.traces.endChat(convId, {
              inputTokens,
              outputTokens,
              cacheReadTokens: u?.cacheRead ?? 0,
              cacheCreationTokens: u?.cacheWrite ?? 0,
              finishReason: String(message.stopReason),
              error: failed,
            });
            await recordAiUsage(
              this.env,
              aiUsageFromMetrics(
                {
                  stage: `${row.kind}-t${turnCount}`,
                  model: row.model,
                  mode: "pi-turn",
                  finishReason: message.stopReason,
                  usage: {
                    prompt_tokens: inputTokens,
                    completion_tokens: outputTokens,
                    prompt_tokens_details: { cached_tokens: u?.cacheRead ?? 0 },
                    ...(typeof u?.reasoning === "number" ? { completion_tokens_details: { reasoning_tokens: u.reasoning } } : {}),
                  },
                  ...(failed ? { error: String(message.errorMessage ?? message.stopReason).slice(0, 200) } : {}),
                },
                {
                  at: startedAt,
                  durationMs,
                  provider: row.provider,
                  ...(loaded?.ledger ?? { kind: row.kind }),
                },
              ),
            );
          },
          onYield: async (_answer, api: HookApi) => {
            const convId = String(api.conversationId);
            const row = this.rowByConversation(convId);
            if (!row) return undefined;
            const loaded = await this.ensureLoaded(row);
            const reading = loaded?.hostState?.reading;
            if (reading && reading.completed < reading.pages.length) {
              return { kind: "continue" as const, continue: "Continue the required reading and save your research notes." };
            }
            if (!loaded?.validateBeforeFinish) return undefined;
            const limit = loaded.hostState?.review ? 4 : DEFAULT_GUARDRAIL_CONFIG.maxYieldRepairs;
            if (row.repairs >= limit && !loaded.hostState?.review) return undefined;
            const verdict = await loaded.validateBeforeFinish(this.workspace).catch((err) => ({
              ok: false,
              feedback: `Verification threw an error: ${err instanceof Error ? err.message : String(err)}`,
            }));
            if (loaded.hostState?.review) this.persistHostState(row.operation_id,this.activeOpIdOf(row));
            if (verdict.ok || !verdict.feedback || row.repairs >= limit || reviewBudgetSpent(loaded.hostState?.review)) return undefined;
            this.db().exec("UPDATE pi_runtime_runs SET repairs = repairs + 1 WHERE operation_id = ?", row.operation_id);
            return {
              kind: "continue" as const,
              continue: verdict.feedback,
            };
          },
          afterRun: async (runSummary, api: HookApi) => {
            const convId = String(api.conversationId);
            this.traces.endTurn(convId);
            const row = this.rowByConversation(convId);
            if (!row) return undefined;
            await this.finalizeRun(row, "done", runSummary.reason);
            return undefined;
          },
        }),
      ],
    });
  }

  private rowByOp(operationId: string): RunRow | undefined {
    return this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE operation_id = ?", operationId).toArray()[0];
  }

  private rowByConversation(conversationId: string): RunRow | undefined {
    return this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE conversation_id = ?", conversationId).toArray()[0];
  }

  private async mountModels() {
    const [endpoints, providers] = this.env.DB
      ? await Promise.all([listEndpoints(this.env.DB), listStoredProviders(this.env.DB)])
      : [[], []];
    this.env.AI_ENDPOINTS = JSON.stringify(endpoints);
    this.env.AI_PROVIDERS = JSON.stringify(providers);
    const ids = [...this.options.models()];
    if (this.piRegistry) {
      installPiModels(this.piRegistry, this.env, ids, endpoints, providers);
      return;
    }
    this.piRegistry = piModels(this.env, ids, endpoints, providers);
    installProviderRequestGate(this.piRegistry, async (providerSession) => {
      const convId = providerSession ? this.providerSessions.get(providerSession) : undefined;
      const active = convId ? [this.rowByConversation(convId)] :
        this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE status='running' LIMIT 2").toArray();
      const row = active.length === 1 ? active[0] : undefined;
      if (!row || row.status !== "running") throw new Error("Cannot attribute provider request");
      const spec = await this.ensureLoaded(row);
      if (!spec) throw new Error("Missing agent specification");
      return async (estimate) => {
        const op = row.operation_id;
        const cap = () => {
          this.db().exec("UPDATE pi_runtime_runs SET capped = 1 WHERE operation_id = ?", op);
          throw new Error("Provider request budget exhausted");
        };
        if (reviewBudgetSpent(spec.hostState?.review)) return cap();
        if (row.capped || this.options.isStopped?.() || Date.now() - row.started_at > row.wall_ms) return cap();
        if (row.strict_budget && !(await spec.reserve?.(Date.now()))) return cap();
        const limit = spec.maxTokens ?? DEFAULT_REQUEST_TOKEN_LIMIT;
        const attempt = this.activeOpIdOf(row);
        const settle = reserveRequest(this.db(),op,attempt,estimate,limit);
        if (!settle) {
          if (row.kind === "filing" && !row.strict_budget && Number.isSafeInteger(estimate) && estimate > 0 && Number.isSafeInteger(limit) && limit > 0) {
            this.db().exec("INSERT OR IGNORE INTO pi_host_state VALUES (?, 'token-limit', ?, 'true')",op,attempt);
          }
          return cap();
        }
        return settle;
      };
    });
  }

  private bindReview(op:string,spec:PiAgentSpec){
    const state=spec.hostState?.review;
    if(!state)return;
    bindReviewStorage(state,()=>{
      if(this.loadedByOp.get(op)!==spec)throw Error("Review session superseded");
      const db=this.db();
      const saved=db.exec<{payload:string}>("SELECT payload FROM pi_host_state WHERE operation_id=? AND section='review' AND item='state'",op).toArray()[0];
      if(saved && JSON.parse(saved.payload).calls>state.calls)throw Error("Stale review budget");
      db.exec("INSERT INTO pi_host_state VALUES (?, 'review','state',?) ON CONFLICT(operation_id,section,item) DO UPDATE SET payload=excluded.payload",op,JSON.stringify(state));
    });
  }
  private restoreHostState(op: string, spec: PiAgentSpec, attempt?: string) {
    const state = spec.hostState;
    if (!state) return;
    for (const row of this.db().exec<{section:string; item:string; payload:string}>(
      "SELECT section,item,payload FROM pi_host_state WHERE operation_id=?",op).toArray()) {
      this.hostStateDigests.set(`${op}\0${row.section}\0${row.item}`, row.payload);
      const value = JSON.parse(row.payload);
      if (row.section === "usage") Object.assign(state.web, value);
      if (row.section === "page") state.web.fetched[row.item] = value;
      if (row.section === "evidence") state.evidence?.set(row.item, value);
      if (row.section === "reading" && state.reading) restoreReading(state.reading, value);
      if (row.section === "review" && state.review) Object.assign(state.review,value);
      if (row.section === "preview" && attempt === row.item && state.preview) {
        state.preview.digest = value.digest;
        state.preview.mobileShots = value.mobileShots;
      }
    }
  }

  private persistHostState(op: string, attempt: string) {
    const state = this.loadedByOp.get(op)?.hostState;
    if (!state) return;
    const save = (section: string, key: string, data: unknown) => {
      const json = JSON.stringify(data);
      const cacheKey = `${op}\0${section}\0${key}`;
      if (this.hostStateDigests.get(cacheKey) === json) return;
      this.db().exec(
        "INSERT INTO pi_host_state VALUES (?,?,?,?) ON CONFLICT(operation_id,section,item) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload",
        op, section, key, json,
      );
      this.hostStateDigests.set(cacheKey, json);
    };
    const { used, hits, fetched } = state.web;
    save("usage", "", {used, hits});
    for (const [id,page] of Object.entries(fetched)) save("page", id, page);
    for (const [id,item] of state.evidence ?? []) save("evidence", id, item);

    if (state.reading) {
      const { digest, completed, pending } = state.reading;
      save("reading", "", { digest, completed, pending });
    }
    if (state.preview) save("preview",attempt,state.preview);
  }

  private async ensureLoaded(row: RunRow): Promise<PiAgentSpec<unknown> | null> {
    const existing = this.loadedByOp.get(row.operation_id);
    if (existing) {
      if (existing.hostModules && !this.hostModulesByOp.has(row.operation_id)) {
        this.hostModulesByOp.set(row.operation_id, existing.hostModules(this.workspace));
      }
      return existing;
    }
    const loader = this.loaders[row.kind];
    if (!loader) return null;
    const loaded = await loader(JSON.parse(row.spec), { skipWorkspaceFiles: true });
    this.restoreHostState(row.operation_id, loaded, this.activeOpIdOf(row));
    this.loadedByOp.set(row.operation_id, loaded);
    this.bindReview(row.operation_id,loaded);
    this.opByConversation.set(row.conversation_id, row.operation_id);
    if (loaded.hostModules) {
      this.hostModulesByOp.set(row.operation_id, loaded.hostModules(this.workspace));
    }
    return loaded;
  }

  /** Starts one idempotent pure-Pi session over `@cloudflare/computer` Workspace. */
  async start(
    kind: string,
    spec: unknown,
    opening: string,
    options: { operationId: string },
  ): Promise<{ operationId: string; session: string; refused?: "capped" }> {
    const existing = this.rowByOp(options.operationId);
    if (existing) {
      return {
        operationId: existing.operation_id,
        session: existing.session_id,
        ...(existing.capped && !existing.session_id ? { refused: "capped" as const } : {}),
      };
    }

    const activeOther = this.db()
      .exec<{ operation_id: string }>(
        "SELECT operation_id FROM pi_runtime_runs WHERE status = 'running' AND operation_id <> ? LIMIT 1",
        options.operationId,
      )
      .toArray()[0];
    if (activeOther) {
      throw new Error(
        `Cannot start Pi session "${options.operationId}" while "${activeOther.operation_id}" is still running on this shared DO workspace.`,
      );
    }

    const loader = this.loaders[kind];
    if (!loader) throw new Error(`Unknown Pi runtime loader: ${kind}`);
    const loaded = await loader(spec);
    if (!loaded.strictBudget && loaded.reserve && !(await loaded.reserve(Date.now()))) {
      const outcome: PiRuntimeOutcome = {
        output: null,
        reason: "budget",
        turns: 0,
        asked: null,
        capped: true,
        turnTraces: [],
        spent: 0,
        state: null,
      };
      this.db().exec(
        `INSERT OR REPLACE INTO pi_runtime_runs (
          operation_id, session_id, conversation_id, kind, phase, label, model, provider, effort,
          max_turns, wall_ms, strict_budget, spec, started_at, status, capped, outcome
        ) VALUES (?, '', '', ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, 'failed', 1, ?)`,
        options.operationId,
        kind,
        loaded.phase,
        loaded.label ?? null,
        loaded.model,
        loaded.effort,
        loaded.maxTurns,
        loaded.wallMs,
        loaded.strictBudget ? 1 : 0,
        JSON.stringify(spec ?? null),
        Date.now(),
        packState(outcome),
      );
      return { operationId: options.operationId, session: "", refused: "capped" };
    }

    await this.mountModels();
    const target = resolveModelTarget(this.env, loaded.model, { providerId: loaded.providerId });
    const clampEffort = (effort: string) =>
      target.supportedEfforts.includes(effort as never) ? effort : (target.supportedEfforts[0] ?? "off");
    const resolvedThinking = (target.fixedThinkingLevel as ReturnType<typeof piThinkingLevel>)
      ?? (target.supportedEfforts.length
        ? (clampEffort(piThinkingLevel(loaded.model, loaded.effort)) as ReturnType<typeof piThinkingLevel>)
        : "off");

    await resetWorkspacePaths(this.workspace.fs, [WORKSPACE_IN, WORKSPACE_OUT, WORKSPACE_REVIEW]);
    await mountWorkspaceFiles(this.workspace.fs, loaded.workspaceFiles);

    const session = await this.harness.sessions.create({
      agent: {
        model: { provider: target.piProviderId, modelId: loaded.model },
        thinkingLevel: resolvedThinking,
        maxTurns: loaded.maxTurns,
        instructions: loaded.systemPrompt,
      },
    });
    const conv = await this.harness.conversation(session.id);
    const convId = String(conv.id);

    this.loadedByOp.set(options.operationId, loaded);
    this.bindReview(options.operationId,loaded);
    this.opByConversation.set(convId, options.operationId);
    if (loaded.hostModules) {
      this.hostModulesByOp.set(options.operationId, loaded.hostModules(this.workspace));
    }

    this.db().exec(
      `INSERT OR REPLACE INTO pi_runtime_runs (
        operation_id, session_id, conversation_id, kind, phase, label, model, provider, effort,
        max_turns, wall_ms, strict_budget, spec, started_at, status, active_operation_id, opening_prompt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
      options.operationId,
      session.id,
      convId,
      kind,
      loaded.phase,
      loaded.label ?? null,
      loaded.model,
      target.providerId,
      loaded.effort,
      loaded.maxTurns,
      loaded.wallMs,
      loaded.strictBudget ? 1 : 0,
      JSON.stringify(spec ?? null),
      Date.now(),
      options.operationId,
      opening,
    );

    await session.submit(opening, { operationId: options.operationId });
    return { operationId: options.operationId, session: session.id };
  }

  /**
   * Resumes a prior Pi session in-place WITHOUT clearing `/workspace/` or losing its transcript.
   * Re-reads active provider/model routing from D1, mounts optional new supplements/files,
   * resets loop/error guardrails, and calls `session.submit(followUp)` or `session.continue()`.
   */
  async resume(operationId: string, opts: PiResumeRequest): Promise<PiResumeResult> {
    const row = this.rowByOp(operationId);
    if (!row || !row.session_id) {
      return {
        ok: false,
        code: "not_found",
        error: "该 runId 没有可续跑的 Pi 会话现场（可能是旧架构运行记录或未启动会话），请点击「重新分析」开启新任务。",
      };
    }
    if (row.status === "running") {
      return {
        ok: false,
        code: "already_running",
        error: "该运行记录仍在执行中，请等待其结束后再续跑。",
      };
    }

    const session = this.harness.sessions.get(row.session_id);
    if (await session.busy().catch(() => true)) {
      return {
        ok: false,
        code: "already_running",
        error: "该会话当前仍在后台执行，请稍后再试。",
      };
    }

    const followUp = opts.followUpPrompt?.trim() || "";
    if (!followUp && row.status === "done") {
      return {
        ok: false,
        code: "already_done_needs_input",
        error: "该运行已完成；沿此 runId 续跑时请填写新的指引、文章链接或补充信息，若需全量重跑请点击「重新分析」。",
      };
    }

    const loader = this.loaders[row.kind];
    if (!loader) {
      return { ok: false, code: "unsupported", error: `Unknown Pi runtime loader: ${row.kind}` };
    }

    const rawSpec = (row.spec ? JSON.parse(row.spec) : {}) as Record<string, unknown>;
    const nextSpec: Record<string, unknown> = { ...rawSpec };
    if (opts.specPatch) {
      for (const [k, v] of Object.entries(opts.specPatch)) {
        if (v === undefined) delete nextSpec[k];
        else nextSpec[k] = v;
      }
    }

    if (row.kind === "filing") {
      // A resume cannot silently skip the review policy or reuse a prior approval after new evidence.
      nextSpec.analysisReview=rawSpec.analysisReview;
      if(rawSpec.analysisReview&&opts.operatorSources?.length) {
        const context=(rawSpec.operatorContext ?? {}) as {supplements?:unknown[]};
        nextSpec.operatorContext={...context,supplements:[...(context.supplements??[]),...opts.operatorSources.filter(s=>s.kind==="operator"&&s.content)]};
      }
      const last = row.outcome ? unpackState<PiRuntimeOutcome>(row.outcome) : null;
      const version = (last?.state as { version?: number } | null)?.version;
      if (typeof version === "number") nextSpec.targetVersion = version;
      if (nextSpec.targetVersion === undefined) {
        return { ok: false, code: "unsupported", error: "缺少原始版本，请从最新报告重新分析。" };
      }
    }
    await this.mountModels();

    this.loadedByOp.delete(row.operation_id);
    this.hostModulesByOp.delete(row.operation_id);
    const loaded = await loader(nextSpec, { skipWorkspaceFiles: true });
    this.restoreHostState(row.operation_id, loaded);

    const target = resolveModelTarget(this.env, loaded.model, { providerId: loaded.providerId });
    await session.setModel({ provider: target.piProviderId, id: loaded.model });

    if (opts.extraFiles?.length) {
      await mountWorkspaceFiles(this.workspace.fs, opts.extraFiles);
    }
    if (opts.operatorSources?.length) {
      await appendOperatorSources(this.workspace.fs, opts.operatorSources);
    }

    const gs = this.loadGuardrailState(row);
    resetGuardrailsForResume(gs);

    this.loadedByOp.set(row.operation_id, loaded);
    this.bindReview(row.operation_id,loaded);
    this.opByConversation.set(row.conversation_id, row.operation_id);
    if (loaded.hostModules) {
      this.hostModulesByOp.set(row.operation_id, loaded.hostModules(this.workspace));
    }

    this.db().exec(
      `UPDATE pi_runtime_runs
       SET status = 'running', outcome = NULL, capped = 0, repairs = 0,
           started_at = ?, model = ?, provider = ?, effort = ?, max_turns = ?, wall_ms = ?,
           spec = ?, active_operation_id = ?, guardrail_state = ?
       WHERE operation_id = ?`,
      Date.now(),
      loaded.model,
      target.providerId,
      loaded.effort,
      loaded.maxTurns,
      loaded.wallMs,
      JSON.stringify(nextSpec),
      opts.resumeOperationId,
      JSON.stringify(gs),
      row.operation_id,
    );

    let dispatchMode: "continue" | "submit";
    if (followUp) {
      await session.submit(followUp, { operationId: opts.resumeOperationId });
      dispatchMode = "submit";
    } else {
      const entries = await session.messages().catch(() => []);
      const lastEntry = entries.at(-1);
      const endsInCompletedAnswer = Boolean(
        lastEntry
        && AssistantEntry.is(lastEntry)
        && ((lastEntry.model?.[0] as AssistantMessage | undefined)?.stopReason === "stop"),
      );
      if (endsInCompletedAnswer) {
        await session.submit(
          loaded.resumePrompt ??
            "Continue from the current workspace state, verify your deliverables according to /workspace/CONTRACT.md, and complete the task.",
          { operationId: opts.resumeOperationId },
        );
        dispatchMode = "submit";
      } else {
        await session.continue({ operationId: opts.resumeOperationId });
        dispatchMode = "continue";
      }
    }

    return {
      ok: true,
      operationId: row.operation_id,
      resumeOperationId: opts.resumeOperationId,
      session: row.session_id,
      model: loaded.model,
      provider: target.providerId,
      mode: dispatchMode,
    };
  }

  /** Polls run completion inside `within(POLL_WAIT_MS)`; triggers fallback finalization if Pi settled without `afterRun`. */
  async poll<O>(operationId: string): Promise<PiRuntimeOutcome<O> | null> {
    const row = this.rowByOp(operationId);
    if (!row) return null;
    if (row.outcome) return unpackState<PiRuntimeOutcome<O>>(row.outcome);
    const activeOp = this.activeOpIdOf(row);
    return within(POLL_WAIT_MS, async (signal) => {
      const pending = await this.harness.pending({ session: row.session_id }).catch(() => null);
      if (!pending || pending.some((p) => p.operationId === activeOp)) return null;
      const result = await this.harness.sessions.get(row.session_id).wait(activeOp, signal).catch(() => null);
      if (!result) return null;
      const updated = this.rowByOp(operationId);
      if (updated?.outcome) return unpackState<PiRuntimeOutcome<O>>(updated.outcome);
      await this.finalizeRun(row, result?.status === "done" ? "done" : "unanswered", result?.reason);
      const settled = this.rowByOp(operationId);
      return settled?.outcome ? unpackState<PiRuntimeOutcome<O>>(settled.outcome) : null;
    });
  }

  private async readAllEntries(sessionId: string): Promise<EntryRecord[]> {
    const session = this.harness.sessions.get(sessionId);
    const conv = await this.harness.conversation(session.id);
    const entries: EntryRecord[] = [];
    let cursor;
    do {
      const page = await conv.entries({ order: "ascending" }, 100, cursor, BACKGROUND_CONTEXT);
      entries.push(...page.items);
      cursor = page.next;
    } while (cursor);
    return entries;
  }

  private async finalizeRun(row: RunRow, status: "done" | "unanswered", reason?: string): Promise<void> {
    const latest = this.rowByOp(row.operation_id);
    if (!latest || this.activeOpIdOf(latest) !== this.activeOpIdOf(row) || latest.status !== "running" || this.finishing.has(row.operation_id)) return;
    this.finishing.add(row.operation_id);
    try {
      const loaded = await this.ensureLoaded(latest);
      const entries = latest.session_id ? await this.readAllEntries(latest.session_id) : [];
      const promptContextId = `session:${latest.operation_id}`;
      const turnTraces = projectPiEntriesToTraceSteps(entries, {
        phase: latest.phase,
        model: latest.model,
        provider: latest.provider,
        effort: latest.effort,
        promptContextId,
        maxTurns: latest.max_turns,
        wallMs: latest.wall_ms,
      });

      const lastAssistant = [...entries].reverse().find((e) => AssistantEntry.is(e));
      const answerMsg = lastAssistant?.model?.[0] as AssistantMessage | undefined;
      const answerText = (answerMsg?.content ?? [])
        .flatMap((c) => (c.type === "text" ? [c.text] : []))
        .join("\n")
        .trim();

      const usage = await (await this.harness.pi())
        .snapshot(UsageDoc, latest.conversation_id as never, BACKGROUND_CONTEXT)
        .catch(() => null);
      const sdkSpent = Object.values(usage?.models ?? {}).reduce(
        (sum, u) => sum + Number(u.input ?? 0) + Number(u.cacheWrite ?? 0) + Number(u.output ?? 0),
        0,
      );

      // The provider may have completed before UsageDoc becomes visible to the afterRun hook.
      const billed = latest.session_id ? this.db().exec<{n:number|null}>(
        "SELECT SUM(input-cached+output) n FROM pi_request_meter WHERE operation_id=?", latest.operation_id,
      ).toArray()[0]?.n : null;
      const spent = Math.max(sdkSpent,billed ?? 0);

      const toolsSpec: TraceToolSpec[] = this.installedTools.map((t) => ({
        name: t.name,
        description: t.description.slice(0, 500),
      }));

      const promptContext = loaded
        ? buildPromptContext({
            operationId: latest.operation_id,
            phase: loaded.phase,
            label: loaded.label,
            model: loaded.model,
            effort: loaded.effort,
            systemPrompt: loaded.systemPrompt,
            openingPrompt: latest.opening_prompt ?? undefined,
            maxTurns: loaded.maxTurns,
            wallMs: loaded.wallMs,
            maxTokens: loaded.maxTokens ?? DEFAULT_REQUEST_TOKEN_LIMIT,
            strictBudget: loaded.strictBudget,
            tools: toolsSpec,
          })
        : undefined;

      const sessionTrace: PiSessionTrace = {
        operationId: latest.operation_id,
        kind: latest.kind,
        model: latest.model,
        effort: latest.effort,
        startedAt: new Date(latest.started_at).toISOString(),
        endedAt: new Date().toISOString(),
        turns: turnTraces.length,
        spent,
        capped: Boolean(latest.capped),
        ...(promptContext ? { promptContext } : {}),
        steps: turnTraces,
      };

      let finalized: { output: unknown; state: unknown; ok: boolean };
      const tokenLimitReached = latest.kind === "filing" && !!latest.capped && !latest.strict_budget
        && reason === "model_error" && !this.options.isStopped?.() && Date.now() - latest.started_at <= latest.wall_ms
        && this.db().exec("SELECT 1 FROM pi_host_state WHERE operation_id=? AND section='token-limit' AND item=?",
          latest.operation_id,this.activeOpIdOf(latest)).toArray().length === 1;
      if (loaded) {
        try {
          finalized = await loaded.finalize({
            workspace: this.workspace,
            status,
            reason,
            answerText,
            sessionTrace,
            capped: Boolean(latest.capped),
            tokenLimitReached,
            isStopped: this.options.isStopped,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({ event: "pi-finalize-error", operationId: latest.operation_id, error: message }));
          finalized = { output: null, state: { error: message }, ok: false };
        }
      } else {
        finalized = { output: null, state: null, ok: status === "done" };
      }

      const outcomeReason: PiRuntimeOutcome["reason"] = tokenLimitReached && finalized.ok ? "finished" : latest.capped
        ? "budget"
        : reason === "turn_limit"
          ? "budget"
          : reason === "aborted"
            ? "cancelled"
            : finalized.ok
              ? "finished"
              : "failed";

      const gs = this.loadGuardrailState(latest);
      const outcome: PiRuntimeOutcome = {
        output: finalized.output,
        reason: outcomeReason,
        turns: turnTraces.length,
        asked: null,
        capped: Boolean(latest.capped),
        turnTraces,
        ...(promptContext ? { promptContext } : {}),
        spent,
        state: finalized.state,
        guardrails: gs.stats,
      };

      this.db().exec(
        "UPDATE pi_runtime_runs SET status = ?, outcome = ? WHERE operation_id = ?",
        finalized.ok ? "done" : "failed",
        packState(outcome),
        latest.operation_id,
      );
      this.options.onSettled?.(latest.operation_id);
    } finally {
      this.finishing.delete(row.operation_id);
      this.hostModulesByOp.delete(row.operation_id);
    }
  }

  async recoverEnded(): Promise<Array<{ operationId: string; state: string }>> {
    this.recoveryPending = false;
    const rows = this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE status = 'running'").toArray();
    const out: Array<{ operationId: string; state: string }> = [];
    for (const row of rows) {
      const activeOp = this.activeOpIdOf(row);
      const pending = await this.harness.pending({ session: row.session_id }).catch(() => null);
      if (!pending || pending.some((p) => p.operationId === activeOp)) {
        out.push({ operationId: row.operation_id, state: "running" });
        continue;
      }
      const res = await within(POLL_WAIT_MS, (sig) => this.harness.sessions.get(row.session_id).wait(activeOp, sig)).catch(() => null);
      if (!res) {
        out.push({ operationId: row.operation_id, state: "running" });
        continue;
      }
      await this.finalizeRun(row, res?.status === "done" ? "done" : "unanswered", res?.reason);
      out.push({ operationId: row.operation_id, state: "recovered" });
    }
    return out;
  }

  async abortActive(): Promise<void> {
    const rows = this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE status = 'running'").toArray();
    await Promise.allSettled(
      rows.map(async (row) => {
        if (row.session_id) {
          await this.harness.sessions.get(row.session_id).abort(this.activeOpIdOf(row)).catch(() => undefined);
        }
        this.db().exec("UPDATE pi_runtime_runs SET status = 'cancelled' WHERE operation_id = ?", row.operation_id);
      }),
    );
  }

  private noticeIdle() {
    if (this.recoveryPending || !this.options.scheduleRecovery) return;
    const active = this.db().exec<{ n: number }>("SELECT COUNT(*) n FROM pi_runtime_runs WHERE status = 'running'").toArray()[0]?.n ?? 0;
    if (!active) return;
    this.recoveryPending = true;
    void this.options.scheduleRecovery().catch(() => {
      this.recoveryPending = false;
    });
  }

  private enqueueTrace(turn: TurnTrace) {
    this.db().exec("INSERT INTO pi_trace_queue (turn) VALUES (?)", JSON.stringify(turn));
    if (this.traceFlushPending || !this.options.scheduleTraceFlush) return;
    this.traceFlushPending = true;
    void this.options.scheduleTraceFlush().catch(() => {
      this.traceFlushPending = false;
    });
  }

  flushTraces() {
    this.traceFlushPending = false;
    const rows = this.db().exec<{ seq: number; turn: string }>("SELECT seq, turn FROM pi_trace_queue ORDER BY seq LIMIT 200").toArray();
    for (const row of rows) emitTurnSpans(currentPiTracer(), JSON.parse(row.turn) as TurnTrace);
    if (rows.length) {
      this.db().exec("DELETE FROM pi_trace_queue WHERE seq <= ?", rows.at(-1)!.seq);
      if (rows.length === 200 && this.options.scheduleTraceFlush) {
        const more = this.db().exec<{ n: number }>("SELECT COUNT(*) n FROM pi_trace_queue").toArray()[0]?.n ?? 0;
        if (more > 0) {
          this.traceFlushPending = true;
          void this.options.scheduleTraceFlush().catch(() => {
            this.traceFlushPending = false;
          });
        }
      }
    }
  }

  sessionsReport() {
    if (!this.hasTable("pi_runtime_runs")) return [];
    return this.db()
      .exec<RunRow>("SELECT * FROM pi_runtime_runs ORDER BY started_at")
      .toArray()
      .map((row) => {
        const parsed = row.outcome ? unpackState<PiRuntimeOutcome>(row.outcome) : null;
        return {
          operationId: row.operation_id,
          kind: row.kind,
          turns: parsed?.turns ?? 0,
          spent: parsed?.spent ?? 0,
          active: row.status === "running",
          capped: Boolean(row.capped),
          lastRound: false,
          trail: [] as Array<{ turn: number; observation?: string; thought?: string }>,
        };
      });
  }

  async usageReport() {
    if (!this.hasTable("pi_runtime_runs")) {
      return { source: "pi.usage", includesCompaction: true, status: "available", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }, sessions: [] };
    }
    const rows = this.db().exec<RunRow>("SELECT * FROM pi_runtime_runs ORDER BY started_at").toArray();
    const sessions = await Promise.all(
      rows.map(async (row) => {
        try {
          const conv = await this.harness.conversation(row.session_id);
          const usage = await (await this.harness.pi()).snapshot(UsageDoc, conv.id, BACKGROUND_CONTEXT);
          return { operationId: row.operation_id, session: row.session_id, status: "available" as const, usage: usage ?? { models: {}, tools: {} } };
        } catch {
          return { operationId: row.operation_id, session: row.session_id, status: "unavailable" as const, usage: null };
        }
      }),
    );
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
    for (const s of sessions) {
      for (const u of Object.values(s.usage?.models ?? {})) {
        for (const k of Object.keys(tokens) as Array<keyof typeof tokens>) {
          tokens[k] += typeof u[k] === "number" ? u[k] : 0;
        }
      }
    }
    const requests = this.db().exec("SELECT id,operation_id,attempt,at,reserved,input,cached,output,reason FROM pi_request_meter ORDER BY id").toArray();
    return { requests, source: "pi.usage", includesCompaction: true, status: sessions.some((s) => !s.usage) ? "partial" : "available", tokens, sessions };
  }

  /** Synchronous SQL-only ended-session export for admin & checkpoint inspection; never opens PiHarness. */
  readEndedSession(operationId: string): EndedPiSession | null {
    if (!this.hasTable("pi_runtime_runs")) return null;
    const row = this.agent.sql
      .exec<RunRow>("SELECT * FROM pi_runtime_runs WHERE operation_id = ? AND status != 'running'", operationId)
      .toArray()[0];
    if (!row) return null;
    const parsed = row.outcome ? unpackState<PiRuntimeOutcome>(row.outcome) : null;
    return {
      operationId: row.operation_id,
      kind: row.kind,
      spec: row.spec ? JSON.parse(row.spec) : null,
      state: parsed?.state ?? null,
      active: false,
      startedAt: row.started_at,
      turns: parsed?.turns ?? 0,
      spent: parsed?.spent ?? 0,
      capped: Boolean(row.capped),
      finished: row.status === "done",
      startupPending: false,
    };
  }

  readTraceReport() {
    if (!this.hasTable("pi_runtime_runs")) return { sessions: [] };
    return {
      sessions: this.agent.sql
        .exec<RunRow>("SELECT * FROM pi_runtime_runs ORDER BY started_at")
        .toArray()
        .map((row) => {
          const parsed = row.outcome ? unpackState<PiRuntimeOutcome>(row.outcome) : null;
          return {
            operationId: row.operation_id,
            kind: row.kind,
            startedAt: row.started_at,
            turns: parsed?.turns ?? 0,
            spent: parsed?.spent ?? 0,
            active: row.status === "running",
            capped: Boolean(row.capped),
            promptContext: parsed?.promptContext ?? null,
            turnTraces: parsed?.turnTraces ?? [],
            trail: [] as Array<{ turn: number; observation?: string; thought?: string }>,
          };
        }),
    };
  }

  private hasTable(name: string): boolean {
    return (
      this.agent.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name)
        .toArray().length > 0
    );
  }
}
