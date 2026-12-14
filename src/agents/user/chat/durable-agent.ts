import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CompactionTask,
  createRegistry,
  GenerationTask,
  Harness,
  hook,
  type ConversationId,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { Agent } from "agents";
import { PiHarness, ROOT_SESSION } from "agents/harness/pi";
import {
  aiToolEnvironment,
  effectiveProviderFor,
  modelFor,
  reasoningFor,
} from "../../../ai/config.ts";
import { listEndpoints } from "../../../ai/pi/endpoints.ts";
import {
  installPiModels,
  PI_PROVIDER,
  piModelIds,
  piModels,
  piThinkingLevel,
} from "../../../ai/pi/model.ts";
import {
  knownModelChoices,
  listStoredProviders,
  resolveModelTarget,
} from "../../../ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../../../ai/runs/usage.ts";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { readValuationResponse } from "../../company/valuation/reader.ts";
import {
  hydrateMacroSignalsFromSnapshot,
  hydrateMacroValuationPack,
  readLatestMacroSnapshotRecord,
} from "../../market/macro/index.ts";
import {
  normalizeSymbolTicker,
  readPortfolioDashboard,
  type PortfolioDashboardResponse,
} from "../portfolio-risk/index.ts";
import { splitIntoDotsBubbles, stripTrailingPartialBubbleMarker } from "./bubbles.ts";
import {
  USER_AGENT_STATE_SCHEMA_VERSION,
  type RebalanceActionInput,
  type RebalanceSimulationResult,
  type ReportLinkCard,
  type UserAgentBubble,
  type UserAgentCard,
  type UserAgentSseEvent,
  type UserAgentStateResponse,
  type UserBriefingCategory,
  type UserBriefingItem,
  type UserBriefingSeverity,
  type UserBriefingTarget,
  type UserChatAttachment,
  type UserProactiveEventInput,
  type UserRiskGuardrail,
  type UserRiskGuardrailInput,
  type UserThreadItem,
  type UserToolStepSummary,
} from "./contract.ts";
import { evaluateFinancialDomainGuard, GUARD_BLOCKED_REFUSAL } from "./guard.ts";
import {
  adaptUserAgentSseEventForLegacyClient,
  buildMacroSignalDedupKeys,
  buildPersonalizedMacroSignalDelivery,
  formatCompactMacroSystemContext,
  selectPendingMacroSignalsForSync,
} from "./macro-impact.ts";
import {
  evaluateMacroGuardrails,
  evaluateRiskGuardrails,
  isMacroGuardrailKind,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
} from "./simulator.ts";
import { buildUserAgentTools, type UserAgentToolDef } from "./tools.ts";

export type UserAgentCallerContext = {
  userId: string;
  email: string;
  displayName: string;
  watchlist: string[];
  hasPortfolioAccess: boolean;
};

type MetaRow = {
  user_sub: string;
  email: string;
  display_name: string;
  has_portfolio_access: number;
  watchlist_json: string;
  last_seq: number;
  active_operation_id: string | null;
  last_portfolio_hash: string | null;
  updated_at: string;
};

type ThreadItemRow = {
  seq: number;
  item_id: string;
  client_message_id: string | null;
  role: "user" | "assistant";
  origin: "chat" | "proactive_event" | "guard_blocked";
  status: "streaming" | "completed" | "failed";
  bubbles_json: string;
  cards_json: string;
  tool_steps_json: string;
  attachments_json: string;
  created_at: string;
};

type BriefingRow = {
  briefing_id: string;
  event_key: string;
  category: UserBriefingCategory;
  severity: UserBriefingSeverity;
  title: string;
  summary: string;
  ticker: string | null;
  target_json: string;
  thread_item_id: string | null;
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
};

type GuardrailRow = {
  rule_id: string;
  kind: UserRiskGuardrail["kind"];
  ticker: string | null;
  label: string;
  threshold: number;
  unit: UserRiskGuardrail["unit"];
  enabled: number;
  last_state: "ok" | "breached";
  last_observed_value: number | null;
  last_triggered_at: string | null;
  updated_at: string;
};

type TraceRow = {
  seq: number;
  operation_id: string;
  kind: string;
  model: string;
  provider: string;
  effort: string;
  started_at: string;
  ended_at: string;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  tools_json: string;
  compactions: number;
  created_at: string;
};

type ActiveRunContext = {
  operationId: string;
  kind: "user-chat" | "user-briefing";
  model: string;
  providerId: string;
  effort: string;
  startedAt: string;
  cards: UserAgentCard[];
  toolSteps: UserToolStepSummary[];
  toolsInvoked: string[];
  compactions: number;
  portfolioPromise?: Promise<PortfolioDashboardResponse | null>;
  emit?: (event: UserAgentSseEvent) => void;
};

type PiAssistantLike = {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
};

const GUARDRAIL_COOLDOWN_MS = 6 * 60 * 60_000;
const PROACTIVE_REPORT_COOLDOWN_MS = 12 * 60 * 60_000;
const MACRO_SIGNAL_PERSIST_COOLDOWN_MS = 72 * 60 * 60_000;
const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "private, no-store, no-transform",
  "x-accel-buffering": "no",
  "x-content-type-options": "nosniff",
};

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseToolArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function extractAssistantText(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const content = (msg as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      if (!part || typeof part !== "object") return [];
      const rec = part as { type?: unknown; text?: unknown };
      return rec.type === "text" && typeof rec.text === "string" ? [rec.text] : [];
    })
    .join("")
    .trim();
}

