import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  createRegistry,
  GenerationTask,
  ToolTask,
  Harness,
  hook,
  type Extension,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { Agent } from "agents";
import { PiHarness } from "agents/harness/pi";
import { mountWorkspaceFiles, resetWorkspacePaths } from "../../ai/computer/fs-helpers.ts";
import { WORKSPACE_IN, WORKSPACE_OUT, type WorkspaceWebState } from "../../ai/computer/contract.ts";
import {
  computeWorkspaceOutDigest,
  DEFAULT_GUARDRAIL_CONFIG,
  evaluateTurnProgress,
  parseGuardrailState,
  recordModelRequest,
} from "../../ai/pi/guardrails.ts";
import { installPiModels, PI_PROVIDER, piModelIds, piModels, piThinkingLevel } from "../../ai/pi/model.ts";
import { finishReadingRequest, restoreReading, type ReadingPass } from "../../ai/pi/reading.ts";
import {
  installProviderRequestGate,
  readMeterStatus,
  reserveRequest,
} from "../../ai/pi/request-budget.ts";
import {
  createDeepSeekWebFetchSource,
  createDeepSeekWebSearchSource,
  createResearchSdkWebTools,
} from "../../ai/pi/web-sources.ts";
import { within } from "../../ai/pi/within.ts";
import { listStoredProviders, resolveModelTarget } from "../../ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../ai/runs/usage.ts";
import { researchSearchConfigured } from "../../ai/web-search/research-search.ts";
import { sha256 } from "../../lib/sha256.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { flushOutbox } from "../../pipeline/outbox.ts";
import type {
  ResearchPlan,
  ResearchRunLaunchSpec,
  ResearchRunStatus,
  ResearchSkillConfig,
  ResearchSourceRead,
} from "./contract.ts";
import { appendSteeringInstruction, createResearchCompactionExtension } from "./extensions/compaction.ts";
import { createResearchGuardrailsExtension } from "./extensions/guardrails.ts";
import type { InquiryRequest } from "./inquiry/contract.ts";
import { privateInquiry } from "./inquiry/state.ts";
import { newsArticleFingerprint } from "./news-contract.ts";
import { generateInitialPlan, validatePlanPatch } from "./planner.ts";
import { readerSourceIssue } from "./reports/validate.ts";
import { readCompanyResearchMemory, recordCompanyResearchMemory } from "./runtime/memory.ts";
import { createResearchReviewTasks } from "./runtime/review-tasks.ts";
import {
  buildOpeningPrompt,
  getSkillAdapter,
  REPORT_PATH,
  resolveBeforeRequestSteer,
  resolveYieldDecision,
  targetDraftPath,
} from "./runtime/skill-adapters.ts";
import {
  claimPriorFilingReadStep,
  createSkillJournal,
  ensureResearchTables,
  findResearchWebPageByUrl,
  parseJson,
  peekResearchState,
  readResearchState,
  readSdkWebCounters,
  saveSdkWebCounters,
  syncLiveState,
  upsertResearchWebPage,
  type StateRow,
} from "./runtime/state-store.ts";
import { createResearchSubagentExtension } from "./runtime/subagent.ts";
import { citationIssue } from "./skills/business/citations.ts";
import {
  evidenceDocuments,
  mergeEvidence,
  type EvidenceEntry,
  type SourceDocument,
} from "./skills/business/evidence.ts";
import { usesBuiltInBusinessReport } from "./skills/business/report.ts";
import { pendingReviewIssue, type StoredReview } from "./skills/business/review.ts";
import { extractValuationDrivers, valuationGuide } from "./skills/business/valuation.ts";
import { NEWS_TURNS, type NewsContext } from "./skills/news/index.ts";
import { newsDraftNeedsRepair, newsFinding } from "./skills/news/result.ts";
import {
  boundNewsTranscript, NEWS_FINAL_INSTRUCTION, newsOutputAllowance, planNewsRequest, type NewsRequestPlan,
} from "./skills/news/budget.ts";
import { SecModelOutputError } from "../../ai/model-stream.ts";
import { getResearchSkill, skillTools } from "./skills/registry.ts";
import { VALUATION_PATH } from "./skills/valuation/index.ts";
import { prepareDraft, type ReviewedModel } from "./skills/valuation/model.ts";
import { renderValuation } from "./skills/valuation/report.ts";
import { approveDraft, type ValuationReview } from "./skills/valuation/review.ts";
import { readNewsResult, saveNewsFinding } from "./store/news.ts";
import { publishMarkdownReport } from "./store/publications.ts";
import { appendResearchStep, syncResearchRunProjection } from "./store/runs.ts";
import { getResearchSkillVersion } from "./store/skills.ts";
import { researchToolGuide } from "./tools/guide.ts";
import {
  buildResearchHostModules,
  emptyWorkspaceWebState,
  writeWorkspaceFile,
  type PreparedSkillContext,
  type ResearchJournal,
} from "./tools/host.ts";
import {
  createResearchPiTools,
  createResearchWorkspace,
  type ResearchHostModules,
} from "./tools/index.ts";
import { createReadOnlyInputMount, replaceResearchInputFiles } from "./tools/input-mount.ts";
import { researchWebLimits } from "./tools/policy.ts";

const POLL_WAIT_MS = 20_000;
const STEERING_KEY = "research-steering";
const MAX_STEER_LENGTH = 2_000;
const MUTATING_WORKSPACE_TOOLS = new Set(["write", "edit", "delete"]);
const COMPACTION_SETTINGS = {
  enabled: true,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000,
  backgroundTokens: 32_768,
};

export class ResearchAgent extends Agent<Env> {
  readonly registry = createRegistry();
  readonly harness: PiHarness;
  readonly workspace: ReturnType<typeof createResearchWorkspace>;

  private piRegistry: ReturnType<typeof piModels> | null = null;
  private tablesReady = false;
  private finishing = false;
  private committing = false;
  private runningInquiry?: ReturnType<typeof privateInquiry>;
  private compactions = 0;
  private lastModelError: string | null = null;
  private cachedPrepared: PreparedSkillContext | null = null;
  private restoringExecution?: Promise<void>;
  private cachedHostModules: ResearchHostModules | null = null;
  private cachedReading: ReadingPass | undefined;
  private readonly subagentExtension: Extension;
  private readonly sdkWebExtension: Extension;
  private readonly workspaceTools: ToolRegistration[];
  private readonly sdkWebTools: ToolRegistration[];

  private get analysisEnv(): AnalysisEnv {
    return this.env as unknown as AnalysisEnv;
  }

  constructor(...args: ConstructorParameters<typeof Agent<Env>>) {
    super(...args);

    const tracing = (this.ctx as { tracing?: Parameters<typeof createResearchWorkspace>[0]["tracing"] }).tracing;
    const inputMount = createReadOnlyInputMount({
      sql: () => this.db(),
      listPriorFilings: async () => {
        if (!this.cachedPrepared && this.readState()) {
          await this.rehydrateExecution().catch(() => undefined);
        }
        return this.cachedPrepared?.priorFilings ?? [];
      },
      loadPriorFiling: async (accessionNumber) => {
        if (!this.cachedPrepared && this.readState()) {
          await this.rehydrateExecution().catch(() => undefined);
        }
        return this.cachedPrepared?.loadPriorFiling?.(accessionNumber) ?? null;
      },
    });
    this.workspace = createResearchWorkspace({
      storage: this.ctx.storage as unknown as Parameters<typeof createResearchWorkspace>[0]["storage"],
      loader: this.analysisEnv.LOADER,
      sessionId: this.safeName(),
      inputMount,
      tracing,
      dispatch: async () => {
        if (this.cachedHostModules) return this.cachedHostModules;
        await this.rehydrateExecution();
        return this.cachedHostModules ?? {};
      },
    });

    this.workspaceTools = createResearchPiTools(this.workspace, {
      isReadOnlyConversation: (conversationId) => !this.isRootConversation(this.readState(), conversationId),
      isUtilsOnlyConversation: () => {
        const current = this.readState();
        const skillId = current ? parseJson<Partial<ResearchRunLaunchSpec>>(current.spec_json, {}).skillId : undefined;
        return getSkillAdapter(skillId).sdkNativeTools;
      },
    });
    this.sdkWebTools = createResearchSdkWebTools(() => this.resolveSdkWebSources());
    this.sdkWebExtension = { name: "spontra.research.sdk-web", tools: this.sdkWebTools };
    this.subagentExtension = createResearchSubagentExtension({
      getDisallowedTools: () => this.workspaceTools.filter((tool) => MUTATING_WORKSPACE_TOOLS.has(tool.name)),
    });
    this.installExtensions();

    const otlp = this.analysisEnv.OTLP;
    this.harness = new PiHarness({
      agentName: "spontra-research",
      tracing: otlp ? { exporter: otlp } : false,
      harness: async ({ storage, context, instrument }) => {
        await this.mountModels();
        const opts = instrument({
          models: this.piRegistry!,
          registry: this.registry,
          settings: {
            toolExecution: "parallel",
            afterFailedRun: "withdraw",
            stream: { cacheRetention: "short" },
            compaction: COMPACTION_SETTINGS,
          },
          onReport: (report) => {
            console.warn(
              JSON.stringify({
                event: "research-harness-report",
                kind: report.kind,
                name: this.safeName(),
                error: report.error instanceof Error ? report.error.message : String(report.error),
              }),
            );
          },
        });
        const wiredWake = opts.onWake;
        return Harness.open(
          storage,
          {
            ...opts,
            // GenerationTask.afterRun fires only on "answer"/"terminate", not turn_limit/model_error/aborted.
            // Schedule settlement promptly when the Pi harness goes idle.
            onWake: (wake) => {
              wiredWake?.(wake);
              if (!wake.active) {
                const current = peekResearchState(this.ctx.storage.sql);
                if (current && current.stopped === 0 && (current.status === "running" || current.status === "writing")) {
                  void this.schedule(1, "recoverSession", undefined, { idempotent: true }).catch(() => undefined);
                }
              }
            },
          },
          context,
        );
      },
      defaults: {
        model: { provider: PI_PROVIDER, id: piModelIds(this.analysisEnv)[0] ?? "deepseek-flash" },
        maxTurns: getSkillAdapter("business").maxTurns,
      },
    });

    const isInquiry = this.safeName().startsWith("INQUIRY:");
    const row = isInquiry ? undefined : peekResearchState(this.ctx.storage.sql);
    if (!isInquiry && (!row || row.stopped !== 1)) {
      this.lifecycle.use(this.harness);
    }
  }

