import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  createRegistry,
  GenerationTask,
  Harness,
  hook,
  ToolTask,
  type EntryRecord,
  type HookApi,
  type ToolExecutionResult,
  type ToolHookCall,
} from "@earendil-works/pi-durable";
import { Agent } from "agents";
import { PiHarness } from "agents/harness/pi";
import { mountWorkspaceFiles, resetWorkspacePaths } from "../../ai/computer/fs-helpers.ts";
import { WORKSPACE_IN, WORKSPACE_OUT, type WorkspaceWebState } from "../../ai/computer/contract.ts";
import {
  computeWorkspaceOutDigest,
  DEFAULT_GUARDRAIL_CONFIG,
  evaluateAfterTool,
  evaluateBeforeTool,
  evaluateTurnProgress,
  parseGuardrailState,
  recordModelRequest,
} from "../../ai/pi/guardrails.ts";
import { installPiModels, PI_PROVIDER, piModelIds, piModels, piThinkingLevel } from "../../ai/pi/model.ts";
import { finishReadingRequest, nextReading, restoreReading, type ReadingPass } from "../../ai/pi/reading.ts";
import {
  initializeRequestMeter,
  installProviderRequestGate,
  readMeterStatus,
  researchBudgetNotice,
  reserveRequest,
} from "../../ai/pi/request-budget.ts";
import { within } from "../../ai/pi/within.ts";
import { listStoredProviders, resolveModelTarget } from "../../ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../ai/runs/usage.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { flushOutbox } from "../../pipeline/outbox.ts";
import type {
  ResearchPlan,
  ResearchRunLaunchSpec,
  ResearchRunStatus,
  ResearchSkillConfig,
  ResearchSourceRead,
} from "./contract.ts";
import { generateInitialPlan, validatePlanPatch } from "./planner.ts";
import { SYSTEM_PROMPT_MD } from "./prompts-source.ts";
import { getResearchSkill } from "./skills/registry.ts";
import { publishMarkdownReport } from "./store/publications.ts";
import { appendResearchStep, syncResearchRunProjection } from "./store/runs.ts";
import { getResearchSkillVersion } from "./store/skills.ts";
import { buildResearchHostModules, emptyWorkspaceWebState, writeWorkspaceFile, type PreparedSkillContext } from "./tools/host.ts";
import { createResearchPiTools, createResearchWorkspace, type ResearchHostModules } from "./tools/index.ts";

type StateRow = {
  k: number;
  run_id: string;
  spec_json: string;
  skill_json: string;
  status: ResearchRunStatus;
  plan_json: string | null;
  plan_revision: number;
  followup_round: number;
  progress_summary: string | null;
  sources_json: string;
  web_state_json: string;
  reading_json: string | null;
  guardrail_json: string | null;
  data_as_of: string;
  session_id: string | null;
  conversation_id: string | null;
  operation_id: string | null;
  model_calls: number;
  tokens_used: number;
  searches_used: number;
  execution_started_at: number | null;
  stopped: number;
  updated_at: number;
};

const POLL_WAIT_MS = 20_000;
const REPORT_PATH = `${WORKSPACE_OUT}/report.md`;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/**
 * Unified Deep Research Durable Object (`ResearchAgent`).
 * - Single engine for all Skills (`business`, `earnings`, future skills).
 * - Explicit lifecycle: `planning → (awaiting_plan_approval) → running → writing → completed|failed|cancelled`.
 * - Wall-clock budget starts ONLY when execution enters `running` (never during plan approval wait).
 * - D1 `research_runs` / `research_steps` mirror execution state for lightweight Admin polling.
 */
export class ResearchAgent extends Agent<Env> {
  readonly registry = createRegistry();
  readonly harness: PiHarness;
  readonly workspace: ReturnType<typeof createResearchWorkspace>;

  private piRegistry: ReturnType<typeof piModels> | null = null;
  private tablesReady = false;
  private finishing = false;
  private lastModelError: string | null = null;
  private cachedPrepared: PreparedSkillContext | null = null;
  private cachedHostModules: ResearchHostModules | null = null;
  private cachedReading: ReadingPass | undefined;

  private get analysisEnv(): AnalysisEnv {
    return this.env as unknown as AnalysisEnv;
  }