function encodeSse(event: UserAgentSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Per-user persistent financial companion Durable Object (`1 user sub = 1 UserAgent DO = 1 PiHarness thread`).
 * Shares the exact same `Agent` + `PiHarness` + `SpontraSandbox` + `AI_TOOLS` architecture as backend research agents.
 */
export class UserAgent extends Agent<Env> {
  private readonly registry = createRegistry();
  private piRegistry: ReturnType<typeof piModels> | null = null;
  private tablesReady = false;
  private extensionInstalled = false;
  private activeRun: ActiveRunContext | null = null;
  private cachedUserHash: string | null = null;

  private get analysisEnv(): AnalysisEnv {
    return this.env as unknown as AnalysisEnv;
  }

  private readonly piHarness = new PiHarness({
    harness: async ({ storage, context, onWake }) => {
      await this.mountModels();
      this.installExtension();
      return Harness.open(
        storage,
        {
          models: this.piRegistry!,
          registry: this.registry,
          onWake,
          settings: { toolExecution: "sequential", afterFailedRun: "withdraw" },
        },
        context,
      );
    },
    defaults: {
      model: { provider: PI_PROVIDER, id: piModelIds(this.env as unknown as AnalysisEnv)[0] ?? "deepseek-flash" },
      maxTurns: 10,
    },
  });

  private readonly piInstalled = this.lifecycle.use(this.piHarness);

  private db(): SqlStorage {
    const sql = this.ctx.storage.sql;
    if (!this.tablesReady) {
      sql.exec(`CREATE TABLE IF NOT EXISTS user_thread_meta (
        k INTEGER PRIMARY KEY CHECK (k = 1),
        user_sub TEXT NOT NULL,
        email TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        has_portfolio_access INTEGER NOT NULL DEFAULT 0,
        watchlist_json TEXT NOT NULL DEFAULT '[]',
        last_seq INTEGER NOT NULL DEFAULT 0,
        active_operation_id TEXT,
        last_portfolio_hash TEXT,
        updated_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS user_thread_items (
        seq INTEGER PRIMARY KEY,
        item_id TEXT NOT NULL UNIQUE,
        client_message_id TEXT,
        role TEXT NOT NULL,
        origin TEXT NOT NULL,
        status TEXT NOT NULL,
        bubbles_json TEXT NOT NULL,
        cards_json TEXT NOT NULL,
        tool_steps_json TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS user_thread_items_client_idx ON user_thread_items(client_message_id)");
      sql.exec(`CREATE TABLE IF NOT EXISTS user_briefings (
        briefing_id TEXT PRIMARY KEY,
        event_key TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        ticker TEXT,
        target_json TEXT NOT NULL,
        thread_item_id TEXT,
        read_at TEXT,
        dismissed_at TEXT,
        created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS user_briefings_created_idx ON user_briefings(created_at DESC)");
      sql.exec(`CREATE TABLE IF NOT EXISTS user_risk_guardrails (
        rule_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        ticker TEXT,
        label TEXT NOT NULL,
        threshold REAL NOT NULL,
        unit TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_state TEXT NOT NULL DEFAULT 'ok',
        last_observed_value REAL,
        last_triggered_at TEXT,
        updated_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS user_event_cooldowns (
        event_key TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        last_fired_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS user_turn_traces (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        operation_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        model TEXT NOT NULL,
        provider TEXT NOT NULL,
        effort TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        tools_json TEXT NOT NULL DEFAULT '[]',
        compactions INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`);
      this.tablesReady = true;
    }
    return sql;
  }

  private readMeta(): MetaRow | null {
    return this.db().exec<MetaRow>("SELECT * FROM user_thread_meta WHERE k = 1").toArray()[0] ?? null;
  }

  private syncMeta(caller: UserAgentCallerContext): MetaRow {
    const nowIso = new Date().toISOString();
    const existing = this.readMeta();
    const watchlistJson = JSON.stringify(caller.watchlist);
    if (!existing) {
      this.db().exec(
        `INSERT INTO user_thread_meta (k, user_sub, email, display_name, has_portfolio_access, watchlist_json, last_seq, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, 0, ?)`,
        caller.userId,
        caller.email,
        caller.displayName,
        caller.hasPortfolioAccess ? 1 : 0,
        watchlistJson,
        nowIso,
      );
    } else {
      this.db().exec(
        `UPDATE user_thread_meta
         SET user_sub = ?, email = ?, display_name = ?, has_portfolio_access = ?, watchlist_json = ?, updated_at = ?
         WHERE k = 1`,
        caller.userId,
        caller.email,
        caller.displayName,
        caller.hasPortfolioAccess ? 1 : 0,
        watchlistJson,
        nowIso,
      );
    }
    return this.readMeta()!;
  }

  private async userHashFor(userId: string): Promise<string> {
    if (!this.cachedUserHash) {
      this.cachedUserHash = (await sha256(userId)).slice(0, 24);
    }
    return this.cachedUserHash;
  }

  private nextSeq(): number {
    const meta = this.readMeta();
    const next = (meta?.last_seq ?? 0) + 1;
    this.db().exec(
      "UPDATE user_thread_meta SET last_seq = ?, updated_at = ? WHERE k = 1",
      next,
      new Date().toISOString(),
    );
    return next;
  }

  private rowToItem(row: ThreadItemRow): UserThreadItem {
    const rawBubbles = parseJsonSafe<UserAgentBubble[]>(row.bubbles_json, []);
    const bubbles =
      row.role === "assistant" &&
      rawBubbles.length === 1 &&
      /\[\s*\[\s*BUBBLE\s*\]\s*\]/i.test(rawBubbles[0]?.text ?? "")
        ? splitIntoDotsBubbles(rawBubbles[0]!.text, row.item_id)
        : rawBubbles;
    return {
      seq: row.seq,
      itemId: row.item_id,
      clientMessageId: row.client_message_id ?? null,
      role: row.role,
      origin: row.origin,
      status: row.status,
      bubbles,
      cards: parseJsonSafe<UserAgentCard[]>(row.cards_json, []),
      toolSteps: parseJsonSafe<UserToolStepSummary[]>(row.tool_steps_json, []),
      attachments: parseJsonSafe<UserChatAttachment[]>(row.attachments_json, []),
      createdAt: row.created_at,
    };
  }

  private insertItem(input: Omit<UserThreadItem, "seq">): UserThreadItem {
    const seq = this.nextSeq();
    this.db().exec(
      `INSERT INTO user_thread_items (
        seq, item_id, client_message_id, role, origin, status,
        bubbles_json, cards_json, tool_steps_json, attachments_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seq,
      input.itemId,
      input.clientMessageId,
      input.role,
      input.origin,
      input.status,
      JSON.stringify(input.bubbles),
      JSON.stringify(input.cards),
      JSON.stringify(input.toolSteps),
      JSON.stringify(input.attachments),
      input.createdAt,
    );
    return { seq, ...input };
  }

  private rowToBriefing(row: BriefingRow): UserBriefingItem {
    return {
      briefingId: row.briefing_id,
      eventKey: row.event_key,
      category: row.category,
      severity: row.severity,
      title: row.title,
      summary: row.summary,
      ticker: row.ticker ?? null,
      target: parseJsonSafe<UserBriefingTarget>(row.target_json, { kind: "portfolio" }),
      threadItemId: row.thread_item_id ?? null,
      readAt: row.read_at ?? null,
      dismissedAt: row.dismissed_at ?? null,
      createdAt: row.created_at,
    };
  }

  private insertBriefingIfNew(input: {
    eventKey: string;
    category: UserBriefingCategory;
    severity: UserBriefingSeverity;
    title: string;
    summary: string;
    ticker?: string | null;
    target: UserBriefingTarget;
    threadItemId?: string | null;
    createdAt?: string;
  }): UserBriefingItem | null {
    const existing = this.db()
      .exec<BriefingRow>("SELECT * FROM user_briefings WHERE event_key = ?", input.eventKey)
      .toArray()[0];
    if (existing) return null;

    const briefingId = `brf_${crypto.randomUUID().slice(0, 12)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db().exec(
      `INSERT INTO user_briefings (
        briefing_id, event_key, category, severity, title, summary,
        ticker, target_json, thread_item_id, read_at, dismissed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      briefingId,
      input.eventKey,
      input.category,
      input.severity,
      input.title.slice(0, 120),
      input.summary.slice(0, 320),
      input.ticker ?? null,
      JSON.stringify(input.target),
      input.threadItemId ?? null,
      createdAt,
    );
    return {
      briefingId,
      eventKey: input.eventKey,
      category: input.category,
      severity: input.severity,
      title: input.title.slice(0, 120),
      summary: input.summary.slice(0, 320),
      ticker: input.ticker ?? null,
      target: input.target,
      threadItemId: input.threadItemId ?? null,
      readAt: null,
      dismissedAt: null,
      createdAt,
    };
  }

  private listBriefings(limit = 30): UserBriefingItem[] {
    return this.db()
      .exec<BriefingRow>(
        "SELECT * FROM user_briefings WHERE dismissed_at IS NULL ORDER BY created_at DESC LIMIT ?",
        limit,
      )
      .toArray()
      .map((row) => this.rowToBriefing(row));
  }

  private listGuardrails(): UserRiskGuardrail[] {
    return this.db()
      .exec<GuardrailRow>("SELECT * FROM user_risk_guardrails ORDER BY updated_at DESC")
      .toArray()
      .map((row) => ({
        ruleId: row.rule_id,
        kind: row.kind,
        ticker: row.ticker ?? null,
        label: row.label,
        threshold: row.threshold,
        unit: row.unit,
        enabled: Boolean(row.enabled),
        lastState: row.last_state,
        lastObservedValue: row.last_observed_value ?? null,
        lastTriggeredAt: row.last_triggered_at ?? null,
        updatedAt: row.updated_at,
      }));
  }

  private upsertGuardrail(rule: UserRiskGuardrail): void {
    this.db().exec(
      `INSERT INTO user_risk_guardrails (
        rule_id, kind, ticker, label, threshold, unit, enabled,
        last_state, last_observed_value, last_triggered_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rule_id) DO UPDATE SET
        kind = excluded.kind,
        ticker = excluded.ticker,
        label = excluded.label,
        threshold = excluded.threshold,
        unit = excluded.unit,
        enabled = excluded.enabled,
        last_state = excluded.last_state,
        last_observed_value = excluded.last_observed_value,
        last_triggered_at = excluded.last_triggered_at,
        updated_at = excluded.updated_at`,
      rule.ruleId,
      rule.kind,
      rule.ticker,
      rule.label,
      rule.threshold,
      rule.unit,
      rule.enabled ? 1 : 0,
      rule.lastState,
      rule.lastObservedValue,
      rule.lastTriggeredAt,
      rule.updatedAt,
    );
  }

  private deleteGuardrail(ruleId: string): boolean {
    const existing = this.db()
      .exec<{ rule_id: string }>("SELECT rule_id FROM user_risk_guardrails WHERE rule_id = ?", ruleId)
      .toArray()[0];
    if (!existing) return false;
    this.db().exec("DELETE FROM user_risk_guardrails WHERE rule_id = ?", ruleId);
    return true;
  }

  private hasCooldownRecord(eventKey: string): boolean {
    const row = this.db()
      .exec<{ event_key: string }>(
        "SELECT event_key FROM user_event_cooldowns WHERE event_key = ?",
        eventKey,
      )
      .toArray()[0];
    return Boolean(row);
  }

  private isOnCooldown(eventKey: string, cooldownMs: number, nowMs = Date.now()): boolean {
    const row = this.db()
      .exec<{ last_fired_at: string }>(
        "SELECT last_fired_at FROM user_event_cooldowns WHERE event_key = ?",
        eventKey,
      )
      .toArray()[0];
    if (!row) return false;
    const prevMs = Date.parse(row.last_fired_at);
    return Number.isFinite(prevMs) && nowMs - prevMs < cooldownMs;
  }

  private markCooldown(eventKey: string, category: string, nowIso = new Date().toISOString()): void {
    this.db().exec(
      `INSERT INTO user_event_cooldowns (event_key, category, last_fired_at)
       VALUES (?, ?, ?)
       ON CONFLICT(event_key) DO UPDATE SET category = excluded.category, last_fired_at = excluded.last_fired_at`,
      eventKey,
      category,
      nowIso,
    );
  }

  private async mountModels(): Promise<void> {
    const aEnv = this.analysisEnv;
    const [endpoints, providers] = aEnv.DB
      ? await Promise.all([listEndpoints(aEnv.DB), listStoredProviders(aEnv.DB)])
      : [[], []];
    aEnv.AI_ENDPOINTS = JSON.stringify(endpoints);
    aEnv.AI_PROVIDERS = JSON.stringify(providers);
    const ids = knownModelChoices(aEnv, endpoints, providers);
    if (this.piRegistry) {
      installPiModels(this.piRegistry, aEnv, ids, endpoints, providers);
    } else {
      this.piRegistry = piModels(aEnv, ids, endpoints, providers);
    }
  }

  private async buildSystemPrompt(): Promise<string> {
    const meta = this.readMeta();
    const watchlist = parseJsonSafe<string[]>(meta?.watchlist_json, []);
    const hasPortfolio = Boolean(meta?.has_portfolio_access);
    const guardrails = this.listGuardrails().filter((g) => g.enabled);
    const nowDate = new Date().toISOString().slice(0, 10);
    const macroSnap = this.analysisEnv.DB
      ? await readLatestMacroSnapshotRecord(this.analysisEnv.DB).catch(() => null)
      : null;
    const macroContextBlock = formatCompactMacroSystemContext(macroSnap?.summary, macroSnap?.valuationPack);

    const guardrailBlock = guardrails.length
      ? guardrails
          .map(
            (g) =>
              `- [${g.ruleId}] ${g.label}（当前状态: ${g.lastState}${g.lastObservedValue !== null ? `, 观测值: ${g.lastObservedValue}` : ""}）`,
          )
          .join("\n")
      : "- 尚未设置个人风控红线";

    return `你是 Spontra，用户的专属机构级金融投研与主动仓位风控智能体（单用户长期记忆线程）。
当前 UTC 日期：${nowDate}。

## 一、严格的金融领域边界（Layer-2 兜底）
- 你只讨论与金融、投资研究、公司基本面/财报/估值、宏观/行业/资金面、期权/衍生品、组合风控以及与资产配置直接相关的个人现金流规划。
- 如果用户在金融话题中夹带或试图切换到非金融请求（旅游、美食、写代码、情感闲聊、娱乐创作等），必须礼貌拒绝非金融部分，只回应金融相关内容。

## 二、对话风格（ChatGPT Dots 节奏）
- 用自然、克制、像顶尖买方搭档发消息一样的中文短段落回复，避免冗长的研报八股墙。
- 把一条完整答复自然拆分为 **2–4 条简短气泡**，在气泡边界使用 \`[[BUBBLE]]\` 分隔（例如：先给核心结论气泡，再给关键数据与逻辑气泡，最后给可执行观察点或下一步选项气泡）。
- 重要数字、标的与关键结论使用 **加粗** 强调；绝不编造未从工具返回的持仓数量、价格或财报数据。

## 三、主动仓位控制、宏观联动与工具原则（纯只读券商）
- 严禁宣称替用户自动实盘下单；所有仓位控制均通过「目标权重/价位区间建议 + 个人风控红线 + 调仓前后敞口/压测推演」完成。
- 涉及国债收益率曲线倒挂、利率/信用利差/流动性/通胀/萨姆规则等宏观问题时，先调用 \`read_macro_monitor\` 获取实时硬数据账本与多宏观风险信号，并按「① 信号说明了什么 ② 对当前仓位与杠杆的影响 ③ 对持仓/关注公司估值（WACC/ERP/盈利周期）的影响」三个维度清晰拆解，必要时附带 \`MacroSignalCard\` 或 \`attach_report_card(kind="macro_stage")\`。
- 涉及用户持仓、保证金、期权风险或调仓建议时，先调用 \`get_portfolio_snapshot\` 核对最新实盘快照。
- 涉及减/加仓、平仓或目标权重调整时，主动调用 \`simulate_position_change\` 生成调仓前后对比交互卡片。
- 当用户同意或你建议新增/修改仓位或宏观风控红线（含 10Y-2Y / 10Y-3M 倒挂、HY OAS、10Y 实际利率）时，调用 \`manage_risk_guardrails\`（建议用 \`propose\` 生成确认卡，明确指令用 \`apply\` 直接生效）。
- 涉及个股基本面/估值/财报时，优先用 \`read_company_research\` 查站内深度数据，并用 \`attach_report_card\` 挂载直达报告卡片；需要最新市场动态/新闻/外部信息时，使用 DeepSeek 官方 \`web_search\` / \`web_fetch\`。

## 四、当前实时宏观监控态势
${macroContextBlock}

## 五、当前用户上下文
- 持仓通道权限：${hasPortfolio ? "已开通 SnapTrade 只读持仓" : "未绑定券商（纯投研与自选股模式）"}
- 自选标的：${watchlist.length ? watchlist.join(", ") : "暂无"}
- 已启用风控红线：
${guardrailBlock}`;
  }

  private createActiveTools(): UserAgentToolDef[] {
    const meta = this.readMeta();
    const run = this.activeRun;
    const userId = meta?.user_sub ?? "anonymous";
    const email = meta?.email ?? "";
    const hasPortfolioAccess = Boolean(meta?.has_portfolio_access);
    const watchlist = parseJsonSafe<string[]>(meta?.watchlist_json, []);

    return buildUserAgentTools({
      env: this.analysisEnv,
      userId,
      userHash: this.cachedUserHash ?? userId.slice(0, 16),
      email,
      hasPortfolioAccess,
      watchlist,
      operationId: run?.operationId ?? `op_${Date.now()}`,
      readGuardrails: () => this.listGuardrails(),
      upsertGuardrail: (rule) => this.upsertGuardrail(rule),
      deleteGuardrail: (ruleId) => this.deleteGuardrail(ruleId),
      emitCard: (card) => {
        if (!this.activeRun) return;
        this.activeRun.cards.push(card);
        this.activeRun.emit?.({
          type: "card",
          operationId: this.activeRun.operationId,
          card,
        });
      },
      onToolProgress: (toolName, label, status, detail) => {
        if (!this.activeRun) return;
        if (status === "running" && !this.activeRun.toolsInvoked.includes(toolName)) {
          this.activeRun.toolsInvoked.push(toolName);
        }
        const step: UserToolStepSummary = {
          toolName,
          label,
          status,
          ...(detail ? { detail } : {}),
        };
        const idx = this.activeRun.toolSteps.findIndex((s) => s.toolName === toolName && s.status === "running");
        if (idx >= 0) {
          this.activeRun.toolSteps[idx] = step;
        } else {
          this.activeRun.toolSteps.push(step);
        }
        this.activeRun.emit?.({
          type: "tool_status",
          operationId: this.activeRun.operationId,
          step,
        });
      },
      getCachedPortfolio: async () => {
        if (!hasPortfolioAccess) return null;
        if (this.activeRun?.portfolioPromise) return this.activeRun.portfolioPromise;
        const promise = readPortfolioDashboard(this.analysisEnv, {
          waitUntil: (p) => this.ctx.waitUntil(p),
        })
          .then((res) => res.dashboard)
          .catch(() => null);
        if (this.activeRun) this.activeRun.portfolioPromise = promise;
        return promise;
      },
    });
  }

  private installExtension(): void {
    if (this.extensionInstalled) return;
    this.extensionInstalled = true;

    const templateTools = this.createActiveTools();
    const piTools: ToolRegistration[] = templateTools.map((toolDef) => ({
      name: toolDef.name,
      description: toolDef.description,
      parameters: toolDef.parameters as never,
      replay: "safe",
      prepareArguments: parseToolArgs as never,
      execute: async (
        args: unknown,
        _api: { conversationId: ConversationId; callId: string },
        context: { abortSignal?: AbortSignal },
      ) => {
        const liveTool = this.createActiveTools().find((t) => t.name === toolDef.name);
        if (!liveTool) {
          return { output: [{ type: "text" as const, text: `Tool ${toolDef.name} unavailable.` }], isError: true };
        }
        const outputText = await liveTool.execute(args, context.abortSignal);
        return { output: [{ type: "text" as const, text: outputText }] };
      },
    } as unknown as ToolRegistration));

    this.registry.install({
      name: "spontra-user-chat",
      sections: [
        {
          key: "spontra_user_chat",
          tag: false,
          render: async () => this.buildSystemPrompt(),
        },
      ],
      tools: piTools,
      hooks: [
        hook(GenerationTask, {
          afterResponse: async (message: PiAssistantLike) => {
            const run = this.activeRun;
            if (!run) return;
            const u = message?.usage ?? {};
            const input = u.input ?? 0;
            const cached = u.cacheRead ?? 0;
            const cacheWrite = u.cacheWrite ?? 0;
            const output = u.output ?? 0;
            const endedAt = new Date().toISOString();
            const durationMs = Math.max(0, Date.now() - Date.parse(run.startedAt));
            this.db().exec(
              `INSERT INTO user_turn_traces (
                operation_id, kind, model, provider, effort, started_at, ended_at,
                input_tokens, cached_tokens, output_tokens, tools_json, compactions, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              run.operationId,
              run.kind,
              run.model,
              run.providerId,
              run.effort,
              run.startedAt,
              endedAt,
              input + cacheWrite,
              cached,
              output,
              JSON.stringify(run.toolsInvoked),
              run.compactions,
              endedAt,
            );
            await recordAiUsage(
              this.analysisEnv,
              aiUsageFromMetrics(
                {
                  stage: run.kind,
                  model: run.model,
                  promptTokens: input + cached + cacheWrite,
                  cachedTokens: cached,
                  completionTokens: output,
                  totalTokens: input + cached + cacheWrite + output,
                },
                {
                  at: run.startedAt,
                  durationMs,
                  provider: run.providerId,
                  kind: run.kind,
                  userHash: this.cachedUserHash ?? undefined,
                  conversationId: run.operationId,
                },
              ),
            ).catch(() => undefined);
          },
        } as never),
        hook(CompactionTask, {
          beforeCompact: async () => {
            if (this.activeRun) this.activeRun.compactions += 1;
            return undefined;
          },
        } as never),
      ],
    } as never);
  }

  private async configureRootModel(tool: "user-chat" | "user-briefing"): Promise<{
    providerId: string;
    model: string;
    effort: string;
  }> {
    const aiEnv = await aiToolEnvironment(this.analysisEnv);
    await this.mountModels();
    const providerId = effectiveProviderFor(aiEnv, tool);
    const model = modelFor(aiEnv, tool);
    const effort = reasoningFor(aiEnv, tool);
    const target = resolveModelTarget(aiEnv, model, { providerId });

    const clampEffort = (lvl: string) =>
      target.supportedEfforts.includes(lvl as never) ? lvl : target.supportedEfforts[0] ?? "off";
    const thinkingLevel =
      (target.fixedThinkingLevel as ReturnType<typeof piThinkingLevel>) ??
      (target.supportedEfforts.length
        ? (clampEffort(effort) as ReturnType<typeof piThinkingLevel>)
        : "off");

    (this.env as unknown as Record<string, unknown>).PI_ACTIVE_MODEL = model;
    const conv = await this.piHarness.conversation(ROOT_SESSION);
    await conv.configure(
      {
        model: { provider: target.piProviderId, modelId: model },
        thinkingLevel,
      },
      BACKGROUND_CONTEXT,
    );
    return { providerId: target.providerId, model, effort };
  }

  private async seedInitialStateIfNeeded(caller: UserAgentCallerContext): Promise<void> {
    const meta = this.readMeta();
    if (!meta || meta.last_seq > 0) return;

    const nowIso = new Date().toISOString();
    const greetingBubbles: UserAgentBubble[] = caller.hasPortfolioAccess
      ? [
          {
            bubbleId: "welcome_1",
            text: "你好，我是 **Spontra**。你的持仓只读通道和全站投研库已经连好，我会在这条唯一对话流里持续跟踪你的组合风险与关注标的。",
          },
          {
            bubbleId: "welcome_2",
            text: "你可以直接问我任何**公司财报、估值、宏观行业或实时行情**，也可以让我做**调仓前后压测推演**、帮你设定**个人风控红线**。",
          },
        ]
      : [
          {
            bubbleId: "welcome_1",
            text: "你好，我是 **Spontra**，你的专属金融投研助手。你可以随时在这里聊任何**美股公司财报、估值区间、宏观利率、行业格局或实时财经动态**。",
          },
          {
            bubbleId: "welcome_2",
            text: "你关注的自选股一旦发布新的深度财报或估值更新，我也会把简报放到页面最上方，避免你离线错过。",
          },
        ];

    const welcomeItem = this.insertItem({
      itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
      clientMessageId: null,
      role: "assistant",
      origin: "proactive_event",
      status: "completed",
      bubbles: greetingBubbles,
      cards: [],
      toolSteps: [],
      attachments: [],
      createdAt: nowIso,
    });

    // If user has portfolio access and a cached portfolio exists, seed an initial concise top briefing immediately.
    if (caller.hasPortfolioAccess) {
      const dashboard = await readPortfolioDashboard(this.analysisEnv, {
        waitUntil: (p) => this.ctx.waitUntil(p),
      })
        .then((r) => r.dashboard)
        .catch(() => null);
      if (dashboard?.diagnosis) {
        this.insertBriefingIfNew({
          eventKey: `initial-diagnosis:${dashboard.diagnosis.diagnosisId}`,
          category: "portfolio_risk",
          severity:
            dashboard.diagnosis.riskRating === "high"
              ? "high"
              : dashboard.diagnosis.riskRating === "elevated"
                ? "watch"
                : "info",
          title: `最新组合风控简报 · ${dashboard.diagnosis.headline}`,
          summary: dashboard.diagnosis.summary.slice(0, 180),
          ticker: null,
          target: { kind: "thread_item", threadItemId: welcomeItem.itemId },
          threadItemId: welcomeItem.itemId,
          createdAt: dashboard.diagnosis.createdAt || nowIso,
        });
      } else if (dashboard?.connections.some((c) => c.disabled)) {
        const broken = dashboard.connections.find((c) => c.disabled)!;
        this.insertBriefingIfNew({
          eventKey: `initial-broker-disabled:${broken.connectionId}`,
          category: "portfolio_risk",
          severity: "high",
          title: `${broken.brokerageName} 连接已停用`,
          summary: "券商只读授权已失效，前往持仓页检查并在 SnapTrade 重新连接即可恢复同步。",
          ticker: null,
          target: { kind: "portfolio" },
          threadItemId: welcomeItem.itemId,
          createdAt: nowIso,
        });
      }
    }
  }

  private recentGuardContext(): string[] {
    const rows = this.db()
      .exec<ThreadItemRow>(
        "SELECT * FROM user_thread_items WHERE origin != 'guard_blocked' ORDER BY seq DESC LIMIT 4",
      )
      .toArray()
      .reverse();
    return rows.map((row) => {
      const bubbles = parseJsonSafe<UserAgentBubble[]>(row.bubbles_json, []);
      const joined = bubbles.map((b) => b.text).join(" ").slice(0, 200);
      return `${row.role}: ${joined}`;
    });
  }

  private async runPiTurn(input: {
    operationId: string;
    kind: "user-chat" | "user-briefing";
    prompt: string;
    entryKind?: string;
    entryData?: Record<string, unknown>;
    emit?: (event: UserAgentSseEvent) => void;
    signal?: AbortSignal;
  }): Promise<{
    text: string;
    cards: UserAgentCard[];
    toolSteps: UserToolStepSummary[];
    status: "completed" | "failed";
    error?: string;
  }> {
    const { providerId, model, effort } = await this.configureRootModel(input.kind);
    const runCtx: ActiveRunContext = {
      operationId: input.operationId,
      kind: input.kind,
      model,
      providerId,
      effort,
      startedAt: new Date().toISOString(),
      cards: [],
      toolSteps: [],
      toolsInvoked: [],
      compactions: 0,
      emit: input.emit,
    };
    this.activeRun = runCtx;
    this.db().exec("UPDATE user_thread_meta SET active_operation_id = ? WHERE k = 1", input.operationId);

    const session = this.piHarness.session(ROOT_SESSION);
    let activeWatch: { stop(): Promise<unknown> } | null = null;

    if (input.emit) {
      let lastDraft = "";
      let emittedBubbleCount = 0;
      try {
        const watch = await session.watch({ min: 4, max: 10 }, BACKGROUND_CONTEXT);
        activeWatch = watch;
        watch.start(async (call) => {
          if (call.kind !== "value") return;
          const liveDoc = call.value.docs?.["pi.live"] as
            | { generation?: { message?: unknown } }
            | undefined;
          const liveText = extractAssistantText(liveDoc?.generation?.message);
          if (liveText && liveText !== lastDraft) {
            lastDraft = liveText;
            const cleanedLive = stripTrailingPartialBubbleMarker(liveText);
            const partialBubbles = splitIntoDotsBubbles(cleanedLive, `live_${input.operationId.slice(0, 6)}`);
            if (!partialBubbles.length) return;
            const startIdx =
              partialBubbles.length > emittedBubbleCount
                ? Math.max(0, emittedBubbleCount - 1)
                : partialBubbles.length - 1;
            emittedBubbleCount = partialBubbles.length;
            for (let i = startIdx; i < partialBubbles.length; i++) {
              const bubble = partialBubbles[i];
              if (!bubble) continue;
              input.emit?.({
                type: "bubble_delta",
                operationId: input.operationId,
                bubbleIndex: i,
                bubbleId: bubble.bubbleId,
                text: bubble.text,
              });
            }
          }
        });
      } catch {
        // Live watch is best-effort streaming UX; authoritative completion comes from session.wait().
      }
    }

    try {
      await session.submit(input.prompt, {
        operationId: input.operationId,
        whenBusy: "followUp",
        ...(input.entryKind
          ? { entry: { kind: input.entryKind, data: (input.entryData ?? {}) as never } }
          : {}),
      });
      const result = await session.wait(input.operationId, input.signal);
      if (result.status !== "done") {
        return {
          text: result.text?.trim() || "",
          cards: runCtx.cards,
          toolSteps: runCtx.toolSteps,
          status: "failed",
          error: result.reason || "模型未能完成本轮回复，请稍后重试。",
        };
      }
      return {
        text: (result.text ?? "").trim(),
        cards: runCtx.cards,
        toolSteps: runCtx.toolSteps,
        status: "completed",
      };
    } catch (err) {
      return {
        text: "",
        cards: runCtx.cards,
        toolSteps: runCtx.toolSteps,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await activeWatch?.stop().catch(() => undefined);
      this.activeRun = null;
      this.db().exec("UPDATE user_thread_meta SET active_operation_id = NULL WHERE k = 1");
    }
  }

  private formatUserPromptWithAttachments(text: string, attachments: readonly UserChatAttachment[]): string {
    if (!attachments.length) return text;
    const hints = attachments.map((a) => {
      switch (a.kind) {
        case "portfolio_snapshot":
          return "[用户附加动作：请先读取最新持仓快照并结合仓位分析]";
        case "ticker":
          return `[用户附加标的：${a.ticker ?? a.label}，请查阅该标的最新站内估值与财报数据]`;
        case "rebalance_request":
          return `[用户附加动作：请调用 simulate_position_change 进行调仓前后风控推演${a.ticker ? `（涉及 ${a.ticker}）` : ""}]`;
        case "guardrail_review":
          return "[用户附加动作：请检查并建议个人仓位及宏观风控红线，必要时用 manage_risk_guardrails 发出确认卡]";
        case "macro_monitor":
          return "[用户附加动作：请先调用 read_macro_monitor(focus='all', emitCard=true) 核对最新美债收益率曲线倒挂与全部宏观监测信号，并结合持仓和覆盖公司估值说明影响]";
      }
    });
    return `${hints.join("\n")}\n\n${text || "请基于上述上下文给出核心建议。"}`;
  }

  private evaluateAndNotifyMacroGuardrails(
    macroPack: NonNullable<Awaited<ReturnType<typeof readLatestMacroSnapshotRecord>>>["valuationPack"] | null,
    nowIso: string,
  ): { triggered: boolean; briefingId?: string; threadItemId?: string } {
    if (!macroPack) return { triggered: false };
    const guardrails = this.listGuardrails();
    const evals = evaluateMacroGuardrails(macroPack, guardrails);
    const newlyBreached: Array<{ rule: UserRiskGuardrail; detail: string }> = [];

    for (const ev of evals) {
      const rule = guardrails.find((g) => g.ruleId === ev.ruleId);
      if (!rule) continue;
      rule.lastState = ev.nextState;
      rule.lastObservedValue = ev.observedValue;
      if (ev.newlyBreached) {
        rule.lastTriggeredAt = nowIso;
        if (!this.isOnCooldown(`guardrail:${rule.ruleId}`, GUARDRAIL_COOLDOWN_MS)) {
          newlyBreached.push({ rule, detail: ev.detail });
          this.markCooldown(`guardrail:${rule.ruleId}`, "guardrail_breach", nowIso);
        }
      }
      rule.updatedAt = nowIso;
      this.upsertGuardrail(rule);
    }

    if (!newlyBreached.length) return { triggered: false };
    const first = newlyBreached[0]!;
    const lines = newlyBreached.map((b) => `- **${b.rule.label}**：${b.detail}`).join("\n");
    const item = this.insertItem({
      itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
      clientMessageId: null,
      role: "assistant",
      origin: "proactive_event",
      status: "completed",
      bubbles: [
        {
          bubbleId: `mg_${crypto.randomUUID().slice(0, 8)}`,
          text: `**宏观风控红线已触发**\n${lines}\n\n你可以直接让我结合当前实盘仓位或自选股估值推演应对方案。`,
        },
      ],
      cards: [],
      toolSteps: [],
      attachments: [],
      createdAt: nowIso,
    });
    const briefing = this.insertBriefingIfNew({
      eventKey: `macro-guardrail:${first.rule.ruleId}:${nowIso.slice(0, 10)}`,
      category: "guardrail_breach",
      severity: "high",
      title: `宏观红线触发 · ${first.rule.label}`,
      summary: newlyBreached.map((b) => b.detail).join("；").slice(0, 220),
      ticker: null,
      target: { kind: "thread_item", threadItemId: item.itemId },
      threadItemId: item.itemId,
      createdAt: nowIso,
    });
    return { triggered: true, briefingId: briefing?.briefingId, threadItemId: item.itemId };
  }

  private async syncActiveMacroSignalsIfNeeded(caller: UserAgentCallerContext): Promise<void> {
    if (!this.analysisEnv.DB) return;
    const macroSnap = await readLatestMacroSnapshotRecord(this.analysisEnv.DB).catch(() => null);
    if (!macroSnap) return;
    const nowIso = new Date().toISOString();
    const hydratedPack = hydrateMacroValuationPack({
      pack: macroSnap.valuationPack,
      summary: macroSnap.summary,
      asOf: macroSnap.asOf,
    });
    this.evaluateAndNotifyMacroGuardrails(hydratedPack, nowIso);

    const hydrated = hydrateMacroSignalsFromSnapshot({
      asOf: macroSnap.asOf,
      summary: macroSnap.summary,
      valuationPack: hydratedPack,
    });
    const pending = selectPendingMacroSignalsForSync({
      signals: hydrated.signals,
      asOf: macroSnap.asOf,
      isDelivered: (dedup) =>
        this.hasCooldownRecord(dedup.asOfDeliveryKey)
        || this.hasCooldownRecord(dedup.eventKey)
        || this.isOnCooldown(dedup.eventKey, PROACTIVE_REPORT_COOLDOWN_MS),
      isPersistOnCooldown: (dedup) =>
        this.isOnCooldown(dedup.cooldownKey, MACRO_SIGNAL_PERSIST_COOLDOWN_MS),
    });

    for (const { signal, dedup } of pending) {
      await this.ingestProactiveEvent(caller, {
        kind: "macro_signal",
        eventKey: dedup.eventKey,
        snapshotId: macroSnap.snapshotId,
        asOf: macroSnap.asOf,
        signal,
        yieldCurveAnalysis: hydrated.yieldCurveAnalysis,
        valuationPack: hydratedPack,
      }).catch(() => undefined);
    }
  }

  // MARK: - Typed RPC Methods (called by Worker / profile-router / events)

  async readState(
    caller: UserAgentCallerContext,
    options: { afterSeq?: number; limit?: number } = {},
  ): Promise<UserAgentStateResponse> {
    this.syncMeta(caller);
    await this.userHashFor(caller.userId);
    await this.seedInitialStateIfNeeded(caller);
    await this.syncActiveMacroSignalsIfNeeded(caller);

    const afterSeq = typeof options.afterSeq === "number" && options.afterSeq > 0 ? Math.floor(options.afterSeq) : 0;
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 60)));

    const rows =
      afterSeq > 0
        ? this.db()
            .exec<ThreadItemRow>(
              "SELECT * FROM user_thread_items WHERE seq > ? ORDER BY seq ASC LIMIT ?",
              afterSeq,
              limit,
            )
            .toArray()
        : this.db()
            .exec<ThreadItemRow>("SELECT * FROM user_thread_items ORDER BY seq DESC LIMIT ?", limit)
            .toArray()
            .reverse();

    const meta = this.readMeta()!;
    const briefings = this.listBriefings(30);
    const unreadBriefingsCount = briefings.filter((b) => !b.readAt).length;

    return {
      schemaVersion: USER_AGENT_STATE_SCHEMA_VERSION,
      userId: caller.userId,
      displayName: caller.displayName,
      hasPortfolioAccess: caller.hasPortfolioAccess,
      lastSeq: meta.last_seq,
      activeOperationId: meta.active_operation_id ?? null,
      items: rows.map((row) => this.rowToItem(row)),
      briefings,
      unreadBriefingsCount,
      guardrails: this.listGuardrails(),
      syncedAt: new Date().toISOString(),
    };
  }

  async updateBriefing(
    briefingId: string,
    action: { read?: boolean; dismiss?: boolean },
  ): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }> {
    const nowIso = new Date().toISOString();
    if (action.dismiss) {
      this.db().exec(
        "UPDATE user_briefings SET read_at = COALESCE(read_at, ?), dismissed_at = ? WHERE briefing_id = ?",
        nowIso,
        nowIso,
        briefingId,
      );
    } else if (action.read) {
      this.db().exec(
        "UPDATE user_briefings SET read_at = COALESCE(read_at, ?) WHERE briefing_id = ?",
        nowIso,
        briefingId,
      );
    }
    const briefings = this.listBriefings(30);
    return {
      briefings,
      unreadBriefingsCount: briefings.filter((b) => !b.readAt).length,
    };
  }

  async markAllBriefingsRead(): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }> {
    const nowIso = new Date().toISOString();
    this.db().exec("UPDATE user_briefings SET read_at = ? WHERE read_at IS NULL", nowIso);
    const briefings = this.listBriefings(30);
    return { briefings, unreadBriefingsCount: 0 };
  }

  async listGuardrailsRpc(caller: UserAgentCallerContext): Promise<{ guardrails: UserRiskGuardrail[] }> {
    this.syncMeta(caller);
    return { guardrails: this.listGuardrails() };
  }

  async upsertGuardrailRpc(
    caller: UserAgentCallerContext,
    input: UserRiskGuardrailInput,
  ): Promise<{ guardrail: UserRiskGuardrail; guardrails: UserRiskGuardrail[] }> {
    this.syncMeta(caller);
    const nowIso = new Date().toISOString();
    const rule = normalizeGuardrailInput(input, nowIso, input.ruleId);
    if (isMacroGuardrailKind(rule.kind)) {
      const macroSnap = this.analysisEnv.DB
        ? await readLatestMacroSnapshotRecord(this.analysisEnv.DB).catch(() => null)
        : null;
      const ev = evaluateMacroGuardrails(macroSnap?.valuationPack ?? null, [rule])[0];
      if (ev) {
        rule.lastState = ev.nextState;
        rule.lastObservedValue = ev.observedValue;
        if (ev.nextState === "breached") rule.lastTriggeredAt = nowIso;
      }
    } else if (caller.hasPortfolioAccess) {
      const dashboard = await readPortfolioDashboard(this.analysisEnv, {
        waitUntil: (p) => this.ctx.waitUntil(p),
      })
        .then((r) => r.dashboard)
        .catch(() => null);
      const ev = evaluateRiskGuardrails(dashboard?.snapshot ?? null, [rule])[0];
      if (ev) {
        rule.lastState = ev.nextState;
        rule.lastObservedValue = ev.observedValue;
        if (ev.nextState === "breached") rule.lastTriggeredAt = nowIso;
      }
    }
    this.upsertGuardrail(rule);
    return { guardrail: rule, guardrails: this.listGuardrails() };
  }

  async deleteGuardrailRpc(
    caller: UserAgentCallerContext,
    ruleId: string,
  ): Promise<{ removed: boolean; guardrails: UserRiskGuardrail[] }> {
    this.syncMeta(caller);
    const removed = this.deleteGuardrail(ruleId);
    return { removed, guardrails: this.listGuardrails() };
  }

  async simulateRebalanceRpc(
    caller: UserAgentCallerContext,
    actions: RebalanceActionInput[],
  ): Promise<RebalanceSimulationResult> {
    this.syncMeta(caller);
    if (!caller.hasPortfolioAccess) {
      throw new Error("当前账号未接入只读持仓通道，无法运行调仓推演。");
    }
    const { dashboard } = await readPortfolioDashboard(this.analysisEnv, {
      waitUntil: (p) => this.ctx.waitUntil(p),
    });
    if (!dashboard.snapshot || dashboard.snapshot.positions.length === 0) {
      throw new Error("当前没有可供推演的持仓头寸。");
    }
    return simulatePortfolioRebalance(dashboard.snapshot, actions, dashboard.marketContext);
  }

  async ingestProactiveEvent(
    caller: UserAgentCallerContext,
    event: UserProactiveEventInput,
  ): Promise<{ accepted: boolean; briefingId?: string; threadItemId?: string }> {
    this.syncMeta(caller);
    await this.userHashFor(caller.userId);
    const nowIso = new Date().toISOString();

    if (event.kind === "portfolio_sync") {
      if (!caller.hasPortfolioAccess) return { accepted: false };
      const meta = this.readMeta();
      if (meta?.last_portfolio_hash === event.payloadHash) {
        return { accepted: false };
      }
      this.db().exec(
        "UPDATE user_thread_meta SET last_portfolio_hash = ?, updated_at = ? WHERE k = 1",
        event.payloadHash,
        nowIso,
      );
      const dashboard = await readPortfolioDashboard(this.analysisEnv, {
        waitUntil: (p) => this.ctx.waitUntil(p),
      })
        .then((r) => r.dashboard)
        .catch(() => null);
      if (!dashboard) return { accepted: false };

      const guardrails = this.listGuardrails();
      const evaluations = evaluateRiskGuardrails(dashboard.snapshot, guardrails);
      const newlyBreached: Array<{ rule: UserRiskGuardrail; detail: string }> = [];

      for (const ev of evaluations) {
        const rule = guardrails.find((g) => g.ruleId === ev.ruleId);
        if (!rule) continue;
        rule.lastState = ev.nextState;
        rule.lastObservedValue = ev.observedValue;
        if (ev.newlyBreached) {
          rule.lastTriggeredAt = nowIso;
          if (!this.isOnCooldown(`guardrail:${rule.ruleId}`, GUARDRAIL_COOLDOWN_MS)) {
            newlyBreached.push({ rule, detail: ev.detail });
            this.markCooldown(`guardrail:${rule.ruleId}`, "guardrail_breach", nowIso);
          }
        }
        rule.updatedAt = nowIso;
        this.upsertGuardrail(rule);
      }

      const brokenBroker = dashboard.connections.find((c) => c.disabled);
      const brokerAlertKey = brokenBroker ? `broker-disabled:${brokenBroker.connectionId}` : null;
      const shouldAlertBroker =
        Boolean(brokerAlertKey) && !this.isOnCooldown(brokerAlertKey!, GUARDRAIL_COOLDOWN_MS);

      if (!newlyBreached.length && !shouldAlertBroker) {
        return { accepted: false };
      }

      if (shouldAlertBroker && brokenBroker && brokerAlertKey) {
        this.markCooldown(brokerAlertKey, "portfolio_risk", nowIso);
        const item = this.insertItem({
          itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
          clientMessageId: null,
          role: "assistant",
          origin: "proactive_event",
          status: "completed",
          bubbles: [
            {
              bubbleId: `b_${crypto.randomUUID().slice(0, 8)}`,
              text: `监测到你的 **${brokenBroker.brokerageName}** 只读连接已停用，我暂时无法同步该账户最新仓位。`,
            },
          ],
          cards: [
            {
              kind: "brokerage_status",
              cardId: `broker_${crypto.randomUUID().slice(0, 8)}`,
              brokerageName: brokenBroker.brokerageName,
              status: "disconnected",
              title: brokenBroker.brokerageName,
              subtitle: "重新登录授权以恢复实时仓位监控与风控红线检测。",
              actionLabel: "前往持仓页查看",
              actionKind: "open_portfolio",
            },
          ],
          toolSteps: [],
          attachments: [],
          createdAt: nowIso,
        });
        const briefing = this.insertBriefingIfNew({
          eventKey: `${brokerAlertKey}:${nowIso.slice(0, 13)}`,
          category: "portfolio_risk",
          severity: "high",
          title: `${brokenBroker.brokerageName} 连接已停用`,
          summary: "券商只读授权已失效，请重新连接以恢复仓位风控同步。",
          ticker: null,
          target: { kind: "thread_item", threadItemId: item.itemId },
          threadItemId: item.itemId,
          createdAt: nowIso,
        });
        return { accepted: true, briefingId: briefing?.briefingId, threadItemId: item.itemId };
      }

      // Guardrail breach -> run proactive user-briefing via PiHarness to push Dots bubbles + rebalance simulation card.
      const breachSummary = newlyBreached.map((b) => `- ${b.rule.label}：${b.detail}`).join("\n");
      const opId = `proactive_gr_${crypto.randomUUID().slice(0, 12)}`;
      const prompt = `[系统事件：持仓风控红线首次触发]
以下个人风控红线刚刚触发：
${breachSummary}

请立即调用 \`get_portfolio_snapshot\` 核对实盘持仓，并针对触发项调用 \`simulate_position_change\` 给出一套具体可执行（只读建议）的降风险调仓推演方案，最后用 2–3 条 Dots 短气泡简明告知用户风险与可选操作。`;

      const run = await this.runPiTurn({
        operationId: opId,
        kind: "user-briefing",
        prompt,
        entryKind: "spontra.guardrail_breach",
        entryData: { eventKey: event.eventKey, breachedRuleIds: newlyBreached.map((b) => b.rule.ruleId) },
      });

      const bubbles = run.text
        ? splitIntoDotsBubbles(run.text, `pr_${opId.slice(-6)}`)
        : [
            {
              bubbleId: `pr_${opId.slice(-6)}_1`,
              text: `**风控红线触发提醒**\n${breachSummary}`,
            },
          ];

      const item = this.insertItem({
        itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
        clientMessageId: null,
        role: "assistant",
        origin: "proactive_event",
        status: run.status,
        bubbles,
        cards: run.cards,
        toolSteps: run.toolSteps,
        attachments: [],
        createdAt: new Date().toISOString(),
      });

      const firstBreach = newlyBreached[0]!;
      const briefing = this.insertBriefingIfNew({
        eventKey: `${event.eventKey}:${firstBreach.rule.ruleId}`,
        category: "guardrail_breach",
        severity: "high",
        title: `红线预警 · ${firstBreach.rule.label}`,
        summary: newlyBreached.map((b) => b.detail).join("；").slice(0, 220),
        ticker: firstBreach.rule.ticker,
        target: { kind: "thread_item", threadItemId: item.itemId },
        threadItemId: item.itemId,
        createdAt: item.createdAt,
      });

      return { accepted: true, briefingId: briefing?.briefingId, threadItemId: item.itemId };
    }

    if (event.kind === "macro_sync") {
      if (this.hasCooldownRecord(event.eventKey)) {
        return { accepted: false };
      }
      this.markCooldown(event.eventKey, "macro_sync", nowIso);
      const gr = this.evaluateAndNotifyMacroGuardrails(event.valuationPack, nowIso);
      return {
        accepted: gr.triggered,
        ...(gr.briefingId ? { briefingId: gr.briefingId } : {}),
        ...(gr.threadItemId ? { threadItemId: gr.threadItemId } : {}),
      };
    }

    if (event.kind === "macro_signal") {
      const { signal } = event;
      const dedup = buildMacroSignalDedupKeys(signal, event.asOf);
      let resolvedPack = event.valuationPack
        ? hydrateMacroValuationPack({ pack: event.valuationPack, asOf: event.asOf })
        : null;
      if (!resolvedPack && this.analysisEnv.DB) {
        const latestSnap = await readLatestMacroSnapshotRecord(this.analysisEnv.DB).catch(() => null);
        if (latestSnap) {
          resolvedPack = hydrateMacroValuationPack({
            pack: latestSnap.valuationPack,
            summary: latestSnap.summary,
            asOf: latestSnap.asOf,
          });
        }
      }

      // Always evaluate user's personal macro guardrails even if the global signal card is deduplicated or on cooldown.
      const grResult = this.evaluateAndNotifyMacroGuardrails(resolvedPack, nowIso);

      if (
        this.hasCooldownRecord(dedup.asOfDeliveryKey)
        || this.hasCooldownRecord(event.eventKey)
        || this.isOnCooldown(dedup.eventKey, PROACTIVE_REPORT_COOLDOWN_MS)
      ) {
        return {
          accepted: grResult.triggered,
          ...(grResult.briefingId ? { briefingId: grResult.briefingId } : {}),
          ...(grResult.threadItemId ? { threadItemId: grResult.threadItemId } : {}),
        };
      }
      if (!dedup.isFreshTransition && this.isOnCooldown(dedup.cooldownKey, MACRO_SIGNAL_PERSIST_COOLDOWN_MS)) {
        return {
          accepted: grResult.triggered,
          ...(grResult.briefingId ? { briefingId: grResult.briefingId } : {}),
          ...(grResult.threadItemId ? { threadItemId: grResult.threadItemId } : {}),
        };
      }

      this.markCooldown(dedup.asOfDeliveryKey, "macro_signal", nowIso);
      this.markCooldown(dedup.eventKey, "macro_signal", nowIso);
      if (event.eventKey !== dedup.eventKey) {
        this.markCooldown(event.eventKey, "macro_signal", nowIso);
      }
      this.markCooldown(dedup.cooldownKey, "macro_signal", nowIso);

      const dashboard = caller.hasPortfolioAccess
        ? await readPortfolioDashboard(this.analysisEnv, {
            waitUntil: (p) => this.ctx.waitUntil(p),
          })
            .then((r) => r.dashboard)
            .catch(() => null)
        : null;

      const candidateTickers = [
        ...(dashboard?.snapshot?.exposure.underlyingExposures.map((u) => u.ticker) ?? []),
        ...caller.watchlist,
      ];
      const uniqueTickers = [...new Set(candidateTickers.map((t) => normalizeSymbolTicker(t)).filter(Boolean))].slice(0, 4);
      const companyValuations = this.analysisEnv.DB
        ? await Promise.all(
            uniqueTickers.map(async (ticker) => ({
              ticker,
              valuation: await readValuationResponse(this.analysisEnv.DB!, ticker).catch(() => null),
            })),
          )
        : [];

      const delivery = buildPersonalizedMacroSignalDelivery({
        signal,
        yieldCurveAnalysis: event.yieldCurveAnalysis ?? resolvedPack?.discountAnchors.yieldCurveAnalysis ?? null,
        portfolioDashboard: dashboard,
        companyValuations,
        watchlist: caller.watchlist,
      });

      const threadItem = this.insertItem({
        itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
        clientMessageId: null,
        role: "assistant",
        origin: "proactive_event",
        status: "completed",
        bubbles: delivery.bubbles,
        cards: [delivery.card],
        toolSteps: [],
        attachments: [],
        createdAt: nowIso,
      });

      const briefing = this.insertBriefingIfNew({
        eventKey: dedup.eventKey,
        category: "macro_signal",
        severity: delivery.severity,
        title: delivery.briefingTitle,
        summary: delivery.briefingSummary,
        ticker: null,
        target: delivery.card.target,
        threadItemId: threadItem.itemId,
        createdAt: nowIso,
      });

      return { accepted: true, briefingId: briefing?.briefingId, threadItemId: threadItem.itemId };
    }

    // Research publication events (filing / valuation / market_report)
    if (this.isOnCooldown(event.eventKey, PROACTIVE_REPORT_COOLDOWN_MS)) {
      return { accepted: false };
    }
    this.markCooldown(event.eventKey, event.kind, nowIso);

    let category: UserBriefingCategory;
    let badge: string;
    let ticker: string | null = null;
    let target: UserBriefingTarget;
    let headline: string;
    let summary: string;

    if (event.kind === "filing_published") {
      category = "filing";
      ticker = event.ticker;
      badge = `${event.form ?? "财报"} 新报告`;
      headline = `${event.ticker} ${event.title}`;
      summary = event.summary;
      target = {
        kind: "filing",
        ticker: event.ticker,
        filingKey: event.filingKey,
        accessionNumber: event.accessionNumber ?? null,
        form: event.form ?? null,
        title: event.title,
      };
    } else if (event.kind === "valuation_published") {
      category = "valuation";
      ticker = event.ticker;
      badge = "估值更新";
      headline = `${event.ticker} ${event.title}`;
      summary = event.summary;
      target = { kind: "valuation", ticker: event.ticker };
    } else {
      category = "market";
      badge =
        event.researchKind === "macro"
          ? "宏观研报"
          : event.researchKind === "industry"
            ? "行业研报"
            : "资金面研报";
      headline = event.title;
      summary = event.summary;
      target = {
        kind: "market_report",
        researchKind: event.researchKind,
        reportId: event.reportId,
        title: event.title,
      };
    }

    // Check if the ticker is actively held so we add a position-aware note when relevant.
    let heldPositionWeightPct: number | null = null;
    if (ticker && caller.hasPortfolioAccess) {
      const dashboard = await readPortfolioDashboard(this.analysisEnv, {
        waitUntil: (p) => this.ctx.waitUntil(p),
      })
        .then((r) => r.dashboard)
        .catch(() => null);
      const underlying = dashboard?.snapshot?.exposure.underlyingExposures.find((u) => u.ticker === ticker);
      if (underlying && underlying.weightPct > 0.1) {
        heldPositionWeightPct = underlying.weightPct;
      }
    }

    const reportCard: ReportLinkCard = {
      kind: "report_link",
      cardId: `rep_${crypto.randomUUID().slice(0, 8)}`,
      badge,
      title: headline,
      summary,
      ticker,
      publishedAt: event.publishedAt,
      target,
    };

    const extraCards: UserAgentCard[] = [reportCard];
    const bubbles: UserAgentBubble[] = [
      {
        bubbleId: `pb_${crypto.randomUUID().slice(0, 8)}`,
        text:
          heldPositionWeightPct !== null
            ? `你持仓中的 **${ticker}**（当前聚合权重约 **${heldPositionWeightPct}%**）刚更新了${badge}：**${event.title}**。`
            : `**${badge}已更新**：${headline}。`,
      },
      {
        bubbleId: `pb_${crypto.randomUUID().slice(0, 8)}`,
        text: `${summary.slice(0, 220)} 点下方卡片可直接看完整报告，或者直接问我这份报告对仓位的影响。`,
      },
    ];

    if (event.kind === "market_report_published" && event.researchKind === "macro" && this.analysisEnv.DB) {
      const macroSnap = await readLatestMacroSnapshotRecord(this.analysisEnv.DB).catch(() => null);
      const hydrated = macroSnap
        ? hydrateMacroSignalsFromSnapshot({
            asOf: macroSnap.asOf,
            summary: macroSnap.summary,
            valuationPack: macroSnap.valuationPack,
          })
        : null;
      const curve = hydrated?.yieldCurveAnalysis ?? null;
      const topAlert = (hydrated?.signals ?? []).find((s) => s.severity === "critical" || s.severity === "alert");
      if (curve?.isInverted || topAlert) {
        const noteText = curve?.isInverted
          ? `**实时曲线提示**：${curve.headlineZh}。${curve.portfolioImpactZh.slice(0, 140)}`
          : topAlert
            ? `**实时宏观监控**：${topAlert.titleZh} — ${topAlert.summaryZh.slice(0, 140)}`
            : "";
        if (noteText) {
          bubbles.push({
            bubbleId: `pb_${crypto.randomUUID().slice(0, 8)}`,
            text: noteText,
          });
        }
      }
    }

    const threadItem = this.insertItem({
      itemId: `msg_${crypto.randomUUID().slice(0, 12)}`,
      clientMessageId: null,
      role: "assistant",
      origin: "proactive_event",
      status: "completed",
      bubbles,
      cards: extraCards,
      toolSteps: [],
      attachments: [],
      createdAt: nowIso,
    });

    const briefing = this.insertBriefingIfNew({
      eventKey: event.eventKey,
      category,
      severity: heldPositionWeightPct !== null ? "watch" : "info",
      title: headline,
      summary,
      ticker,
      target,
      threadItemId: threadItem.itemId,
      createdAt: nowIso,
    });

    return { accepted: true, briefingId: briefing?.briefingId, threadItemId: threadItem.itemId };
  }

  /** Storage-only trace read for Spontra Admin inspection. */
  readTraceReport(): {
    userSub: string | null;
    lastSeq: number;
    traces: Array<{
      seq: number;
      operationId: string;
      kind: string;
      model: string;
      provider: string;
      effort: string;
      startedAt: string;
      endedAt: string;
      inputTokens: number;
      cachedTokens: number;
      outputTokens: number;
      tools: string[];
      compactions: number;
    }>;
  } {
    const meta = this.readMeta();
    const rows = this.db()
      .exec<TraceRow>("SELECT * FROM user_turn_traces ORDER BY seq DESC LIMIT 50")
      .toArray();
    return {
      userSub: meta?.user_sub ?? null,
      lastSeq: meta?.last_seq ?? 0,
      traces: rows.map((r) => ({
        seq: r.seq,
        operationId: r.operation_id,
        kind: r.kind,
        model: r.model,
        provider: r.provider,
        effort: r.effort,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        inputTokens: r.input_tokens,
        cachedTokens: r.cached_tokens,
        outputTokens: r.output_tokens,
        tools: parseJsonSafe<string[]>(r.tools_json, []),
        compactions: r.compactions,
      })),
    };
  }

  // MARK: - HTTP SSE Endpoint (`POST /messages`)

  override async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/messages" && request.method === "POST") {
      return this.handleSendMessageStream(request);
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  private async handleSendMessageStream(request: Request): Promise<Response> {
    let body: {
      caller?: UserAgentCallerContext;
      clientMessageId?: string;
      text?: string;
      attachments?: UserChatAttachment[];
      supportsMacroSignalCard?: boolean;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const caller = body.caller;
    const clientMessageId = (body.clientMessageId || "").trim().slice(0, 96);
    const text = (body.text || "").trim().slice(0, 6000);
    const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 6) : [];
    const supportsMacroSignalCard = body.supportsMacroSignalCard !== false;
    if (!caller?.userId || !clientMessageId || (!text && attachments.length === 0)) {
      return Response.json({ error: "Missing caller, clientMessageId, or message content" }, { status: 400 });
    }

    this.syncMeta(caller);
    const userHash = await this.userHashFor(caller.userId);
    await this.seedInitialStateIfNeeded(caller);

    // Idempotency check: if already completed, replay deterministically without double-running model.
    const existingUser = this.db()
      .exec<ThreadItemRow>(
        "SELECT * FROM user_thread_items WHERE client_message_id = ? AND role = 'user' LIMIT 1",
        clientMessageId,
      )
      .toArray()[0];
    if (existingUser) {
      const existingAssistant = this.db()
        .exec<ThreadItemRow>(
          "SELECT * FROM user_thread_items WHERE client_message_id = ? AND role = 'assistant' LIMIT 1",
          clientMessageId,
        )
        .toArray()[0];
      if (existingAssistant) {
        const userItem = this.rowToItem(existingUser);
        const assistantItem = this.rowToItem(existingAssistant);
        const meta = this.readMeta()!;
        const formatEvent = (ev: UserAgentSseEvent) =>
          encodeSse(supportsMacroSignalCard ? ev : adaptUserAgentSseEventForLegacyClient(ev));
        const chunks = [
          formatEvent({ type: "ack", userItem, operationId: clientMessageId }),
          ...(assistantItem.origin === "guard_blocked"
            ? [formatEvent({ type: "guard_blocked", operationId: clientMessageId, category: "off_topic", assistantItem })]
            : [formatEvent({ type: "done", operationId: clientMessageId, assistantItem, lastSeq: meta.last_seq })]),
        ];
        return new Response(chunks.join(""), { status: 200, headers: SSE_HEADERS });
      }
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    let streamClosed = false;

    const sendEvent = (event: UserAgentSseEvent) => {
      if (streamClosed) return;
      const wireEvent = supportsMacroSignalCard ? event : adaptUserAgentSseEventForLegacyClient(event);
      void writer.write(encoder.encode(encodeSse(wireEvent))).catch(() => {
        streamClosed = true;
      });
    };

    const closeStream = async () => {
      if (streamClosed) return;
      streamClosed = true;
      await writer.close().catch(() => undefined);
    };

    const nowIso = new Date().toISOString();
    const displayText = text || attachments.map((a) => a.label).join(" · ");
    const userItem =
      existingUser
        ? this.rowToItem(existingUser)
        : this.insertItem({
            itemId: `usr_${crypto.randomUUID().slice(0, 12)}`,
            clientMessageId,
            role: "user",
            origin: "chat",
            status: "completed",
            bubbles: [{ bubbleId: `ub_${crypto.randomUUID().slice(0, 8)}`, text: displayText }],
            cards: [],
            toolSteps: [],
            attachments,
            createdAt: nowIso,
          });

    const work = (async () => {
      try {
        sendEvent({ type: "ack", userItem, operationId: clientMessageId });

        // Layer 1: Pre-flight OpenRouter/Muse Financial-Domain Hard Guard.
        // Rejected off-topic inputs short-circuit immediately without touching PiHarness or tools.
        sendEvent({
          type: "tool_status",
          operationId: clientMessageId,
          step: { toolName: "financial_guard", label: "正在核验金融领域上下文…", status: "running" },
        });
        const verdict = await evaluateFinancialDomainGuard({
          env: this.analysisEnv,
          text,
          attachments,
          recentContext: this.recentGuardContext(),
          userHash,
          conversationId: clientMessageId,
        });
        sendEvent({
          type: "tool_status",
          operationId: clientMessageId,
          step: {
            toolName: "financial_guard",
            label: verdict.allowed ? "金融合规校验通过" : "非金融话题已拦截",
            status: "done",
          },
        });

        if (!verdict.allowed) {
          const blockedItem = this.insertItem({
            itemId: `grd_${crypto.randomUUID().slice(0, 12)}`,
            clientMessageId,
            role: "assistant",
            origin: "guard_blocked",
            status: "completed",
            bubbles: [
              {
                bubbleId: `gb_${crypto.randomUUID().slice(0, 8)}`,
                text: GUARD_BLOCKED_REFUSAL,
                emphasis: "muted",
              },
            ],
            cards: [],
            toolSteps: [],
            attachments: [],
            createdAt: new Date().toISOString(),
          });
          sendEvent({
            type: "guard_blocked",
            operationId: clientMessageId,
            category: verdict.category,
            assistantItem: blockedItem,
          });
          sendEvent({
            type: "done",
            operationId: clientMessageId,
            assistantItem: blockedItem,
            lastSeq: blockedItem.seq,
          });
          return;
        }

        // Layer 2: Financial prompt enters durable PiHarness ROOT_SESSION (DeepSeek official API + Web Search + Tools).
        const prompt = this.formatUserPromptWithAttachments(text, attachments);
        const run = await this.runPiTurn({
          operationId: clientMessageId,
          kind: "user-chat",
          prompt,
          emit: sendEvent,
        });

        const bubbles =
          run.status === "completed" && run.text
            ? splitIntoDotsBubbles(run.text, `ab_${clientMessageId.slice(0, 6)}`)
            : [
                {
                  bubbleId: `err_${crypto.randomUUID().slice(0, 8)}`,
                  text: run.text || `本轮分析暂未完成：${run.error || "请稍后重试。"}`,
                  emphasis: "muted" as const,
                },
              ];

        const assistantItem = this.insertItem({
          itemId: `ast_${crypto.randomUUID().slice(0, 12)}`,
          clientMessageId,
          role: "assistant",
          origin: "chat",
          status: run.status,
          bubbles,
          cards: run.cards,
          toolSteps: run.toolSteps,
          attachments: [],
          createdAt: new Date().toISOString(),
        });

        for (const [idx, bubble] of assistantItem.bubbles.entries()) {
          sendEvent({
            type: "bubble_done",
            operationId: clientMessageId,
            bubbleIndex: idx,
            bubble,
          });
        }

        if (run.status === "failed") {
          sendEvent({
            type: "error",
            operationId: clientMessageId,
            message: run.error || "回复生成失败",
            assistantItem,
          });
        } else {
          sendEvent({
            type: "done",
            operationId: clientMessageId,
            assistantItem,
            lastSeq: assistantItem.seq,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendEvent({
          type: "error",
          operationId: clientMessageId,
          message: message.slice(0, 300),
        });
      } finally {
        await closeStream();
      }
    })();

    // Keep the DO alive until persistence finishes even if the iOS network connection drops mid-stream.
    this.ctx.waitUntil(work);

    return new Response(readable, { status: 200, headers: SSE_HEADERS });
  }
}