  async startInquiry(input: InquiryRequest) {
    if (this.name !== "INQUIRY:" + input.id || this.analysisEnv.SEC_AI_ENABLED === "false") {
      throw new Error("Research unavailable");
    }
    const status = privateInquiry(this.ctx.storage.sql).start(input);
    if (status.status === "pending") {
      await this.schedule(1, "runInquiry", input.owner, { idempotent: true, retry: { maxAttempts: 2 } });
    }
    return status;
  }

  async runInquiry(owner: string) {
    if (this.runningInquiry) return;
    const inquiry = privateInquiry(this.ctx.storage.sql);
    this.runningInquiry = inquiry;
    const execute = () => inquiry.execute(this.analysisEnv, owner);
    try {
      if (typeof this.runFiber === "function") {
        await this.runFiber(`inquiry:${owner}`, async () => execute());
      } else {
        await execute();
      }
    } finally {
      this.runningInquiry = undefined;
    }
  }

  async steerInquiry(owner: string, messageId: string, instruction: string) {
    if (!this.name.startsWith("INQUIRY:")) return { ok: false, error: "研究任务不可用。" };
    return privateInquiry(this.ctx.storage.sql).steer(owner, messageId, instruction);
  }

  async inquiryStatus(owner: string) {
    return (this.runningInquiry ?? privateInquiry(this.ctx.storage.sql)).status(owner);
  }

  async inquiryReport(owner: string) {
    return privateInquiry(this.ctx.storage.sql).report(owner);
  }

  async inquirySection(owner: string, section?: number) {
    const report = await this.inquiryReport(owner);
    if (!report) return null;
    const { id, title, summary, asOf, findings, counterpoint, sources, unknowns, watch } = report;
    const sections = [...findings, counterpoint];
    if (!section) {
      return {
        id,
        title,
        summary,
        asOf,
        unknowns,
        watch,
        toc: sections.map((f, i) => ({ sectionIndex: i + 1, heading: f.heading })),
      };
    }
    const finding = sections[section - 1];
    return finding ? { id, title, asOf, finding, sources: sources.filter((s) => finding.refs.includes(s.id)) } : null;
  }

  private safeName(): string {
    try {
      return this.name;
    } catch {
      return this.ctx.id.toString();
    }
  }

  private db(): SqlStorage {
    const sql = this.ctx.storage.sql;
    if (!this.tablesReady) {
      ensureResearchTables(sql);
      this.tablesReady = true;
    }
    return sql;
  }

  private readState(): StateRow | undefined {
    return readResearchState(this.db());
  }

  private isRootConversation(row: StateRow | undefined, conversationId: number): boolean {
    return Boolean(row?.conversation_id && String(conversationId) === row.conversation_id);
  }

  private skillJournal(): ResearchJournal {
    return createSkillJournal(this.db());
  }

  private emitLiveState(row?: StateRow, extra?: Parameters<typeof syncLiveState>[2]): void {
    syncLiveState(this, row ?? this.readState(), { compactions: this.compactions ?? 0, ...extra });
  }

  private async recordVerifiedWebSource(source: ResearchSourceRead): Promise<void> {
    const current = this.readState();
    if (!current) return;
    const existing = parseJson<ResearchSourceRead[]>(current.sources_json, []);
    const key = source.url || source.title;
    if (existing.some((s) => (s.url || s.title) === key)) return;
    const next = [...existing, source].slice(-100);
    this.db().exec(
      "UPDATE research_state SET sources_json = ?, updated_at = ? WHERE k = 1",
      JSON.stringify(next),
      Date.now(),
    );
    if (this.analysisEnv.DB) {
      await syncResearchRunProjection(this.analysisEnv.DB, current.run_id, { sourcesRead: next }).catch(() => undefined);
      await appendResearchStep(this.analysisEnv.DB, {
        runId: current.run_id,
        phase: "research",
        stepType: "source_read",
        summary: `已读取网页资料：${source.title}`,
        detail: source,
      }).catch(() => undefined);
    }
  }