  constructor(...args: ConstructorParameters<typeof Agent<Env>>) {
    super(...args);

    this.workspace = createResearchWorkspace({
      storage: this.ctx.storage as unknown as Parameters<typeof createResearchWorkspace>[0]["storage"],
      loader: this.analysisEnv.LOADER,
      sessionId: this.safeName(),
      dispatch: async () => {
        if (this.cachedHostModules) return this.cachedHostModules;
        await this.rehydrateExecution();
        return this.cachedHostModules ?? {};
      },
    });

    this.installExtensions();

    this.harness = new PiHarness({
      harness: async ({ storage, context, instrument }) => {
        await this.mountModels();
        const opts = instrument({
          models: this.piRegistry!,
          registry: this.registry,
          settings: { toolExecution: "parallel", afterFailedRun: "withdraw" },
        });
        const wiredWake = opts.onWake;
        return Harness.open(
          storage,
          {
            ...opts,
            onWake: (wake) => {
              wiredWake?.(wake);
              if (!wake.active) {
                void this.schedule(1, "recoverSession").catch(() => undefined);
              }
            },
          },
          context,
        );
      },
      defaults: {
        model: { provider: PI_PROVIDER, id: piModelIds(this.analysisEnv)[0] ?? "deepseek-flash" },
        maxTurns: 80,
      },
    });

    const row = this.peekState();
    if (!row || row.stopped !== 1) {
      this.lifecycle.use(this.harness);
    }
  }

  private safeName(): string {
    try { return this.name; } catch { return this.ctx.id.toString(); }
  }

  private peekState(): StateRow | undefined {
    const sql = this.ctx.storage.sql;
    if (!sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_state'").toArray().length) {
      return undefined;
    }
    return sql.exec<StateRow>("SELECT * FROM research_state WHERE k = 1").toArray()[0];
  }

  private db(): SqlStorage {
    const sql = this.ctx.storage.sql;
    if (!this.tablesReady) {
      sql.exec(`CREATE TABLE IF NOT EXISTS research_state (
        k INTEGER PRIMARY KEY CHECK (k = 1),
        run_id TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        skill_json TEXT NOT NULL,
        status TEXT NOT NULL,
        plan_json TEXT,
        plan_revision INTEGER NOT NULL DEFAULT 0,
        followup_round INTEGER NOT NULL DEFAULT 0,
        progress_summary TEXT,
        sources_json TEXT NOT NULL DEFAULT '[]',
        web_state_json TEXT NOT NULL,
        reading_json TEXT,
        guardrail_json TEXT,
        data_as_of TEXT NOT NULL,
        session_id TEXT,
        conversation_id TEXT,
        operation_id TEXT,
        model_calls INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        searches_used INTEGER NOT NULL DEFAULT 0,
        execution_started_at INTEGER,
        stopped INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`);
      initializeRequestMeter(sql);
      this.tablesReady = true;
    }
    return sql;
  }

  private readState(): StateRow | undefined {
    return this.db().exec<StateRow>("SELECT * FROM research_state WHERE k = 1").toArray()[0];
  }

  private async mountModels(): Promise<void> {
    const env = this.analysisEnv;
    const providers = env.DB ? await listStoredProviders(env.DB) : [];
    env.AI_PROVIDERS = JSON.stringify(providers);
    const ids = [...piModelIds(env)];
    const row = this.readState();
    if (row) {
      const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
      if (skill.modelId && !ids.includes(skill.modelId)) ids.push(skill.modelId);
    }
    if (this.piRegistry) {
      installPiModels(this.piRegistry, env, ids, providers);
      return;
    }
    this.piRegistry = piModels(env, ids, providers);
    installProviderRequestGate(this.piRegistry, async () => {
      const current = this.readState();
      if (!current || current.stopped === 1 || current.status !== "running") {
        throw new Error("研究任务已停止或未处于执行状态");
      }
      const skill = parseJson<ResearchSkillConfig>(current.skill_json, {} as ResearchSkillConfig);
      const limit = skill.maxTokens;
      const attempt = current.operation_id || current.run_id;
      return async (estimate) => {
        const latest = this.readState();
        if (!latest || latest.stopped === 1) throw new Error("研究任务已取消");
        if (latest.execution_started_at && Date.now() - latest.execution_started_at > skill.maxWallMs) {
          throw new Error("已超过最大研究时间预算");
        }
        const settle = reserveRequest(this.db(), latest.run_id, attempt, estimate, limit);
        if (!settle) throw new Error("已达到最大 Token 预算");
        return settle;
      };
    });
  }

  private installExtensions(): void {
    const tools = createResearchPiTools(this.workspace);
    this.registry.install({ name: "spontra.research.workspace", tools });

    this.registry.install({
      name: "spontra.research.runtime",
      hooks: [
        hook(ToolTask, {
          beforeTool: async (call: ToolHookCall) => {
            if (call.parent) return undefined;
            const row = this.readState();
            if (!row || row.stopped === 1) return { block: "任务已取消，停止工具调用。" };
            const gs = parseGuardrailState(row.guardrail_json);
            const verdict = evaluateBeforeTool(gs, call);
            this.db().exec("UPDATE research_state SET guardrail_json = ? WHERE k = 1", JSON.stringify(gs));
            return verdict.block ? { block: verdict.block } : undefined;
          },
          afterTool: async (call: ToolHookCall, result: ToolExecutionResult) => {
            if (call.parent) return undefined;
            const row = this.readState();
            if (!row) return undefined;
            const gs = parseGuardrailState(row.guardrail_json);
            const verdict = evaluateAfterTool(gs, call, result, DEFAULT_GUARDRAIL_CONFIG);
            this.db().exec("UPDATE research_state SET guardrail_json = ?, updated_at = ? WHERE k = 1", JSON.stringify(gs), Date.now());
            if (verdict.tripCircuit && row.session_id && row.operation_id) {
              await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
            }
            if (!verdict.appendWarning) return undefined;
            return { ...result, output: [...(result.output ?? []), { type: "text", text: verdict.appendWarning }] };
          },
        }),
        hook(GenerationTask, {
          beforeRequest: async (req, _api: HookApi, _context: Context) => {
            const row = this.readState();
            if (!row) return undefined;
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            const elapsed = row.execution_started_at ? Date.now() - row.execution_started_at : 0;
            if (row.stopped === 1 || elapsed > skill.maxWallMs) {
              if (row.session_id && row.operation_id) {
                await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
              }
              return undefined;
            }

            await this.rehydrateExecution();
            const outDigest = await computeWorkspaceOutDigest(this.workspace.fs);
            const gs = parseGuardrailState(row.guardrail_json);
            const turn = recordModelRequest(gs);
            if (this.cachedReading && this.cachedReading.completed < this.cachedReading.pages.length) {
              gs.newInfoSinceCheck = true;
            }
            const progress = evaluateTurnProgress(gs, outDigest, turn, DEFAULT_GUARDRAIL_CONFIG);
            this.db().exec("UPDATE research_state SET guardrail_json = ?, model_calls = model_calls + 1, updated_at = ? WHERE k = 1", JSON.stringify(gs), Date.now());

            if (progress.earlyExit && row.session_id && row.operation_id) {
              await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
              return undefined;
            }

            let steer = progress.steerMessage;
            const remainingTimeMs = Math.max(0, skill.maxWallMs - elapsed);
            if (!steer) {
              steer = researchBudgetNotice(this.db(), row.run_id, skill.maxTokens);
            }
            if (!steer && remainingTimeMs < 120_000) {
              steer = "【强制收束】剩余研究时间不足 2 分钟，请立即停止检索并基于现有证据将完整中文 Markdown 报告写入 /workspace/out/report.md。";
            }
            if (!steer && turn >= 26) {
              const hasReport = await this.workspace.fs.readFile(REPORT_PATH, "utf8").then((t: string) => t.trim().length > 0).catch(() => false);
              if (!hasReport) {
                steer = "已完成较多研究轮次，尚未检测到 /workspace/out/report.md。请在接下来 3–5 轮内更新研究计划状态、汇总已有证据并立即写入完整中文 Markdown 报告。";
              }
            }

            if (this.cachedReading && this.cachedReading.completed < this.cachedReading.pages.length) {
              const readingPrompt = nextReading(this.cachedReading);
              this.persistReading();
              if (readingPrompt) steer = readingPrompt;
            }

            if (steer) {
              return {
                messages: [
                  ...req.messages,
                  { role: "user", content: [{ type: "text", text: steer }], timestamp: Date.now() },
                ] as Message[],
              };
            }
            return undefined;
          },
          afterResponse: async (message: AssistantMessage) => {
            const row = this.readState();
            if (!row) return;
            if (this.cachedReading?.pending !== undefined) {
              finishReadingRequest(this.cachedReading, message.stopReason);
              this.persistReading();
            }
            const u = message.usage;
            const inputTokens = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
            const outputTokens = u?.output ?? 0;
            const addedTokens = (u?.input ?? 0) + (u?.cacheWrite ?? 0) + outputTokens;
            const totalTokens = row.tokens_used + addedTokens;
            const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            const execMs = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;

            this.db().exec("UPDATE research_state SET tokens_used = ?, updated_at = ? WHERE k = 1", totalTokens, Date.now());
            if (this.analysisEnv.DB) {
              await syncResearchRunProjection(this.analysisEnv.DB, row.run_id, {
                modelCalls: row.model_calls,
                tokensUsed: totalTokens,
                searchesUsed: row.searches_used,
                executionMs: execMs,
              }).catch(() => undefined);
            }
            if (message.stopReason === "error" || message.stopReason === "aborted") {
              this.lastModelError = (message as { errorMessage?: string }).errorMessage || message.stopReason;
            } else {
              this.lastModelError = null;
            }
            await recordAiUsage(
              this.analysisEnv,
              aiUsageFromMetrics(
                {
                  stage: `research-${spec.skillId}-t${row.model_calls}`,
                  model: skill.modelId,
                  mode: "pi-turn",
                  finishReason: message.stopReason,
                  ...(this.lastModelError ? { error: this.lastModelError } : {}),
                  usage: {
                    prompt_tokens: inputTokens,
                    completion_tokens: outputTokens,
                    prompt_tokens_details: { cached_tokens: u?.cacheRead ?? 0 },
                  },
                },
                {
                  at: new Date().toISOString(),
                  durationMs: typeof message.durationMs === "number" ? Math.round(message.durationMs) : 0,
                  provider: skill.providerId ?? "deepseek",
                  ticker: spec.ticker,
                  kind: `research-${spec.skillId}`,
                  runId: row.run_id,
                },
              ),
            ).catch(() => undefined);
          },
          onYield: async () => {
            const row = this.readState();
            if (!row || row.stopped === 1) return undefined;
            if (this.lastModelError) return undefined;
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            const meter = readMeterStatus(this.db(), row.run_id, skill.maxTokens);
            if (meter.remainingCalls !== null && meter.remainingCalls <= 1) return undefined;
            if (this.cachedReading && this.cachedReading.completed < this.cachedReading.pages.length) {
              return { kind: "continue" as const, continue: "请继续阅读下一部分必读原文并记录简洁中文笔记。" };
            }
            const hasReport = await this.workspace.fs.readFile(REPORT_PATH, "utf8").then((t: string) => t.trim().length > 0).catch(() => false);
            if (!hasReport) {
              const gs = parseGuardrailState(row.guardrail_json);
              if ((gs.totalRequests ?? 0) < 60) {
                return { kind: "continue" as const, continue: "尚未检测到 /workspace/out/report.md，请立即将完整中文 Markdown 报告写入 /workspace/out/report.md。" };
              }
            }
            return undefined;
          },
          afterRun: async (summary) => {
            await this.finalizeExecution(summary.reason);
            return undefined;
          },
        }),
      ],
    });
  }