  private async resolveSdkWebSources() {
    const row = this.readState();
    if (!row) throw new Error("研究任务状态不可用");
    await this.rehydrateExecution();
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
    const limits = researchWebLimits(skill);
    const asOf = this.cachedPrepared?.researchCutoff ?? row.data_as_of;
    const sql = this.db();
    const search = createDeepSeekWebSearchSource({
      env: this.analysisEnv,
      runId: row.run_id,
      ticker: spec.ticker,
      kind: `research-${spec.skillId}`,
      asOf,
      maxSearches: limits.maxSearches,
      getCounters: () => readSdkWebCounters(sql),
      saveCounters: async (next) => {
        saveSdkWebCounters(sql, next);
        this.emitLiveState(this.readState());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, {
            searchesUsed: next.searches,
          }).catch(() => undefined);
        }
      },
    });
    const fetch = createDeepSeekWebFetchSource({
      env: this.analysisEnv,
      runId: row.run_id,
      ticker: spec.ticker,
      kind: `research-${spec.skillId}`,
      asOf,
      maxReads: limits.maxWebReads,
      getCounters: () => readSdkWebCounters(sql),
      saveCounters: (next) => {
        saveSdkWebCounters(sql, next);
      },
      getCachedPage: (url) => findResearchWebPageByUrl(sql, url),
      onPageStored: async (page, next) => {
        upsertResearchWebPage(sql, page);
        saveSdkWebCounters(sql, next);
        await this.recordVerifiedWebSource({
          title: page.title,
          sourceType: "web",
          url: page.finalUrl || page.url,
          readAt: new Date(page.createdAt).toISOString(),
        });
        this.emitLiveState(this.readState());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, {
            searchesUsed: next.searches,
          }).catch(() => undefined);
        }
      },
    });
    return { search, fetch };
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
    installProviderRequestGate(
      this.piRegistry,
      async () => {
        const current = this.readState();
        if (!current || current.stopped === 1 || current.status !== "running") {
          throw new Error("研究任务已停止或未处于执行状态");
        }
        const skill = parseJson<ResearchSkillConfig>(current.skill_json, {} as ResearchSkillConfig);
        const attempt = current.operation_id || current.run_id;
        return async (estimate, reserveAfter = 0) => {
          const latest = this.readState();
          if (!latest || latest.run_id !== current.run_id || latest.stopped === 1 || latest.status !== "running") {
            throw new Error("研究任务已停止或未处于执行状态");
          }
          if (latest.execution_started_at && Date.now() - latest.execution_started_at > skill.maxWallMs) {
            throw new Error("已超过最大研究时间预算");
          }
          if (skill.skillId === "news" && latest.model_calls > NEWS_TURNS) {
            throw new Error("新闻调研已达到调用上限");
          }
          const adapter = getSkillAdapter(skill.skillId);
          // SDK-native skills rely on Pi maxTurns + wall-clock deadline rather than a cache-penalizing token gate.
          const tokenLimit = adapter.sdkNativeTools ? 1_000_000_000 : skill.maxTokens - reserveAfter;
          const settle = reserveRequest(
            this.db(),
            latest.run_id,
            attempt,
            estimate,
            tokenLimit,
            skill.skillId === "news" ? NEWS_TURNS - (reserveAfter > 0 ? 1 : 0) : undefined,
          );
          if (!settle) {
            throw new Error(
              skill.skillId === "news" ? "新闻调研已达到调用或 Token 预算上限" : "已达到最大 Token 预算",
            );
          }
          return settle;
        };
      },
      () => {
        // Pi can mount its providers before startRun writes the skill snapshot.
        const current = this.readState();
        const skillId = current ? (JSON.parse(current.spec_json) as { skillId?: string }).skillId : undefined;
        return getSkillAdapter(skillId).maxOutputTokens;
      },
      (input) => {
        const current = this.readState();
        if (!current) return undefined;
        const skill = parseJson<ResearchSkillConfig>(current.skill_json, {} as ResearchSkillConfig);
        if (skill.skillId !== "news") return undefined;
        const plan = this.newsRequestPlan(current);
        if (!plan) return { maxOutputTokens: 0 };
        const { spent } = readMeterStatus(this.db(), current.run_id, skill.maxTokens);
        const maxOutputTokens = newsOutputAllowance(plan, skill.maxTokens, spent, input);
        this.skillJournal().putOnce("news-request-cap:" + current.run_id + ":" + current.model_calls, String(maxOutputTokens));
        return {
          maxOutputTokens,
          reserveAfter: plan.reserveAfter,
          ...(plan.phase === "final" ? { toolChoice: "none" as const } : {}),
        };
      },
    );
  }

  private newsRequestPlan(row: StateRow): NewsRequestPlan | null {
    return parseJson<NewsRequestPlan | null>(this.skillJournal().get("news-request-plan:" + row.run_id + ":" + row.model_calls), null);
  }

  // A harness abort from a tool hook need not produce afterRun. Settle the run
  // Fail-Closed before aborting so it cannot strand an active subject or publish a draft.
  private async interruptExecution(row: StateRow, reason: string): Promise<void> {
    if (row.status === "running" && !row.stopped) {
      await this.finalizeExecution(reason, true);
    }
    if (row.session_id && row.operation_id) {
      await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
    }
  }

  async expireRun(runId: string): Promise<void> {
    const row = this.readState();
    if (!row || row.run_id !== runId || row.status !== "running" || row.stopped || !row.execution_started_at) return;
    const skill = JSON.parse(row.skill_json) as ResearchSkillConfig;
    if (Date.now() < row.execution_started_at + skill.maxWallMs) return;
    await this.interruptExecution(row, `${skill.displayName || "研究"}超出时间预算，已停止并保留上版。`);
  }

  async expireValuation(runId: string): Promise<void> {
    const row = this.readState();
    if (!row || row.run_id !== runId || row.status !== "running" || row.stopped || !row.execution_started_at) return;
    const skill = JSON.parse(row.skill_json) as ResearchSkillConfig;
    if (skill.skillId !== "valuation" || Date.now() < row.execution_started_at + skill.maxWallMs) return;
    await this.interruptExecution(row, "估值研究超出时间预算，已停止并保留上版。");
  }

  async expireNews(runId: string): Promise<void> {
    const row = this.readState();
    if (!row || row.run_id !== runId || row.stopped || JSON.parse(row.spec_json).skillId !== "news") return;
    if (row.status === "planning") return this.finalizeExecution("新闻调研未能按时启动。", true);
    if (row.status === "running") await this.interruptExecution(row, "新闻调研已达时间上限。");
    if (row.status === "writing") await this.recoverSession(runId);
  }

  private installExtensions(): void {
    const { BusinessReviewTask, ValuationReviewTask } = createResearchReviewTasks({
      env: () => this.analysisEnv,
      readState: () => this.readState(),
      db: () => this.db(),
      storage: () => this.ctx.storage,
      readReportDraft: () => this.workspace.fs.readFile(REPORT_PATH, "utf8").catch(() => ""),
      researchMaterials: (row) => this.researchMaterials(row),
      valuationDraft: (row) => this.valuationDraft(row),
      onStateChanged: (row) => this.emitLiveState(row),
    });

    this.registry.install({ name: "spontra.research.workspace", tools: this.workspaceTools });
    if (this.sdkWebExtension) this.registry.install(this.sdkWebExtension);
    this.registry.install(
      createResearchGuardrailsExtension({
        readState: () => this.readState(),
        db: () => this.db(),
        interrupt: (row, reason) => this.interruptExecution(row, reason),
        isRootConversation: (conversationId) => this.isRootConversation(this.readState(), conversationId),
        isLightweight: (row) =>
          getSkillAdapter(parseJson<Partial<ResearchRunLaunchSpec>>(row.spec_json, {}).skillId).lightweightGuardrails,
      }),
    );
    this.registry.install(
      createResearchCompactionExtension({
        snapshot: async (_reason, conversationId) => {
          const row = this.readState();
          if (!row || !this.isRootConversation(row, conversationId)) return null;
          const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
          if (getSkillAdapter(spec.skillId).nativeCompaction) return null;
          const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
          const meter = readMeterStatus(this.db(), row.run_id, skill.maxTokens);
          const [filings, evidence, storedReview, foundOut, steeringInstructions] = await Promise.all([
            this.businessFilings(),
            this.ctx.storage.get<EvidenceEntry[]>("business-evidence"),
            this.ctx.storage.get<StoredReview>("business-review"),
            this.workspace.fs.find(WORKSPACE_OUT).catch(() => []),
            this.ctx.storage.get<string[]>(STEERING_KEY),
          ]);
          const workspaceFiles = await Promise.all(
            foundOut
              .filter((entry) => entry.type === "file")
              .slice(0, 20)
              .map(async (entry) => {
                const st = await this.workspace.fs.stat(entry.path).catch(() => null);
                return { path: entry.path, size: typeof st?.size === "number" ? st.size : undefined };
              }),
          );
          const pendingReviewIssues = storedReview && storedReview.status === "reviewed"
            ? storedReview.challenges.map((c) => `行 ${c.line}：${c.objection}`)
            : undefined;
          return {
            ticker: spec.ticker,
            skillId: spec.skillId,
            dataAsOf: row.data_as_of,
            objective: spec.objective,
            steeringInstructions,
            remainingTokens: Math.max(0, skill.maxTokens - meter.spent),
            remainingCalls: meter.remainingCalls,
            plan: parseJson<ResearchPlan | null>(row.plan_json, null),
            webState: parseJson<WorkspaceWebState>(row.web_state_json, emptyWorkspaceWebState()),
            sourcesRead: parseJson<ResearchSourceRead[]>(row.sources_json, []),
            localDocs: [...(this.cachedPrepared?.documents ?? []), ...filings],
            evidence: evidence ?? [],
            readingProgress: this.cachedReading
              ? { completed: this.cachedReading.completed, total: this.cachedReading.pages.length }
              : null,
            workspaceFiles,
            pendingReviewIssues,
          };
        },
        onCompacted: async ({ reason, chars }) => {
          this.compactions += 1;
          const row = this.readState();
          if (!row) return;
          this.emitLiveState(row);
          if (this.analysisEnv.DB) {
            await appendResearchStep(this.analysisEnv.DB, {
              runId: row.run_id,
              phase: "research",
              stepType: "tool_activity",
              summary: `已执行结构化上下文压缩（原因：${reason}，摘要 ${chars} 字）`,
            }).catch(() => undefined);
          }
        },
      }),
    );
    this.registry.install(this.subagentExtension);

    this.registry.install({
      name: "spontra.research.runtime",
      tasks: [BusinessReviewTask, ValuationReviewTask],
      hooks: [
        hook(ToolTask, {
          beforeTool: (_call, api) => {
            const row = this.readState();
            if (!row || !this.isRootConversation(row, api.conversationId)) return undefined;
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            if (skill.skillId === "news" && this.skillJournal().get("news-finalizing:" + row.run_id)) {
              return { block: "新闻已进入结论阶段，不再执行工具。" };
            }
            return undefined;
          },
          afterTool: async (call, result, api) => {
            if (call.parent || result.isError) return undefined;
            const row = this.readState();
            if (!row || !this.isRootConversation(row, api.conversationId)) return undefined;
            const spec = parseJson<Partial<ResearchRunLaunchSpec>>(row.spec_json, {});
            if (!getSkillAdapter(spec.skillId).sdkNativeTools) return undefined;
            const args = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
              ? (call.arguments as Record<string, unknown>)
              : null;
            const path = typeof args?.path === "string" ? args.path.trim() : "";
            if (
              (call.name === "read" || call.name === "grep" || call.name === "ls" || call.name === "find")
              && (path === WORKSPACE_IN || path.startsWith(`${WORKSPACE_IN}/`))
            ) {
              const journal = this.skillJournal();
              journal.putOnce("earnings-inputs-read", "1");
              if ((call.name === "read" || call.name === "grep") && this.analysisEnv.DB) {
                const fileName = claimPriorFilingReadStep(journal, row.run_id, path);
                if (fileName) {
                  await appendResearchStep(this.analysisEnv.DB, {
                    runId: row.run_id,
                    phase: "research",
                    stepType: "source_read",
                    summary: `已查阅往期申报：${fileName}`,
                  }).catch(() => undefined);
                }
              }
            } else if (call.name === "web_search" && typeof args?.query === "string" && this.analysisEnv.DB) {
              await appendResearchStep(this.analysisEnv.DB, {
                runId: row.run_id,
                phase: "research",
                stepType: "tool_activity",
                summary: `已联网搜索：${args.query.trim().slice(0, 120)}`,
              }).catch(() => undefined);
            } else if (call.name === "write" && path === REPORT_PATH && this.analysisEnv.DB) {
              await appendResearchStep(this.analysisEnv.DB, {
                runId: row.run_id,
                phase: "write",
                stepType: "tool_activity",
                summary: "已写入中文财报分析草稿，待校验发布。",
              }).catch(() => undefined);
            }
            return undefined;
          },
        }),
        hook(GenerationTask, {
          beforeRequest: async (req, api) => {
            const row = this.readState();
            if (!row) return undefined;
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            const elapsed = row.execution_started_at ? Date.now() - row.execution_started_at : 0;
            if (row.stopped === 1 || elapsed > skill.maxWallMs) {
              await this.interruptExecution(row, "研究已停止或超出时间预算，已保留上版。");
              return undefined;
            }

            await this.rehydrateExecution();
            this.db().exec("UPDATE research_state SET model_calls = model_calls + 1, updated_at = ? WHERE k = 1", Date.now());
            if (!this.isRootConversation(row, api.conversationId)) return undefined;
            if (skill.skillId === "news") {
              const messages = boundNewsTranscript(req.messages);
              const meter = readMeterStatus(this.db(), row.run_id, skill.maxTokens);
              const journal = this.skillJournal();
              const plan = planNewsRequest({
                messages,
                spent: meter.spent,
                calls: meter.calls,
                turn: row.model_calls + 1,
                elapsedMs: elapsed,
                maxWallMs: skill.maxWallMs,
                maxTokens: skill.maxTokens,
                finalizing: Boolean(journal.get("news-finalizing:" + row.run_id)),
                repair: Boolean(await this.ctx.storage.get("news-output-repair:" + row.run_id)),
              });
              journal.putOnce("news-request-plan:" + row.run_id + ":" + (row.model_calls + 1), JSON.stringify(plan));
              if (plan.phase === "final") {
                journal.putOnce("news-finalizing:" + row.run_id, plan.reason);
                messages.push({ role: "user", content: [{ type: "text", text: NEWS_FINAL_INSTRUCTION }], timestamp: Date.now() });
              }
              return { messages };
            }

            const adapter = getSkillAdapter(skill.skillId);
            const guardrails = parseGuardrailState(row.guardrail_json);
            const turn = recordModelRequest(guardrails);
            let progressSteer: string | undefined;
            if (!adapter.lightweightGuardrails) {
              const outDigest = await computeWorkspaceOutDigest(this.workspace.fs);
              if (this.cachedReading && this.cachedReading.completed < this.cachedReading.pages.length) {
                guardrails.newInfoSinceCheck = true;
              }
              const progress = evaluateTurnProgress(guardrails, outDigest, turn, DEFAULT_GUARDRAIL_CONFIG);
              this.db().exec(
                "UPDATE research_state SET guardrail_json = ?, updated_at = ? WHERE k = 1",
                JSON.stringify(guardrails),
                Date.now(),
              );
              if (progress.earlyExit && row.session_id && row.operation_id) {
                await this.interruptExecution(row, "连续多轮无研究进展，已停止并保留上版。");
                return undefined;
              }
              progressSteer = progress.steerMessage;
            } else {
              this.db().exec(
                "UPDATE research_state SET guardrail_json = ?, updated_at = ? WHERE k = 1",
                JSON.stringify(guardrails),
                Date.now(),
              );
            }

            const hasDraft = await this.hasDraftReport(targetDraftPath(skill.skillId));
            const { steer, readingUpdated } = resolveBeforeRequestSteer({
              row,
              skill,
              sql: this.db(),
              turn,
              elapsedMs: elapsed,
              hasDraft,
              progressSteer,
              readingPass: this.cachedReading,
            });
            if (readingUpdated) this.persistReading();
            if (!steer) return undefined;
            return {
              messages: [
                ...req.messages,
                { role: "user", content: [{ type: "text", text: steer }], timestamp: Date.now() },
              ] as Message[],
            };
          },
          afterResponse: async (message: AssistantMessage, api) => {
            const row = this.readState();
            if (!row) return;
            const isRoot = this.isRootConversation(row, api.conversationId);
            if (isRoot && this.cachedReading?.pending !== undefined) {
              finishReadingRequest(this.cachedReading, message.stopReason);
              this.persistReading();
            }
            const usage = message.usage;
            const inputTokens = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
            const outputTokens = usage?.output ?? 0;
            const tokensExcludingCacheReads = (usage?.input ?? 0) + (usage?.cacheWrite ?? 0) + outputTokens;
            const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            const execMs = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;
            const stageError =
              message.stopReason === "error" || message.stopReason === "aborted"
                ? (message as { errorMessage?: string }).errorMessage || message.stopReason
                : undefined;
            if (isRoot) {
              this.lastModelError = stageError ?? null;
            }

            const updatedTokens = this.db()
              .exec<{ tokens_used: number }>(
                isRoot
                  ? "UPDATE research_state SET tokens_used = tokens_used + ?, last_model_error = ?, updated_at = ? WHERE k = 1 RETURNING tokens_used"
                  : "UPDATE research_state SET tokens_used = tokens_used + ?, updated_at = ? WHERE k = 1 RETURNING tokens_used",
                ...(isRoot ? [tokensExcludingCacheReads, stageError ?? null, Date.now()] : [tokensExcludingCacheReads, Date.now()]),
              )
              .toArray()[0];
            const totalTokens = Number(updatedTokens?.tokens_used ?? row.tokens_used + tokensExcludingCacheReads);
            this.emitLiveState(this.readState());
            if (this.analysisEnv.DB) {
              await syncResearchRunProjection(this.analysisEnv.DB, row.run_id, {
                modelCalls: row.model_calls,
                tokensUsed: totalTokens,
                searchesUsed: row.searches_used,
                executionMs: execMs,
              }).catch(() => undefined);
            }
            if (isRoot && skill.skillId === "news" && this.analysisEnv.DB) {
              const plan = this.newsRequestPlan(row);
              const requestedOutputCap = Number(this.skillJournal().get("news-request-cap:" + row.run_id + ":" + row.model_calls) ?? 0);
              await appendResearchStep(this.analysisEnv.DB, {
                runId: row.run_id, phase: "research", stepType: "tool_activity",
                summary: `新闻模型第 ${row.model_calls} 次：${plan?.phase ?? "unknown"} / ${message.stopReason}`,
                detail: { plan, requestedOutputCap, stopReason: message.stopReason, inputTokens, outputTokens },
              }).catch(() => undefined);
            }
            await recordAiUsage(
              this.analysisEnv,
              aiUsageFromMetrics(
                {
                  stage: isRoot ? `research-${spec.skillId}-t${row.model_calls}` : `research-${spec.skillId}-subagent`,
                  model: skill.modelId,
                  mode: "pi-turn",
                  finishReason: message.stopReason,
                  ...(stageError ? { error: stageError } : {}),
                  usage: {
                    prompt_tokens: inputTokens,
                    completion_tokens: outputTokens,
                    prompt_tokens_details: { cached_tokens: usage?.cacheRead ?? 0 },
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
          onYield: async (answer, api) => {
            const row = this.readState();
            if (!row || !this.isRootConversation(row, api.conversationId)) return undefined;
            const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
            if (skill.skillId === "news") {
              // One format repair only, using an existing physical turn and enough budget for
              // the prior context, the incomplete output and another complete conclusion.
              if (row.stopped || row.status !== "running" || this.lastModelError
                  || !newsDraftNeedsRepair(answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n"))) {
                return undefined;
              }
              const meter = readMeterStatus(this.db(), row.run_id, skill.maxTokens);
              const usage = answer.usage;
              const nextInput = Math.max(meter.last, (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0) + (usage?.output ?? 0)) + 512;
              const reason = row.model_calls >= NEWS_TURNS || meter.calls >= NEWS_TURNS ? "call_limit"
                : !row.execution_started_at || Date.now() - row.execution_started_at >= skill.maxWallMs - 15_000 ? "time"
                  : skill.maxTokens - meter.spent < nextInput + 1200 ? "token_reserve" : null;
              if (reason) {
                if (this.analysisEnv.DB) await appendResearchStep(this.analysisEnv.DB, {
                  runId: row.run_id, phase: "research", stepType: "tool_activity",
                  summary: "新闻格式修复未发起：预算不足",
                  detail: { reason, spent: meter.spent, physicalCalls: meter.calls, estimatedNextInput: nextInput },
                }).catch(() => undefined);
                return undefined;
              }
              const repaired = await this.ctx.storage.transaction(async tx => {
                const key = "news-output-repair:" + row.run_id;
                if (await tx.get(key)) return false;
                await tx.put(key, true);
                return true;
              });
              return repaired ? {
                kind: "continue",
                continue: "上次结论 JSON 不完整或格式有误。只用已读证据，停止调用工具，直接输出一个完整精简 JSON。摘要不超过 480 字，来源最多 5 个；未核实的事实明确保留不确定性。",
              } : undefined;
            }
            return resolveYieldDecision({
              row,
              skill,
              sql: this.db(),
              lastModelError: this.lastModelError || row.last_model_error || null,
              readingPass: this.cachedReading,
              yieldRepairs: Number(row.yield_repairs ?? 0),
              onYieldContinue: () => {
                this.db().exec(
                  "UPDATE research_state SET yield_repairs = COALESCE(yield_repairs, 0) + 1, updated_at = ? WHERE k = 1",
                  Date.now(),
                );
              },
              readReportDraft: () => this.workspace.fs.readFile(REPORT_PATH, "utf8").catch(() => ""),
              checkValuationDraft: () => this.validateValuationDraftForRepair(row),
              reportIssue: (draft, canResearch) => this.reportIssue(row, draft, canResearch),
              checkBusinessDraft: async (draft) => {
                const materials = await this.researchMaterials(row);
                const checked = await this.checkBusinessDraft(row, skill, draft, materials);
                return { ...checked, valuationGuide };
              },
              getStorageCount: async (key) => (await this.ctx.storage.get<number>(key)) ?? 0,
              putStorageCount: (key, value) => this.ctx.storage.put(key, value),
              getRepairFlag: async () => Boolean(await this.ctx.storage.get("report-repair-requested")),
              setRepairFlag: () => this.ctx.storage.put("report-repair-requested", true),
              appendStep: async (summary) => {
                if (this.analysisEnv.DB) {
                  await appendResearchStep(this.analysisEnv.DB, {
                    runId: row.run_id,
                    phase: "write",
                    stepType: "tool_activity",
                    summary,
                  }).catch(() => undefined);
                }
              },
              webSearchConfigured: researchSearchConfigured(this.analysisEnv),
              businessReviewTask: BusinessReviewTask,
              valuationReviewTask: ValuationReviewTask,
            });
          },
          afterRun: async (summary, api) => {
            const row = this.readState();
            if (!row || !this.isRootConversation(row, api.conversationId)) return undefined;
            const modelErr = this.lastModelError || row.last_model_error || null;
            const failed = summary.reason !== "answer" || Boolean(modelErr);
            const reason = failed
              ? modelErr
                ? `研究模型异常终止（${modelErr}），未发布本次报告。`
                : `研究未正常收尾（${summary.reason}），未发布本次报告。`
              : summary.reason;
            await this.finalizeExecution(reason, failed);
            return undefined;
          },
        }),
      ],
    });
  }

  private async hasDraftReport(path = REPORT_PATH): Promise<boolean> {
    const markdown = await this.workspace.fs.readFile(path, "utf8").catch(() => "");
    return markdown.trim().length > 0;
  }

  private async businessFilings() {
    const documents = await this.ctx.storage.list<SourceDocument>({ prefix: "business-filing:" });
    return [...documents.values()];
  }

  private async researchMaterials(row: StateRow) {
    if (!this.cachedPrepared) await this.rehydrateExecution();
    const spec = JSON.parse(row.spec_json) as ResearchRunLaunchSpec;
    const [filings, entries] = await Promise.all([
      this.businessFilings(),
      this.ctx.storage.get<EvidenceEntry[]>("business-evidence"),
    ]);
    const web = parseJson<WorkspaceWebState>(row.web_state_json, emptyWorkspaceWebState());
    const local = [...(this.cachedPrepared?.documents ?? []), ...filings];
    return { docs: evidenceDocuments(web, spec.referenceInputs, local), entries: entries ?? [] };
  }

  private async checkBusinessDraft(
    row: StateRow,
    skill: ResearchSkillConfig,
    body: string,
    materials: { docs: SourceDocument[]; entries: EvidenceEntry[] },
  ) {
    const spec = JSON.parse(row.spec_json) as ResearchRunLaunchSpec;
    const drivers = usesBuiltInBusinessReport(skill)
      ? await extractValuationDrivers(
          body,
          spec.ticker,
          row.data_as_of,
          materials.docs,
          parseJson<ResearchPlan>(row.plan_json, { summary: "", items: [] }).businessLines,
        )
      : null;
    const issue = [citationIssue(body, materials.docs, materials.entries), drivers && !drivers.ok ? drivers.issue : null]
      .filter(Boolean)
      .join("\n");
    return { drivers, issue: issue || null };
  }

  private async valuationDraft(row: StateRow) {
    const { docs } = await this.researchMaterials(row);
    const snapshot = this.cachedPrepared?.valuation;
    if (!snapshot) throw new Error("缺少冻结的估值资料。");
    const raw = await this.workspace.fs.readFile(VALUATION_PATH, "utf8").catch(() => "");
    if (!raw.trim()) {
      const missing = await this.workspace.fs.readFile(WORKSPACE_OUT + "/missing.txt", "utf8").catch(() => "");
      throw new Error(missing.trim() ? "估值资料不足：" + missing.trim().slice(0, 500) : "尚未提交 valuation.json");
    }
    if (raw.length > 96_000) throw new Error("估值输入过长，请保留关键依据。");
    const proposal = JSON.parse(raw);
    if (snapshot.analysisVersion === 1 && !Array.isArray(proposal?.analysis)) {
      throw new Error("请提交 template.json 的完整估值对象，在其中填入 analysis 数组，缺少适用图表时填写 []。");
    }
    const draft = await prepareDraft(proposal, snapshot.basis, docs, snapshot.previous);
    return { draft, docs };
  }

  private async validateValuationDraftForRepair(row: StateRow): Promise<string | null> {
    try {
      await this.valuationDraft(row);
      return null;
    } catch (error) {
      if (String(error).includes("估值资料不足")) return null;
      const missing = String(error).includes("尚未提交 valuation.json");
      const countKey = missing ? "valuation-missing" : "valuation-repairs";
      const repairs = (await this.ctx.storage.get<number>(countKey)) ?? 0;
      if (repairs >= (missing ? 2 : 3)) return null;
      await this.ctx.storage.put(countKey, repairs + 1);
      if (this.analysisEnv.DB) {
        await appendResearchStep(this.analysisEnv.DB, {
          runId: row.run_id,
          phase: "write",
          stepType: "tool_activity",
          summary: "估值输入校验，第 " + (repairs + 1) + " 次修订：" + String(error).slice(0, 280),
        }).catch(() => undefined);
      }
      if (missing) {
        return "尚未写入文件。请直接用 exec 读取 template.json，补全并写入 /workspace/out/valuation.json。若必要资料缺失，写入 /workspace/out/missing.txt。";
      }
      return (
        "请用 edit 或 exec 局部修正 /workspace/out/valuation.json，保留已核实的字段。每组 assumptions 用 1 至 5 项字段和 1 至 4 条原文证据，模板中的 watch 必须保留。"
        + String(error).slice(0, 600)
      );
    }
  }

  private reportIssue(row: StateRow, markdown: string, canResearch = false): string | null {
    const skill = JSON.parse(row.skill_json) as ResearchSkillConfig;
    return (
      readerSourceIssue(markdown)
      ?? getResearchSkill(skill.skillId).reportIssue?.(
        markdown,
        skill,
        parseJson<WorkspaceWebState>(row.web_state_json, emptyWorkspaceWebState()),
        canResearch,
      )
      ?? null
    );
  }

  private persistReading(): void {
    if (!this.cachedReading) return;
    const { digest, completed, pending } = this.cachedReading;
    this.db().exec(
      "UPDATE research_state SET reading_json = ? WHERE k = 1",
      JSON.stringify({ digest, completed, pending }),
    );
  }

  private async rehydrateExecution(): Promise<void> {
    // One agent owns one run. All conversations must share the web cache and pending read limits.
    if (this.cachedHostModules) return;
    this.restoringExecution ??= this.restoreExecution().finally(() => {
      this.restoringExecution = undefined;
    });
    await this.restoringExecution;
  }

  private async restoreExecution(): Promise<void> {
    const row = this.readState();
    if (!row) return;
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
    if (skill.skillId !== spec.skillId) throw new Error("研究任务与技能配置不一致。");
    const adapter = getSkillAdapter(spec.skillId);
    const collectEvidence = skillTools(skill).business.includes("collectEvidence");
    if (!this.cachedPrepared) {
      const skillDef = getResearchSkill(spec.skillId);
      this.cachedPrepared = await skillDef.prepareWorkspace(this.analysisEnv, {
        triggerMode: spec.triggerMode,
        journal: adapter.usesJournal ? this.skillJournal() : undefined,
        restoring: true,
        researchDate: row.data_as_of,
        ticker: spec.ticker,
        accessionNumber: spec.accessionNumber,
        objective: spec.objective,
        referenceInputs: spec.referenceInputs,
        runId: spec.runId,
      });
      if (collectEvidence && row.execution_started_at) {
        const manifest = await this.ctx.storage.get<
          { id: string; title: string; url?: string; path: string; hash: string }[]
        >("business-inputs");
        const inputs: SourceDocument[] = [];
        for (const { path, hash, ...meta } of manifest ?? []) {
          const raw = await this.workspace.fs.readFile(path, "utf8").catch(() => "");
          const text = meta.id === "financials" ? raw : raw.slice(raw.indexOf("\n\n") + 2);
          if (text && (await sha256(text)) === hash) inputs.push({ ...meta, text });
        }
        this.cachedPrepared.documents = inputs;
      }
      this.cachedReading = this.cachedPrepared.readingPass;
      if (this.cachedReading && row.reading_json) {
        restoreReading(this.cachedReading, parseJson(row.reading_json, { digest: "", completed: 0 }));
      }
    }
    const webState = parseJson<WorkspaceWebState>(row.web_state_json, emptyWorkspaceWebState());
    const retainPassages = collectEvidence || adapter.retainPassages;
    const localDocs = retainPassages
      ? [...(this.cachedPrepared.documents ?? []), ...(await this.businessFilings())]
      : [];
    this.cachedHostModules = buildResearchHostModules({
      env: this.analysisEnv,
      skill,
      ticker: spec.ticker,
      runId: spec.runId,
      webState,
      secModule: this.cachedPrepared.secHostModule,
      researchCutoff: this.cachedPrepared.researchCutoff,
      referenceInputs: spec.referenceInputs,
      localDocs,
      onFilingRead: retainPassages
        ? async (document) => {
            if (localDocs.some((d) => d.id === document.id)) return;
            localDocs.push(document);
            await this.ctx.storage.put("business-filing:" + document.id, document);
          }
        : undefined,
      onEvidence: async (entries) => {
        const all = await this.ctx.storage.transaction(async (tx) => {
          const merged = mergeEvidence((await tx.get<EvidenceEntry[]>("business-evidence")) ?? [], entries);
          await tx.put("business-evidence", merged);
          return merged;
        });
        await writeWorkspaceFile(this.workspace.fs, "/workspace/evidence.json", JSON.stringify(all));
        if (this.analysisEnv.DB) {
          await appendResearchStep(this.analysisEnv.DB, {
            runId: spec.runId,
            phase: "research",
            stepType: "tool_activity",
            summary: `已定位 ${entries.length} 条证据，累计 ${all.length} 条`,
            detail: entries.map((e) => ({ sourceId: e.sourceId, offset: e.offset, scope: e.scope })),
          });
        }
      },
      getPlan: () => parseJson<ResearchPlan>(this.readState()?.plan_json, { summary: "", items: [] }),
      getFollowupRound: () => this.readState()?.followup_round ?? 0,
      workspaceWrite: (path, content) => writeWorkspaceFile(this.workspace.fs, path, content),
      onUpdatePlan: async (plan, summary) => {
        const current = this.readState();
        const rev = (current?.plan_revision ?? 0) + 1;
        this.db().exec(
          "UPDATE research_state SET plan_json = ?, plan_revision = ?, progress_summary = ?, updated_at = ? WHERE k = 1",
          JSON.stringify(plan),
          rev,
          summary,
          Date.now(),
        );
        this.emitLiveState(this.readState());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, {
            plan,
            planRevision: rev,
            progressSummary: summary,
          });
          await appendResearchStep(this.analysisEnv.DB, {
            runId: spec.runId,
            phase: "research",
            stepType: "plan_updated",
            summary,
            detail: { count: plan.items.length },
          });
        }
      },
      onStartFollowup: async (round, reason, newQuestions) => {
        const current = this.readState();
        const plan = parseJson<ResearchPlan>(current?.plan_json, { summary: "", items: [] });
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
        const rev = (current?.plan_revision ?? 0) + 1;
        const summary = `启动第 ${round} 轮补充研究：${reason}`;
        this.db().exec(
          "UPDATE research_state SET followup_round = ?, plan_json = ?, plan_revision = ?, progress_summary = ?, updated_at = ? WHERE k = 1",
          round,
          JSON.stringify(nextPlan),
          rev,
          summary,
          Date.now(),
        );
        this.emitLiveState(this.readState());
        await writeWorkspaceFile(this.workspace.fs, "/workspace/plan.json", JSON.stringify(nextPlan, null, 2));
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, {
            followupRound: round,
            plan: nextPlan,
            planRevision: rev,
            progressSummary: summary,
          });
          await appendResearchStep(this.analysisEnv.DB, {
            runId: spec.runId,
            phase: "followup",
            stepType: "followup_started",
            summary,
            detail: { round, reason, newQuestions },
          });
        }
      },
      onRecordSource: async (source: ResearchSourceRead) => {
        const current = this.readState();
        const existing = parseJson<ResearchSourceRead[]>(current?.sources_json, []);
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
          await appendResearchStep(this.analysisEnv.DB, {
            runId: spec.runId,
            phase: "research",
            stepType: "source_read",
            summary: `已读取资料：${source.title}`,
            detail: source,
          });
        }
      },
      onReportProgress: async (summary) => {
        this.db().exec(
          "UPDATE research_state SET progress_summary = ?, updated_at = ? WHERE k = 1",
          summary,
          Date.now(),
        );
        this.emitLiveState(this.readState());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { progressSummary: summary });
          await appendResearchStep(this.analysisEnv.DB, {
            runId: spec.runId,
            phase: "research",
            stepType: "tool_activity",
            summary,
          });
        }
      },
      onWebSearchUsed: async (used) => {
        this.db().exec(
          "UPDATE research_state SET web_state_json = ?, searches_used = ?, updated_at = ? WHERE k = 1",
          JSON.stringify(webState),
          used,
          Date.now(),
        );
        this.emitLiveState(this.readState());
        if (this.analysisEnv.DB) {
          await syncResearchRunProjection(this.analysisEnv.DB, spec.runId, { searchesUsed: used });
        }
      },
    });
  }

  async startRun(spec: ResearchRunLaunchSpec): Promise<{ ok: boolean; status: string }> {
    const existing = this.readState();
    if (existing) return { ok: true, status: existing.status };

    const env = this.analysisEnv;
    if (env.DB) env.AI_PROVIDERS = JSON.stringify(await listStoredProviders(env.DB));
    const skillConfig = await getResearchSkillVersion(env.DB, env, spec.skillId, spec.skillVersion).catch(
      async (error: unknown) => {
        if (env.DB) {
          await syncResearchRunProjection(env.DB, spec.runId, {
            status: "failed",
            errorMessage: "读取研究技能配置失败，请重试。",
            completedAt: new Date().toISOString(),
          });
        }
        throw error;
      },
    );
    const skillDef = getResearchSkill(spec.skillId);
    const adapter = getSkillAdapter(spec.skillId);

    const prepared = await skillDef.prepareWorkspace(env, {
      triggerMode: spec.triggerMode,
      journal: adapter.usesJournal ? this.skillJournal() : undefined,
      ticker: spec.ticker,
      accessionNumber: spec.accessionNumber,
      objective: spec.objective,
      referenceInputs: spec.referenceInputs,
      runId: spec.runId,
    });
    this.cachedPrepared = prepared;
    this.cachedReading = prepared.readingPass;

    const news = spec.skillId === "news";
    const plan: ResearchPlan = news
      ? { summary: "直接核对事件、评估影响。", items: [] }
      : await generateInitialPlan(env, skillConfig, {
          ticker: spec.ticker,
          accessionNumber: spec.accessionNumber,
          objective: spec.objective,
          contextSummary: prepared.contextSummary,
          productLeads: prepared.productLeads,
          referenceInputs: spec.referenceInputs,
          runId: spec.runId,
        });

    const now = Date.now();
    const initialStatus: ResearchRunStatus = spec.pauseForPlanApproval ? "awaiting_plan_approval" : "planning";
    const summary = news
      ? "已准备新闻线索和公司原文，等待核查。"
      : spec.pauseForPlanApproval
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
    this.emitLiveState(this.readState());

    if (news) await this.schedule(new Date(now + skillConfig.maxWallMs + 2_000), "expireNews", spec.runId);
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
    this.db().exec(
      "UPDATE research_state SET plan_json = ?, plan_revision = ?, updated_at = ? WHERE k = 1",
      JSON.stringify(checked.plan),
      rev,
      Date.now(),
    );
    this.emitLiveState(this.readState());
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

  async steer(instruction: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = typeof instruction === "string" ? instruction.trim() : "";
    if (!trimmed || trimmed.length > MAX_STEER_LENGTH) {
      return { ok: false, error: "补充指令需为 1 至 2000 字。" };
    }
    const row = this.readState();
    if (!row) return { ok: false, error: "任务不存在。" };
    const spec = parseJson<Partial<ResearchRunLaunchSpec>>(row.spec_json, {});
    if (spec.skillId === "news") {
      return { ok: false, error: "新闻调研不支持运行中补充指令。" };
    }
    if (row.stopped === 1 || row.status !== "running" || !row.session_id) {
      return { ok: false, error: "仅在研究执行中可以发送补充指令。" };
    }
    try {
      await this.harness.sessions.get(row.session_id).steer(trimmed, {
        operationId: `steer:${crypto.randomUUID()}`,
        whenIdle: "reject",
      });
    } catch {
      return { ok: false, error: "当前研究已进入收尾或空闲阶段，无法注入补充指令。" };
    }
    await this.ctx.storage.transaction(async (tx) => {
      const prior = await tx.get<string[]>(STEERING_KEY);
      await tx.put(STEERING_KEY, appendSteeringInstruction(prior ?? [], trimmed));
    });
    const summary = `管理员运行中补充指令：${trimmed.slice(0, 120)}`;
    this.db().exec("UPDATE research_state SET progress_summary = ?, updated_at = ? WHERE k = 1", summary, Date.now());
    this.emitLiveState(this.readState());
    if (this.analysisEnv.DB) {
      await syncResearchRunProjection(this.analysisEnv.DB, row.run_id, { progressSummary: summary }).catch(() => undefined);
      await appendResearchStep(this.analysisEnv.DB, {
        runId: row.run_id,
        phase: "research",
        stepType: "tool_activity",
        summary,
        detail: { instruction: trimmed },
      }).catch(() => undefined);
    }
    return { ok: true };
  }

  async beginExecution(): Promise<void> {
    const row = this.readState();
    if (
      !row
      || row.stopped === 1
      || row.status === "failed"
      || row.status === "writing"
      || row.status === "running"
      || row.status === "completed"
      || row.status === "cancelled"
    ) {
      return;
    }
    const env = this.analysisEnv;
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    const skill = parseJson<ResearchSkillConfig>(row.skill_json, {} as ResearchSkillConfig);
    const plan = parseJson<ResearchPlan>(row.plan_json, { summary: "", items: [] });
    const adapter = getSkillAdapter(skill.skillId);

    await this.rehydrateExecution();
    await this.mountModels();
    await resetWorkspacePaths(this.workspace.fs, [WORKSPACE_OUT]);

    const memory = adapter.usesMemory && env.DB
      ? await readCompanyResearchMemory(env.DB, spec.ticker, row.data_as_of)
      : null;

    const files = [
      ...(this.cachedPrepared?.workspaceFiles ?? []),
      ...(memory ? [{ path: "/workspace/in/memory.json", content: JSON.stringify(memory, null, 2) }] : []),
      ...(!adapter.sdkNativeTools ? [{ path: "/workspace/plan.json", content: JSON.stringify(plan, null, 2) }] : []),
    ];
    const inFiles = files.filter((f) => f.path === WORKSPACE_IN || f.path.startsWith(`${WORKSPACE_IN}/`));
    const otherFiles = files.filter((f) => f.path !== WORKSPACE_IN && !f.path.startsWith(`${WORKSPACE_IN}/`));
    await replaceResearchInputFiles(this.db(), inFiles);
    if (otherFiles.length) {
      await mountWorkspaceFiles(this.workspace.fs, otherFiles);
    }
    if (skillTools(skill).business.includes("collectEvidence")) {
      const inputs = await Promise.all(
        (this.cachedPrepared?.documents ?? []).map(async ({ text, ...meta }, i) => ({
          ...meta,
          hash: await sha256(text),
          path:
            meta.id === "financials" ? "/workspace/in/financials.csv" : `/workspace/in/transcripts/call-${i + 1}.md`,
        })),
      );
      await this.ctx.storage.put("business-inputs", inputs);
    }

    const target = resolveModelTarget(env, skill.modelId, { providerId: skill.providerId ?? undefined });
    const effort = target.supportedEfforts.length
      ? target.supportedEfforts.includes(skill.reasoningEffort as never)
        ? skill.reasoningEffort
        : (target.defaultEffort ?? target.supportedEfforts[0]!)
      : "off";

    const news = skill.skillId === "news";
    const sdkWebAllowed =
      adapter.sdkNativeTools && researchSearchConfigured(env) && researchWebLimits(skill).maxSearches > 0;
    const removedExtensions: Extension[] = [];
    if (!adapter.enableSubagents) removedExtensions.push(this.subagentExtension);
    if (!sdkWebAllowed && this.sdkWebExtension) removedExtensions.push(this.sdkWebExtension);

    const session = await this.harness.sessions.create({
      agent: {
        model: { provider: target.piProviderId, modelId: skill.modelId },
        thinkingLevel: news && skill.reasoningEffort === "off" ? "off" : piThinkingLevel(skill.modelId, news ? "low" : effort),
        maxTurns: adapter.maxTurns,
        instructions: adapter.buildInstructions(skill),
        ...(adapter.compactionEnabled ? {} : { compaction: { enabled: false } }),
        ...(removedExtensions.length ? { extensions: { remove: removedExtensions } } : {}),
      },
    });
    const conv = await this.harness.conversation(session.id);
    const operationId = `${spec.runId}:exec`;
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();
    const progress = news ? "正在核对新闻与公司披露…" : "正在开展第一轮深度研究…";
    const latest = this.readState();
    if (!latest || latest.stopped || latest.status !== row.status) return;

    const opening = buildOpeningPrompt({
      spec,
      skill,
      plan,
      toolGuide: researchToolGuide(skill, researchSearchConfigured(env)),
      contextSummary: this.cachedPrepared?.contextSummary ?? "",
      files,
      hasMemory: Boolean(memory),
    });

    this.db().exec(
      `UPDATE research_state
       SET status = 'running', session_id = ?, conversation_id = ?, operation_id = ?,
           execution_started_at = ?, progress_summary = ?, updated_at = ?
       WHERE k = 1`,
      session.id,
      String(conv.id),
      operationId,
      startedMs,
      progress,
      startedMs,
    );
    try {
      await session.submit(opening, { operationId });
    } catch (error) {
      const message = `启动研究执行失败：${String(error).slice(0, 400)}`;
      this.db().exec(
        "UPDATE research_state SET status = 'failed', progress_summary = ?, updated_at = ? WHERE k = 1 AND stopped = 0",
        message,
        Date.now(),
      );
      this.emitLiveState(this.readState());
      if (env.DB) {
        await syncResearchRunProjection(env.DB, spec.runId, {
          status: "failed",
          progressSummary: message,
          errorMessage: message,
          completedAt: new Date().toISOString(),
        }).catch(() => undefined);
      }
      throw error;
    }

    this.emitLiveState(this.readState());
    if (env.DB) {
      await syncResearchRunProjection(env.DB, spec.runId, {
        status: "running",
        executionStartedAt: startedIso,
        progressSummary: progress,
      }).catch(() => undefined);
      await appendResearchStep(env.DB, {
        runId: spec.runId,
        phase: "research",
        stepType: "status_changed",
        summary: "研究开始执行（已启动执行计时）",
      }).catch(() => undefined);
    }

    if (spec.skillId === "valuation") {
      await this.schedule(new Date(startedMs + skill.maxWallMs + 2_000), "expireValuation", row.run_id);
    } else if (adapter.sdkNativeTools) {
      await this.schedule(new Date(startedMs + skill.maxWallMs + 2_000), "expireRun", row.run_id);
    }
  }

  private async readLastReply(sessionId: string | null): Promise<string> {
    if (!sessionId) return "";
    const session = this.harness.sessions.get(sessionId);
    const conv = await this.harness.conversation(session.id).catch(() => null);
    if (!conv) return "";
    let cursor: Parameters<typeof conv.entries>[2];
    for (let pages = 0; pages < 5; pages += 1) {
      const page = await conv.entries({ order: "descending" }, 20, cursor, BACKGROUND_CONTEXT).catch(() => null);
      if (!page || !page.items.length) break;
      const reply = page.items.find((entry) => AssistantEntry.is(entry));
      if (reply) {
        const message = reply.model?.[0] as AssistantMessage | undefined;
        return (message?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim();
      }
      cursor = page.next;
      if (!cursor) break;
    }
    return "";
  }

  private async finishNews(row: StateRow, spec: ResearchRunLaunchSpec, reason?: string, reconcileOnly = false) {
    const env = this.analysisEnv;
    const db = env.DB;
    if (!db || row.stopped || row.status === "cancelled") return;
    const elapsed = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;
    this.finishing = true;
    let recovery: string | undefined;
    try {
      recovery = (await this.schedule(60, "recoverSession", row.run_id)).id;
      let saved = await readNewsResult(db, row.run_id);
      let error = reason || "新闻调研中断，未生成结论。";
      if (!saved && !reconcileOnly && !this.lastModelError && row.status === "running") {
        try {
          const snapshot = this.skillJournal().get("news-context");
          if (!snapshot || !spec.sourceFingerprint) throw new Error("新闻调研输入缺失");
          const context: NewsContext = JSON.parse(snapshot);
          if ((await newsArticleFingerprint(context.lead)) !== spec.sourceFingerprint) {
            throw new Error("新闻版本与调研任务不符");
          }
          const finding = newsFinding(
            await this.readLastReply(row.session_id),
            spec.sourceFingerprint,
            context,
            JSON.parse(row.web_state_json),
            await this.businessFilings(),
            spec.triggerMode === "auto",
          );
          if (this.readState()?.stopped !== 0) return;
          this.committing = true;
          this.db().exec("UPDATE research_state SET status='writing', updated_at=? WHERE k=1", Date.now());
          this.emitLiveState(this.readState());
          await saveNewsFinding(db, spec, finding, elapsed);
        } catch (cause) {
          error = cause instanceof SyntaxError || (cause instanceof SecModelOutputError && cause.code === "invalid_json")
            ? "新闻结论 JSON 不完整或格式无效。"
            : "未能保存新闻调研结论，请重试。";
        }
        saved = await readNewsResult(db, row.run_id);
      }
      if (this.readState()?.stopped !== 0) return;
      const summary = saved?.summary ?? (this.lastModelError ? "新闻模型执行中断。" : error);
      if (!saved) {
        const at = new Date().toISOString();
        await db
          .prepare(
            `UPDATE research_runs SET status='failed', progress_summary=?, error_message=?, execution_ms=?,
             completed_at=?, updated_at=? WHERE run_id=? AND status IN ('planning','running','writing')`,
          )
          .bind(summary, summary, elapsed, at, at, row.run_id)
          .run();
      }
      this.db().exec(
        "UPDATE research_state SET status=?, progress_summary=?, updated_at=? WHERE k=1",
        saved ? "completed" : "failed",
        summary,
        Date.now(),
      );
      this.emitLiveState(this.readState());
      await appendResearchStep(db, {
        runId: row.run_id,
        phase: "research",
        stepType: "status_changed",
        summary,
        detail: saved ? { verdict: saved.research.verdict, sources: saved.research.sources.length } : null,
      }).catch(() => undefined);
      await this.cancelSchedule(recovery).catch(() => undefined);
      if (saved && spec.triggerMode === "auto") await flushOutbox(env).catch(() => undefined);
    } catch (error) {
      if (!recovery) throw error;
      console.warn(JSON.stringify({ event: "news-research-reconcile", runId: row.run_id }));
    } finally {
      this.committing = false;
      this.finishing = false;
    }
  }

  private async finalizeExecution(reason?: string, reconcileOnly = false): Promise<void> {
    if (this.finishing) return;
    const row = this.readState();
    if (!row || row.status === "cancelled" || (!reconcileOnly && (row.status === "completed" || row.status === "failed"))) {
      return;
    }
    const env = this.analysisEnv;
    const spec = parseJson<ResearchRunLaunchSpec>(row.spec_json, {} as ResearchRunLaunchSpec);
    if (spec.skillId === "news") return this.finishNews(row, spec, reason, reconcileOnly);
    const adapter = getSkillAdapter(spec.skillId);
    const stopped = () => this.readState()?.stopped !== 0;
    const execMs = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;
    const modelError = this.lastModelError || row.last_model_error || null;
    type Receipt = { publicationId: string; versionNumber: number; title: string };
    const receipt = async () => {
      if (!env.DB) throw new Error("D1 unavailable");
      return env.DB.prepare(
        `SELECT publication_id AS publicationId, version_number AS versionNumber, title
         FROM research_publications WHERE run_id = ? AND skill_id = ? AND subject_key = ? AND ticker = ?
         ORDER BY version_number DESC LIMIT 1`,
      )
        .bind(row.run_id, spec.skillId, spec.subjectKey, spec.ticker)
        .first<Receipt>();
    };
    let committed: Receipt | null = null;
    let publishedDrivers: Parameters<typeof recordCompanyResearchMemory>[1]["valuationDrivers"] = null;
    let wake: string | undefined;
    this.finishing = true;
    try {
      if (row.stopped === 1) {
        this.db().exec("UPDATE research_state SET status = 'cancelled', updated_at = ? WHERE k = 1", Date.now());
        this.emitLiveState(this.readState());
        if (env.DB) {
          await syncResearchRunProjection(env.DB, row.run_id, {
            status: "cancelled",
            executionMs: execMs,
            completedAt: new Date().toISOString(),
            progressSummary: "任务已取消",
          });
        }
        return;
      }

      wake = (await this.schedule(60, "recoverSession", row.run_id)).id;
      committed = await receipt();
      if (stopped()) return;
      let failure = reason || "发布中断，未找到本次研究的发布记录。";
      if (!committed && !reconcileOnly && !modelError && row.status === "running") {
        try {
          const writing = "正在校验并发布中文 Markdown 报告…";
          this.db().exec(
            "UPDATE research_state SET status = 'writing', progress_summary = ?, updated_at = ? WHERE k = 1",
            writing,
            Date.now(),
          );
          this.emitLiveState(this.readState());
          if (env.DB) {
            await syncResearchRunProjection(env.DB, row.run_id, {
              status: "writing",
              progressSummary: writing,
              executionMs: execMs,
            });
          }

          let valuation: ReviewedModel | undefined;
          if (spec.skillId === "valuation") {
            const { draft } = await this.valuationDraft(row);
            valuation = await approveDraft(draft, await this.ctx.storage.get<ValuationReview>("valuation-review"));
          }
          // Fail-Closed: report skills only publish an explicit /workspace/out/report.md artifact, never raw chat replies.
          const rawMarkdown = valuation
            ? renderValuation(valuation)
            : await this.workspace.fs.readFile(REPORT_PATH, "utf8").catch(() => "");
          if (valuation) await writeWorkspaceFile(this.workspace.fs, REPORT_PATH, rawMarkdown);
          if (stopped()) return;
          const skill = JSON.parse(row.skill_json) as ResearchSkillConfig;
          const missingInputGround =
            adapter.sdkNativeTools
            && Number(row.model_calls ?? 0) > 0
            && !this.skillJournal().get("earnings-inputs-read")
              ? "未读取 /workspace/in 中的原始财报或财务资料，已拦截发布。"
              : null;
          const materials = spec.skillId === "business" ? await this.researchMaterials(row) : null;
          const checked = materials ? await this.checkBusinessDraft(row, skill, rawMarkdown, materials) : null;
          const pending =
            missingInputGround
            ?? (materials
              ? this.reportIssue(row, rawMarkdown)
                ?? checked?.issue
                ?? (await pendingReviewIssue(await this.ctx.storage.get<StoredReview>("business-review"), rawMarkdown, materials))
              : null);
          const drivers = checked?.drivers;
          if (!pending && drivers?.ok) {
            publishedDrivers = drivers.value;
            await writeWorkspaceFile(
              this.workspace.fs,
              WORKSPACE_OUT + "/valuation-drivers.json",
              JSON.stringify(drivers.value, null, 2),
            );
          }
          if (stopped()) return;
          const published = await publishMarkdownReport(env, {
            valuation,
            valuationDrivers: drivers?.ok ? drivers.value : undefined,
            reportIssue: (markdown) => pending ?? this.reportIssue(row, markdown),
            beforeCommit: () => {
              if (stopped()) return false;
              this.committing = true;
              return true;
            },
            subjectKey: spec.subjectKey,
            skillId: spec.skillId,
            ticker: spec.ticker,
            accessionNumber: spec.accessionNumber,
            runId: spec.runId,
            rawMarkdown,
            dataAsOf: row.data_as_of,
            runSettlement: { executionMs: execMs },
          });
          if (published.ok) committed = published.publication;
          else failure = published.reason;
        } catch (error) {
          if (stopped()) return;
          failure = String(error).slice(0, 800);
          committed = await receipt();
        }
      }

      if (stopped()) return;
      const status = committed ? "completed" : "failed";
      const summary = committed
        ? `研究完成并已发布：《${committed.title}》（v${committed.versionNumber}）`
        : modelError
          ? `${failure}（模型终止原因：${modelError}）`
          : failure;
      this.db().exec(
        "UPDATE research_state SET status = ?, progress_summary = ?, updated_at = ? WHERE k = 1",
        status,
        summary,
        Date.now(),
      );
      this.emitLiveState(this.readState());
      if (env.DB) {
        await syncResearchRunProjection(env.DB, row.run_id, {
          status,
          progressSummary: summary,
          executionMs: execMs,
          completedAt: new Date().toISOString(),
          ...(committed ? { publicationId: committed.publicationId, errorMessage: null } : { errorMessage: summary }),
        });
        await appendResearchStep(env.DB, {
          runId: row.run_id,
          phase: "publish",
          stepType: "status_changed",
          summary: committed ? summary : `发布失败：${summary}`,
          detail: committed && { publicationId: committed.publicationId, versionNumber: committed.versionNumber },
        }).catch(() => undefined);
      }
      if (committed && adapter.usesMemory && env.DB) {
        const latest = this.readState() ?? row;
        await recordCompanyResearchMemory(env.DB, {
          ticker: spec.ticker,
          skillId: spec.skillId,
          runId: spec.runId,
          publicationId: committed.publicationId,
          title: committed.title,
          dataAsOf: row.data_as_of,
          plan: parseJson<ResearchPlan | null>(latest.plan_json, null),
          sourcesRead: parseJson<ResearchSourceRead[]>(latest.sources_json, []),
          valuationDrivers: publishedDrivers,
        }).catch(() => undefined);
      }
      if (wake) await this.cancelSchedule(wake).catch(() => undefined);
      if (committed) await flushOutbox(env).catch(() => undefined);
    } catch (error) {
      if (!wake) throw error;
      this.db().exec(
        "UPDATE research_state SET status = ?, progress_summary = ?, updated_at = ? WHERE k = 1 AND stopped = 0",
        committed || row.status === "completed" ? "completed" : "failed",
        "研究发布状态待核对：" + String(error).slice(0, 500),
        Date.now(),
      );
      this.emitLiveState(this.readState());
    } finally {
      this.committing = false;
      this.finishing = false;
    }
  }

  async recoverSession(repairRunId?: string): Promise<void> {
    const row = this.readState();
    if (!row || row.stopped === 1 || row.status === "cancelled") return;
    if (row.status === "writing" || repairRunId === row.run_id) {
      if (this.finishing) {
        if (repairRunId === row.run_id) await this.schedule(60, "recoverSession", row.run_id);
        return;
      }
      return this.finalizeExecution(undefined, true);
    }
    if (row.status !== "running" || !row.session_id || !row.operation_id) return;
    const pending = await this.harness.pending({ session: row.session_id }).catch(() => null);
    if (!pending || pending.some((p) => p.operationId === row.operation_id)) return;
    const session = this.harness.sessions.get(row.session_id);
    const operationId = row.operation_id;
    const result = await within(POLL_WAIT_MS, (signal) => session.wait(operationId, signal)).catch(() => null);
    if (!result) return;
    const modelErr = this.lastModelError || row.last_model_error || null;
    if (result.status !== "done" || modelErr) {
      const why = modelErr || result.reason || result.status;
      return this.finalizeExecution(`研究执行中断（${why}），未发布本次报告。`, true);
    }
    await this.finalizeExecution(result.reason, false);
  }

  async cancel(): Promise<{ ok: boolean }> {
    const row = this.readState();
    if (!row || this.committing || row.status === "completed" || row.status === "failed") return { ok: false };
    if (row.stopped === 1) return { ok: true };

    if (this.analysisEnv.DB) {
      const nowIso = new Date().toISOString();
      const execMs = row.execution_started_at ? Math.max(0, Date.now() - row.execution_started_at) : 0;
      const spec = parseJson<Partial<ResearchRunLaunchSpec>>(row.spec_json, {});
      const isNews = spec.skillId === "news";
      const updated = await this.analysisEnv.DB
        .prepare(
          isNews
            ? `UPDATE research_runs
               SET status = 'cancelled',
                   progress_summary = '管理员已取消研究任务',
                   completed_at = ?,
                   execution_ms = ?,
                   updated_at = ?
               WHERE run_id = ?
                 AND status NOT IN ('completed', 'failed', 'cancelled')
                 AND NOT EXISTS (SELECT 1 FROM research_news_results WHERE run_id = ?)
               RETURNING status`
            : `UPDATE research_runs
               SET status = 'cancelled',
                   progress_summary = '管理员已取消研究任务',
                   completed_at = ?,
                   execution_ms = ?,
                   updated_at = ?
               WHERE run_id = ?
                 AND status NOT IN ('completed', 'failed', 'cancelled')
                 AND NOT EXISTS (SELECT 1 FROM research_publications WHERE run_id = ?)
               RETURNING status`,
        )
        .bind(nowIso, execMs, nowIso, row.run_id, row.run_id)
        .first<{ status: string }>();

      if (!updated) {
        const currentRun = await this.analysisEnv.DB
          .prepare("SELECT status, publication_id, progress_summary FROM research_runs WHERE run_id = ? LIMIT 1")
          .bind(row.run_id)
          .first<{ status: ResearchRunStatus; publication_id: string | null; progress_summary: string | null }>();
        const hasPublication = !isNews && Boolean(
          await this.analysisEnv.DB
            .prepare("SELECT 1 AS ok FROM research_publications WHERE run_id = ? LIMIT 1")
            .bind(row.run_id)
            .first<{ ok: number }>(),
        );
        if (hasPublication || currentRun?.status === "completed") {
          this.db().exec(
            "UPDATE research_state SET status = 'completed', progress_summary = ?, updated_at = ? WHERE k = 1",
            currentRun?.progress_summary || "研究已完成并发布。",
            Date.now(),
          );
          this.emitLiveState(this.readState());
          return { ok: false };
        }
        if (currentRun?.status === "failed") {
          this.db().exec(
            "UPDATE research_state SET status = 'failed', progress_summary = ?, updated_at = ? WHERE k = 1",
            currentRun.progress_summary || "研究任务已失败。",
            Date.now(),
          );
          this.emitLiveState(this.readState());
          return { ok: false };
        }
        if (currentRun?.status === "cancelled") {
          this.db().exec(
            "UPDATE research_state SET stopped = 1, status = 'cancelled', progress_summary = '管理员已取消研究任务', updated_at = ? WHERE k = 1",
            Date.now(),
          );
          this.emitLiveState(this.readState());
          return { ok: true };
        }
        return { ok: false };
      }
    }

    this.db().exec(
      "UPDATE research_state SET stopped = 1, status = 'cancelled', progress_summary = '管理员已取消研究任务', updated_at = ? WHERE k = 1",
      Date.now(),
    );
    this.emitLiveState(this.readState());
    if (row.session_id && row.operation_id) {
      await this.harness.sessions.get(row.session_id).abort(row.operation_id).catch(() => undefined);
    }
    for (const schedule of this.getSchedules()) {
      await this.cancelSchedule(schedule.id).catch(() => undefined);
    }
    if (this.analysisEnv.DB) {
      await appendResearchStep(this.analysisEnv.DB, {
        runId: row.run_id,
        phase: "research",
        stepType: "status_changed",
        summary: "任务已取消",
      }).catch(() => undefined);
    }
    return { ok: true };
  }

  async reportState(): Promise<{ status: string | null; updatedAt: string | null }> {
    const row = this.readState();
    if (row && (row.status === "running" || row.status === "writing") && row.stopped !== 1) {
      const alarm = await this.ctx.storage.getAlarm().catch(() => null);
      if (alarm === null || alarm < Date.now() - 60_000) {
        await this.schedule(1, "recoverSession", row.status === "writing" ? row.run_id : undefined, {
          idempotent: true,
        }).catch(() => undefined);
      }
    }
    return {
      status: row?.status ?? null,
      updatedAt: row ? new Date(row.updated_at).toISOString() : null,
    };
  }
}