  private persistReading(): void {
    if (!this.cachedReading) return;
    const { digest, completed, pending } = this.cachedReading;
    this.db().exec("UPDATE research_state SET reading_json = ? WHERE k = 1", JSON.stringify({ digest, completed, pending }));
  }

  private async rehydrateExecution(): Promise<void> {
    const row = this.readState();
    if (!row) return;
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
    if (!this.cachedPrepared) {
      const env = this.analysisEnv;
      const skillDef = getResearchSkill(spec.skillId);
      this.cachedPrepared = await skillDef.prepareWorkspace(env, {
        ticker: spec.ticker,
        accessionNumber: spec.accessionNumber,
        objective: spec.objective,
        referenceInputs: spec.referenceInputs,
        runId: spec.runId,
      });
      this.cachedReading = this.cachedPrepared.readingPass;
      if (this.cachedReading && row.reading_json) {
        restoreReading(this.cachedReading, parseJson(row.reading_json, { digest: "", completed: 0 }));
      }
    }
    const webState = parseJson<WorkspaceWebState>(row.web_state_json, emptyWorkspaceWebState());
    this.cachedHostModules = buildResearchHostModules({
      env: this.analysisEnv,
      skill,
      ticker: spec.ticker,
      runId: spec.runId,
      webState,
      secModule: this.cachedPrepared.secHostModule,
      getPlan: () => parseJson<ResearchPlan>(this.readState()?.plan_json, { summary: "", items: [] }),
      getFollowupRound: () => this.readState()?.followup_round ?? 0,
      workspaceWrite: (path, content) => writeWorkspaceFile(this.workspace.fs, path, content),
      onUpdatePlan: async (plan, summary) => {
        const cur = this.readState();
        const rev = (cur?.plan_revision ?? 0) + 1;
        this.db().exec(
          "UPDATE research_state SET plan_json = ?, plan_revision = ?, progress_summary = ?, updated_at = ? WHERE k = 1",
          JSON.stringify(plan), rev, summary, Date.now(),
        );
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { plan, planRevision: rev, progressSummary: summary });
          await appendResearchStep(this.analysisEnv.DB, { runId: spec.runId, phase: "research", stepType: "plan_updated", summary, detail: { count: plan.items.length } });
        }
      },
      onStartFollowup: async (round, reason, newQuestions) => {
        const cur = this.readState();
        const plan = parseJson<ResearchPlan>(cur?.plan_json, { summary: "", items: [] });
        const appended = newQuestions.map((goal, idx) => ({
          id: `f${round}_${idx + 1}`,
          goal,
          status: "pending" as const,
          findings: [],
          openQuestions: [],
          sources: [],
          addedInRound: round,
        }));
        const nextPlan: ResearchPlan = { ...plan, items: [...plan.items, ...appended] };
        const rev = (cur?.plan_revision ?? 0) + 1;
        const summary = `启动第 ${round} 轮补充研究：${reason}`;
        this.db().exec(
          "UPDATE research_state SET followup_round = ?, plan_json = ?, plan_revision = ?, progress_summary = ?, updated_at = ? WHERE k = 1",
          round, JSON.stringify(nextPlan), rev, summary, Date.now(),
        );
        await writeWorkspaceFile(this.workspace.fs, "/workspace/plan.json", JSON.stringify(nextPlan, null, 2));
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { followupRound: round, plan: nextPlan, planRevision: rev, progressSummary: summary });
          await appendResearchStep(this.analysisEnv.DB, { runId: spec.runId, phase: "followup", stepType: "followup_started", summary, detail: { round, reason, newQuestions } });
        }
      },
      onRecordSource: async (source: ResearchSourceRead) => {
        const cur = this.readState();
        const existing = parseJson<ResearchSourceRead[]>(cur?.sources_json, []);
        const key = source.url || source.title;
        if (existing.some((s) => (s.url || s.title) === key)) return;
        const next = [...existing, source].slice(-100);
        this.db().exec(
          "UPDATE research_state SET sources_json = ?, web_state_json = ?, updated_at = ? WHERE k = 1",
          JSON.stringify(next),
          JSON.stringify(webState),
          Date.now(),
        );
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { sourcesRead: next });
          await appendResearchStep(this.analysisEnv.DB, { runId: spec.runId, phase: "research", stepType: "source_read", summary: `已读取资料：${source.title}`, detail: source });
        }
      },
      onReportProgress: async (summary) => {
        this.db().exec("UPDATE research_state SET progress_summary = ?, updated_at = ? WHERE k = 1", summary, Date.now());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { progressSummary: summary });
          await appendResearchStep(this.analysisEnv.DB, { runId: spec.runId, phase: "research", stepType: "tool_activity", summary });
        }
      },
      onWebSearchUsed: async (used) => {
        this.db().exec("UPDATE research_state SET web_state_json = ?, searches_used = ?, updated_at = ? WHERE k = 1", JSON.stringify(webState), used, Date.now());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { searchesUsed: used });
        }
      },
    });
  }

  /** Step 1: Load skill config & base materials, generate initial research plan, and either pause for approval or start immediately. */
  async startRun(spec: ResearchRunLaunchSpec): Promise<{ ok: boolean; status: string }> {
    const existing = this.readState();
    if (existing) return { ok: true, status: existing.status };

    const env = this.analysisEnv;
    const skillConfig = await getResearchSkillVersion(env.DB, env, spec.skillId, spec.skillVersion);
    const skillDef = getResearchSkill(spec.skillId);

    const prepared = await skillDef.prepareWorkspace(env, {
      ticker: spec.ticker,
      accessionNumber: spec.accessionNumber,
      objective: spec.objective,
      referenceInputs: spec.referenceInputs,
      runId: spec.runId,
    });
    this.cachedPrepared = prepared;
    this.cachedReading = prepared.readingPass;

    const plan = await generateInitialPlan(env, skillConfig, {
      ticker: spec.ticker,
      accessionNumber: spec.accessionNumber,
      objective: spec.objective,
      contextSummary: prepared.contextSummary,
      referenceInputs: spec.referenceInputs,
      runId: spec.runId,
    });

    const now = Date.now();
    const initialStatus: ResearchRunStatus = spec.pauseForPlanApproval ? "awaiting_plan_approval" : "planning";
    const summary = spec.pauseForPlanApproval
      ? "研究计划已生成，等待管理员确认后开始执行（等待期间不计入研究预算）。"
      : "研究计划已生成，即将开始自主研究。";

    this.db().exec(
      `INSERT INTO research_state (
        k, run_id, spec_json, skill_json, status, plan_json, plan_revision, followup_round,
        progress_summary, sources_json, web_state_json, reading_json, guardrail_json,
        data_as_of, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, NULL, ?, ?)`,
      spec.runId,
      JSON.stringify(spec),
      JSON.stringify(skillConfig),
      initialStatus,
      JSON.stringify(plan),
      summary,
      JSON.stringify(prepared.initialSources),
      JSON.stringify(emptyWorkspaceWebState()),
      prepared.readingPass ? JSON.stringify({ digest: prepared.readingPass.digest, completed: 0 }) : null,
      prepared.dataAsOf,
      now,
    );

    if (env.DB) {
      await syncResearchRunProjection(env.DB, spec.runId, {
        status: initialStatus,
        plan,
        planRevision: 1,
        progressSummary: summary,
        sourcesRead: prepared.initialSources,
      });
      await appendResearchStep(env.DB, {
        runId: spec.runId,
        phase: "plan",
        stepType: "plan_updated",
        summary,
        detail: { items: plan.items.length },
      });
    }

    if (!spec.pauseForPlanApproval) {
      await this.schedule(new Date(Date.now() + 200), "beginExecution");
    }
    return { ok: true, status: initialStatus };
  }

  async updatePlan(rawPatch: unknown): Promise<{ ok: boolean; plan?: ResearchPlan; error?: string }> {
    const row = this.readState();
    if (!row) return { ok: false, error: "任务不存在。" };
    if (row.status !== "awaiting_plan_approval") {
      return { ok: false, error: "仅在「等待确认计划」阶段可以修改研究计划。" };
    }
    const existing = parseJson<ResearchPlan>(row.plan_json, { summary: "", items: [] });
    const checked = validatePlanPatch(existing, rawPatch);
    if (!checked.ok) return checked;
    const rev = row.plan_revision + 1;
    this.db().exec("UPDATE research_state SET plan_json = ?, plan_revision = ?, updated_at = ? WHERE k = 1", JSON.stringify(checked.plan), rev, Date.now());
    if (this.analysisEnv.DB) {
      await syncResearchRunProjection(this.analysisEnv.DB, row.run_id, { plan: checked.plan, planRevision: rev });
      await appendResearchStep(this.analysisEnv.DB, {
        runId: row.run_id,
        phase: "plan",
        stepType: "plan_updated",
        summary: `管理员已更新研究计划（共 ${checked.plan.items.length} 项）`,
      });
    }
    return { ok: true, plan: checked.plan };
  }

  async confirmAndStart(): Promise<{ ok: boolean; status?: string; error?: string }> {
    const row = this.readState();
    if (!row) return { ok: false, error: "任务不存在。" };
    if (row.status !== "awaiting_plan_approval") {
      return { ok: false, error: `当前状态为 ${row.status}，无法重复启动。` };
    }
    await this.schedule(new Date(Date.now() + 200), "beginExecution");
    return { ok: true, status: "running" };
  }

  async beginExecution(): Promise<void> {
    const row = this.readState();
    if (!row || row.stopped === 1 || row.status === "running" || row.status === "completed" || row.status === "cancelled") {
      return;
    }
    const env = this.analysisEnv;
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
    const plan = parseJson<ResearchPlan>(row.plan_json, { summary: "", items: [] });

    await this.rehydrateExecution();
    await this.mountModels();
    await resetWorkspacePaths(this.workspace.fs, [WORKSPACE_IN, WORKSPACE_OUT]);
    const files = [
      ...(this.cachedPrepared?.workspaceFiles ?? []),
      { path: "/workspace/plan.json", content: JSON.stringify(plan, null, 2) },
    ];
    await mountWorkspaceFiles(this.workspace.fs, files);

    const target = resolveModelTarget(env, skill.modelId, { providerId: skill.providerId ?? undefined });
    const effort = target.supportedEfforts.length
      ? (target.supportedEfforts.includes(skill.reasoningEffort as never) ? skill.reasoningEffort : target.defaultEffort ?? target.supportedEfforts[0]!)
      : "off";

    const instructions = `${SYSTEM_PROMPT_MD}\n\n---\n\n${skill.instructionsMd}`;
    const session = await this.harness.sessions.create({
      agent: {
        model: { provider: target.piProviderId, modelId: skill.modelId },
        thinkingLevel: piThinkingLevel(skill.modelId, effort),
        maxTurns: 80,
        instructions,
      },
    });
    const conv = await this.harness.conversation(session.id);
    const operationId = `${spec.runId}:exec`;
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();

    this.db().exec(
      `UPDATE research_state
       SET status = 'running', session_id = ?, conversation_id = ?, operation_id = ?,
           execution_started_at = ?, progress_summary = '正在开展第一轮深度研究…', updated_at = ?
       WHERE k = 1`,
      session.id, String(conv.id), operationId, startedMs, startedMs,
    );

    if (env.DB) {
      await syncResearchRunProjection(env.DB, spec.runId, {
        status: "running",
        executionStartedAt: startedIso,
        progressSummary: "正在开展第一轮深度研究…",
      });
      await appendResearchStep(env.DB, {
        runId: spec.runId,
        phase: "research",
        stepType: "status_changed",
        summary: "研究开始执行（已启动执行计时）",
      });
    }

    const opening = [
      `# 研究任务：${skill.displayName}（${spec.ticker}${spec.accessionNumber ? ` · ${spec.accessionNumber}` : ""}）`,
      "",
      `## 研究目标\n${spec.objective}`,
      "",
      `## 初始研究计划（可在执行中动态补充，最多支持 ${skill.maxFollowupRounds} 轮补查）`,
      ...plan.items.map((item, i) => `${i + 1}. [${item.id}] ${item.goal}`),
      "",
      `## 已挂载工作区文件`,
      ...files.map((f) => `- \`${f.path}\``),
      "",
      "请先检查 `/workspace/in/` 中的基础资料（如有必读分页原文请先逐页做简短笔记），使用 `exec` 调用 `codemode:utils` 做精确计算，通过 `codemode:web` 补充外部权威信息，并实时通过 `codemode:research` 更新研究计划进度与已读资料。最终将完整中文 Markdown 报告写入 `/workspace/out/report.md`。",
    ].join("\n");

    await session.submit(opening, { operationId });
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

  private async finalizeExecution(reason?: string): Promise<void> {
    if (this.finishing) return;
    const row = this.readState();
    if (!row || row.status === "completed" || row.status === "cancelled" || row.status === "failed") return;
    this.finishing = true;
    try {
      const env = this.analysisEnv;
      const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
      const execMs = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;

      if (row.stopped === 1) {
        this.db().exec("UPDATE research_state SET status = 'cancelled', updated_at = ? WHERE k = 1", Date.now());
        if (env.DB) {
          await syncResearchRunProjection(env.DB, row.run_id, {
            status: "cancelled", executionMs: execMs, completedAt: new Date().toISOString(), progressSummary: "任务已取消",
          });
        }
        return;
      }

      this.db().exec("UPDATE research_state SET status = 'writing', progress_summary = '正在校验并发布中文 Markdown 报告…', updated_at = ? WHERE k = 1", Date.now());
      if (env.DB) {
        await syncResearchRunProjection(env.DB, row.run_id, {
          status: "writing", progressSummary: "正在校验并发布中文 Markdown 报告…", executionMs: execMs,
        });
      }

      let rawMarkdown = await this.workspace.fs.readFile(REPORT_PATH, "utf8").catch(() => "");
      if (!rawMarkdown.trim() && row.session_id) {
        const entries = await this.readAllEntries(row.session_id).catch(() => [] as EntryRecord[]);
        const lastAssistant = [...entries].reverse().find((e) => AssistantEntry.is(e));
        const msg = lastAssistant?.model?.[0] as AssistantMessage | undefined;
        rawMarkdown = (msg?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n").trim();
      }

      const published = await publishMarkdownReport(env, {
        subjectKey: spec.subjectKey,
        skillId: spec.skillId,
        ticker: spec.ticker,
        accessionNumber: spec.accessionNumber,
        runId: spec.runId,
        rawMarkdown,
        dataAsOf: row.data_as_of,
      });

      const finishedAt = new Date().toISOString();
      if (!published.ok) {
        const baseMsg = published.reason || (reason ? `执行结束（${reason}），但未产出有效报告。` : "未产出有效报告。");
        const errorMsg = this.lastModelError ? `${baseMsg}（模型终止原因：${this.lastModelError}）` : baseMsg;
        this.db().exec("UPDATE research_state SET status = 'failed', progress_summary = ?, updated_at = ? WHERE k = 1", errorMsg, Date.now());
        if (env.DB) {
          await syncResearchRunProjection(env.DB, row.run_id, {
            status: "failed", errorMessage: errorMsg, progressSummary: errorMsg, executionMs: execMs, completedAt: finishedAt,
          });
          await appendResearchStep(env.DB, { runId: row.run_id, phase: "publish", stepType: "status_changed", summary: `发布失败：${errorMsg}` });
        }
        return;
      }

      const okSummary = `研究完成并已发布：《${published.publication.title}》（v${published.publication.versionNumber}）`;
      this.db().exec("UPDATE research_state SET status = 'completed', progress_summary = ?, updated_at = ? WHERE k = 1", okSummary, Date.now());
      if (env.DB) {
        await syncResearchRunProjection(env.DB, row.run_id, {
          status: "completed",
          publicationId: published.publication.publicationId,
          progressSummary: okSummary,
          executionMs: execMs,
          completedAt: finishedAt,
        });
        await appendResearchStep(env.DB, {
          runId: row.run_id,
          phase: "publish",
          stepType: "status_changed",
          summary: okSummary,
          detail: { publicationId: published.publication.publicationId, versionNumber: published.publication.versionNumber },
        });
      }
      await flushOutbox(env).catch(() => undefined);
    } finally {
      this.finishing = false;
    }
  }

  async recoverSession(): Promise<void> {
    const row = this.readState();
    if (!row || row.stopped === 1 || row.status !== "running" || !row.session_id || !row.operation_id) return;
    const pending = await this.harness.pending({ session: row.session_id }).catch(() => null);
    if (!pending || pending.some((p) => p.operationId === row.operation_id)) return;
    const res = await within(POLL_WAIT_MS, (sig) => this.harness.sessions.get(row.session_id!).wait(row.operation_id!, sig)).catch(() => null);
    if (!res) return;
    await this.finalizeExecution(res.reason);
  }

  async cancel(): Promise<{ ok: boolean }> {
    const row = this.readState();
    if (!row) return { ok: false };
    this.db().exec("UPDATE research_state SET stopped = 1, status = 'cancelled', progress_summary = '管理员已取消研究任务', updated_at = ? WHERE k = 1", Date.now());
    if (row.session_id && row.operation_id) {
      await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
    }
    for (const s of this.getSchedules()) {
      await this.cancelSchedule(s.id).catch(() => undefined);
    }
    if (this.analysisEnv.DB) {
      await syncResearchRunProjection(this.analysisEnv.DB, row.run_id, {
        status: "cancelled",
        progressSummary: "管理员已取消研究任务",
        completedAt: new Date().toISOString(),
        executionMs: row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0,
      });
      await appendResearchStep(this.analysisEnv.DB, { runId: row.run_id, phase: "research", stepType: "status_changed", summary: "任务已取消" });
    }
    return { ok: true };
  }

  async reportState(): Promise<{ status: string | null; updatedAt: string | null }> {
    const row = this.readState();
    if (row && row.status === "running" && row.stopped !== 1) {
      const alarm = await this.ctx.storage.getAlarm().catch(() => null);
      if (alarm === null || alarm < Date.now() - 60_000) {
        await this.schedule(1, "recoverSession").catch(() => undefined);
      }
    }
    return {
      status: row?.status ?? null,
      updatedAt: row ? new Date(row.updated_at).toISOString() : null,
    };
  }
}
