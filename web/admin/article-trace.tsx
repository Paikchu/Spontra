import { useEffect, useMemo, useRef, useState } from "react";
import { Refresh as RefreshCw } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  ArticleTraceApiResponse,
  ArticleTraceDocument,
  ArticleTraceKind,
  TraceGuidanceEvent,
  TraceHarnessLimits,
  TracePromptContext,
  TraceStep,
} from "@/src/api/admin/types/article-trace-admin";
import { adminApi, AdminApiError } from "./admin-api";
import "./article-trace.css";

type Props = {
  kind: Extract<ArticleTraceKind, "filing-report" | "valuation" | "business-guide-doc" | "business-guide-overview" | "business-tree">;
  ticker: string;
  articleKey: string;
  version?: string | null;
  accession?: string | null;
  title?: string;
  embedded?: boolean;
  onUnauthorized?: () => void;
};

type FetchState =
  | { key: string; status: "loading" }
  | { key: string; status: "error"; message: string }
  | { key: string; status: "ready"; payload: ArticleTraceApiResponse };

type TimelineFilter = "all" | "interventions" | "thinking" | "errors";

const STATUS_META: Record<string, { label: string; tone: "ok" | "warn" | "error" | "neutral" }> = {
  published: { label: "已发布", tone: "ok" },
  "no-revision": { label: "核对无修订", tone: "ok" },
  failed: { label: "失败", tone: "error" },
  running: { label: "运行中", tone: "warn" },
};

const MODE_LABEL: Record<string, string> = {
  rewrite: "完整撰写",
  revise: "定向修订",
  evolve: "专题演进",
  resume: "断点续写",
  "no-revision": "无需修订",
  initial: "首次生成",
  refresh: "更新",
  repair: "修复重审",
  publish: "发布总览",
};

function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("zh-CN");
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(1)}%`;
}

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function extractPromptHeadings(prompt: string): string[] {
  const headings: string[] = [];
  for (const line of prompt.split("\n")) {
    const m = /^##+\s+(.+)$/.exec(line.trim());
    if (m?.[1]) headings.push(m[1].trim().slice(0, 40));
    if (headings.length >= 10) break;
  }
  return headings;
}

function parseOpeningPreview(opening: string): {
  formatted: string;
  isJson: boolean;
  firstDirective: string | null;
  topKeys: string[];
} {
  const trimmed = opening.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : null;
      return {
        formatted: JSON.stringify(parsed, null, 2),
        isJson: true,
        firstDirective: typeof obj?.first === "string" ? obj.first : null,
        topKeys: obj ? Object.keys(obj) : [],
      };
    } catch {
      /* fallback to raw */
    }
  }
  return { formatted: opening, isJson: false, firstDirective: null, topKeys: [] };
}

function summarizeLimitsLine(ctx: TracePromptContext): string {
  const l = ctx.limits;
  const parts: string[] = [];
  if (l?.maxTurns != null) parts.push(`上限 ${l.maxTurns} 轮`);
  if (l?.wallMs != null) parts.push(`时长 ${fmtMs(l.wallMs)}`);
  if (l?.resultChars != null) parts.push(`返回截断 ${fmtNum(l.resultChars)} 字`);
  if (l?.callsPerTurn != null) parts.push(`单轮上限 ${l.callsPerTurn} 次调用`);
  else if (l?.toolExecution === "hybrid") parts.push("支持只读并发");
  if (ctx.tools?.length) parts.push(`${ctx.tools.length} 个工具`);
  return parts.join(" · ");
}

function buildLimitEntries(limits: TraceHarnessLimits | undefined, toolCount: number): Array<{ label: string; value: string }> {
  if (!limits) return toolCount ? [{ label: "工具白名单", value: `${toolCount} 个可用工具` }] : [];
  const entries: Array<{ label: string; value: string }> = [];
  if (limits.maxTurns != null) {
    entries.push({
      label: "轮次预算",
      value: `${limits.maxTurns} 轮${limits.hardTurnCap != null ? `（硬上限 ${limits.hardTurnCap}）` : ""}`,
    });
  }
  if (limits.wallMs != null) entries.push({ label: "单次时长上限", value: fmtMs(limits.wallMs) });
  if (limits.maxTokens != null) entries.push({ label: "Token 预算", value: fmtNum(limits.maxTokens) });
  if (limits.maxOutputTokens != null) entries.push({ label: "单轮输出上限", value: fmtNum(limits.maxOutputTokens) });
  if (limits.contextWindow != null) entries.push({ label: "上下文窗口", value: fmtNum(limits.contextWindow) });
  entries.push({
    label: "单轮工具上限",
    value: limits.callsPerTurn != null ? `${limits.callsPerTurn} 次` : "不限（受总预算约束）",
  });
  if (limits.resultChars != null) entries.push({ label: "工具返回截断阈值", value: `${fmtNum(limits.resultChars)} 字符` });
  if (limits.maxQuietTurns != null) entries.push({ label: "连续无工具上限", value: `${limits.maxQuietTurns} 轮（达限终止）` });
  if (limits.toolExecution) {
    const modeName = limits.toolExecution === "hybrid"
      ? `混合（只读并发 ${limits.concurrentTools?.length ?? 0} 个 + 写操作串行）`
      : limits.toolExecution === "parallel"
        ? "并行"
        : "串行";
    entries.push({ label: "工具执行模式", value: modeName });
  }
  if (limits.strictBudget) entries.push({ label: "预算模式", value: "严格 HTTP 门控（strictBudget）" });
  if (limits.settlement) entries.push({ label: "结算方式", value: limits.settlement === "agent" ? "Agent 自主结算" : "Harness 兜底结算" });
  if (limits.outputFormat) entries.push({ label: "输出契约", value: limits.outputFormat });
  if (toolCount > 0) entries.push({ label: "工具白名单", value: `${toolCount} 个可用工具` });
  for (const extra of limits.extraRules ?? []) {
    entries.push(extra);
  }
  return entries;
}

function stepHasSystemIntervention(step: TraceStep, isFirstContextStep: boolean): boolean {
  if (isFirstContextStep) return true;
  if (step.kind === "model-call" && step.guidance?.userPrompt) return true;
  if (step.compactions && step.compactions.length > 0) return true;
  if (step.guidance?.budgetEscalated) return true;
  if (step.guidance?.budgetState?.lastRound || step.guidance?.budgetState?.capped) return true;
  if (step.tools.some(t => Boolean(t.harness?.gateCategory) || Boolean(t.harness?.resultTruncatedForModel) || Boolean(t.harness?.terminated))) {
    return true;
  }
  return (step.guidance?.events ?? []).some(e =>
    e.kind === "nudge"
    || e.kind === "budget-escalation"
    || e.kind === "truncation"
    || e.kind === "harness-gate"
    || e.kind === "repair"
    || e.kind === "continuation"
    || e.kind === "limit-hit"
    || e.kind === "terminate",
  );
}

function CopyTextButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return (
    <button
      type="button"
      className="at-copy-btn"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => setCopied(false), 1800);
        }).catch(() => undefined);
      }}
    >
      {copied ? "已复制" : label}
    </button>
  );
}

const TRACE_CACHE_MAX = 30;
const TRACE_CACHE = new Map<string, ArticleTraceApiResponse>();

function writeTraceCache(key: string, value: ArticleTraceApiResponse) {
  if (TRACE_CACHE.has(key)) TRACE_CACHE.delete(key);
  else if (TRACE_CACHE.size >= TRACE_CACHE_MAX) {
    const oldest = TRACE_CACHE.keys().next().value;
    if (oldest !== undefined) TRACE_CACHE.delete(oldest);
  }
  TRACE_CACHE.set(key, value);
}

export function ArticleTracePanel({
  kind,
  ticker,
  articleKey,
  version,
  accession,
  title,
  embedded = false,
  onUnauthorized,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<FetchState>();
  const [filterState, setFilterState] = useState<{ key: string; value: TimelineFilter }>({ key: "", value: "all" });
  const [expandState, setExpandState] = useState<{ key: string; value: boolean | null }>({ key: "", value: null });
  const [tabState, setTabState] = useState<{ key: string; value: string }>({ key: "", value: "timeline" });
  const unauthRef = useRef(onUnauthorized);
  useEffect(() => { unauthRef.current = onUnauthorized; }, [onUnauthorized]);

  const query = useMemo(() => {
    const params = new URLSearchParams({ kind, ticker, key: articleKey });
    if (version) params.set("version", version);
    if (accession) params.set("accession", accession);
    return `traces/article?${params.toString()}`;
  }, [kind, ticker, articleKey, version, accession]);

  const filter = filterState.key === query ? filterState.value : "all";
  const expandOverride = expandState.key === query ? expandState.value : null;
  const activeTab = tabState.key === query ? tabState.value : "timeline";
  const requestKey = `${query}#${refresh}`;

  useEffect(() => {
    if (!ticker || !articleKey) return;
    if (refresh === 0 && TRACE_CACHE.has(query)) return;
    if (refresh > 0) TRACE_CACHE.delete(query);
    const controller = new AbortController();
    void adminApi<ArticleTraceApiResponse>(query, {
      signal: controller.signal,
      cache: refresh > 0 ? "no-store" : "default",
    })
      .then(payload => {
        if (!controller.signal.aborted) {
          writeTraceCache(query, payload);
          setState({ key: requestKey, status: "ready", payload });
        }
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof AdminApiError && error.status === 401) unauthRef.current?.();
        setState({
          key: requestKey,
          status: "error",
          message: error instanceof Error ? error.message : "读取分析链路失败",
        });
      });
    return () => controller.abort();
  }, [query, requestKey, refresh, ticker, articleKey]);

  const cachedSync = refresh === 0 ? TRACE_CACHE.get(query) : undefined;
  const current = state?.key === requestKey
    ? state
    : cachedSync
      ? { key: requestKey, status: "ready" as const, payload: cachedSync }
      : { key: requestKey, status: "loading" as const };
  const trace = current.status === "ready" && current.payload.available ? current.payload.trace : null;
  const hasThinkingSteps = Boolean(trace?.steps.some(s => s.thinking.trim().length > 0));
  const effectiveExpanded = trace ? (expandOverride ?? trace.steps.length <= 5) : false;

  const statusMeta = trace ? (STATUS_META[trace.summary.status] ?? { label: trace.summary.status, tone: "neutral" as const }) : null;
  const metaParts = trace ? [
    trace.summary.model ? <code key="model" className="ra-mono">{trace.summary.model}</code> : null,
    trace.summary.effort ? <span key="effort">推理 {trace.summary.effort}</span> : null,
    trace.summary.mode ? <span key="mode">{MODE_LABEL[trace.summary.mode] ?? trace.summary.mode}</span> : null,
    <span key="fidelity" className="at-fidelity" data-tone={trace.summary.fidelity === "full" ? "ok" : "warn"}>
      {trace.summary.fidelity === "full" ? "完整埋点" : "历史重建"}
    </span>,
    trace.summary.promptFidelity ? (
      <span
        key="promptFidelity"
        className="at-fidelity"
        data-tone={trace.summary.promptFidelity === "captured" ? "ok" : "warn"}
      >
        {trace.summary.promptFidelity === "captured" ? "Prompt 实录" : "引导按规则还原"}
      </span>
    ) : null,
  ].filter(Boolean) : [];

  return (
    <section
      className="at-panel"
      data-embedded={embedded ? "true" : undefined}
      aria-label={title ? `${title} Agent 分析过程` : "Agent 分析过程"}
    >
      <header className="at-head">
        <div className="at-title-row">
          {!embedded && <h3>Agent 分析链路与消耗</h3>}
          {trace && statusMeta && (
            <div className="at-status-line">
              <span className="at-status" data-tone={statusMeta.tone}>{statusMeta.label}</span>
              {metaParts.map((part, idx) => (
                <span key={idx} className="at-status-item">
                  <span className="at-sep" aria-hidden="true">·</span>
                  {part}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="at-head-actions">
          {hasThinkingSteps && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="at-ghost-action"
              onClick={() => setExpandState({ key: query, value: !effectiveExpanded })}
            >
              {effectiveExpanded ? "折叠思考链" : "展开思考链"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="at-ghost-action"
            onClick={() => setRefresh(n => n + 1)}
            aria-label="刷新 Agent 分析链路"
          >
            <RefreshCw size={15} strokeWidth={1.5} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </header>

      {current.status === "loading" && (
        <p className="text-sm text-muted-foreground" role="status">正在加载 Agent 分析数据…</p>
      )}
      {current.status === "error" && (
        <p className="ra-error text-sm" role="alert">{current.message}</p>
      )}
      {current.status === "ready" && !current.payload.available && (
        <p className="at-note" role="status">{current.payload.message}</p>
      )}
      {trace && (
        <TraceContent
          trace={trace}
          activeTab={activeTab}
          onTabChange={next => setTabState({ key: query, value: next })}
          filter={filter}
          onFilter={next => setFilterState({ key: query, value: next })}
          defaultExpanded={effectiveExpanded}
          expandKey={String(effectiveExpanded)}
        />
      )}
    </section>
  );
}

function TraceContent({
  trace,
  activeTab,
  onTabChange,
  filter,
  onFilter,
  defaultExpanded,
  expandKey,
}: {
  trace: ArticleTraceDocument;
  activeTab: string;
  onTabChange: (next: string) => void;
  filter: TimelineFilter;
  onFilter: (next: TimelineFilter) => void;
  defaultExpanded: boolean;
  expandKey: string;
}) {
  const { summary, toolStats, steps, auxCalls, childTraces } = trace;
  const promptContexts = useMemo(() => trace.promptContexts ?? [], [trace.promptContexts]);
  const toolErrorRate = summary.toolCalls > 0 ? (summary.toolErrors / summary.toolCalls) * 100 : null;

  const contextById = useMemo(
    () => new Map(promptContexts.map(ctx => [ctx.id, ctx])),
    [promptContexts],
  );

  const firstContextStepMap = useMemo(() => {
    const firsts = new Map<string, number>();
    for (const s of steps) {
      const ctxId = s.guidance?.promptContextId ?? s.promptContextId;
      if (ctxId && !firsts.has(ctxId)) firsts.set(ctxId, s.step);
    }
    return firsts;
  }, [steps]);

  const isFirstContextStep = (step: TraceStep): boolean => {
    const ctxId = step.guidance?.promptContextId ?? step.promptContextId;
    return Boolean(ctxId && firstContextStepMap.get(ctxId) === step.step);
  };

  const visibleSteps = useMemo(() => {
    if (filter === "interventions") return steps.filter(s => stepHasSystemIntervention(s, isFirstContextStep(s)));
    if (filter === "thinking") return steps.filter(s => s.thinking.trim().length > 0);
    if (filter === "errors") return steps.filter(s => Boolean(s.error) || s.tools.some(t => t.error));
    return steps;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, filter, firstContextStepMap]);

  const allModelSteps = useMemo(() => [...steps, ...auxCalls], [steps, auxCalls]);
  const interventionStepCount = useMemo(
    () => steps.filter(s => stepHasSystemIntervention(s, isFirstContextStep(s))).length,
  // eslint-disable-next-line react-hooks/exhaustive-deps
    [steps, firstContextStepMap],
  );
  const thinkingStepCount = useMemo(() => steps.filter(s => s.thinking.trim().length > 0).length, [steps]);
  const errorStepCount = useMemo(() => steps.filter(s => Boolean(s.error) || s.tools.some(t => t.error)).length, [steps]);

  const iv = summary.interventions;
  const interventionParts = iv ? [
    iv.nudges > 0 ? { key: "nudges", text: `催促 ${iv.nudges}`, tone: "warn" as const } : null,
    iv.escalations > 0 ? { key: "escalations", text: `动态催促 ${iv.escalations}`, tone: "warn" as const } : null,
    iv.truncations > 0 ? { key: "truncations", text: `返回截断 ${iv.truncations}`, tone: "warn" as const } : null,
    iv.gateBlocks > 0 ? { key: "gates", text: `闸门拦截 ${iv.gateBlocks}`, tone: "error" as const } : null,
    iv.compactions > 0 ? { key: "compactions", text: `压缩 ${iv.compactions}`, tone: "warn" as const } : null,
    iv.limitStops > 0 ? { key: "limits", text: `上限熔断 ${iv.limitStops}`, tone: "error" as const } : null,
  ].filter((x): x is { key: string; text: string; tone: "warn" | "error" } => x !== null) : [];

  return (
    <>
      {summary.legacyNote && (
        <p className="at-note">{summary.legacyNote}</p>
      )}

      <div className="at-metrics" role="region" aria-label="核心分析指标">
        <div className="at-metric-cell">
          <span className="at-metric-label">总耗时</span>
          <span className="at-metric-value">{fmtMs(summary.totalDurationMs)}</span>
          <span className="at-metric-sub">
            LLM {fmtMs(summary.llmDurationMs)} · 工具 {fmtMs(summary.toolDurationMs)}
            {summary.auxDurationMs > 0 ? ` · 审校 ${fmtMs(summary.auxDurationMs)}` : ""}
          </span>
        </div>
        <div className="at-metric-cell">
          <span className="at-metric-label">Token 总消耗</span>
          <span className="at-metric-value">{fmtNum(summary.usage.totalTokens)}</span>
          <span className="at-metric-sub">
            入 {fmtNum(summary.usage.inputTokens)} · 出 {fmtNum(summary.usage.outputTokens)}
          </span>
        </div>
        <div className="at-metric-cell">
          <span className="at-metric-label">缓存命中率</span>
          <span className="at-metric-value">{fmtPct(summary.cacheHitRatePct)}</span>
          <span className="at-metric-sub">
            命中 {fmtNum(summary.usage.cachedTokens)} · 未命中 {fmtNum(summary.usage.uncachedInputTokens)}
          </span>
        </div>
        <div className="at-metric-cell">
          <span className="at-metric-label">推理思考</span>
          <span className="at-metric-value">
            {summary.usage.reasoningTokens !== null ? fmtNum(summary.usage.reasoningTokens) : "—"}
          </span>
          <span className="at-metric-sub">
            占输出 {fmtPct(summary.reasoningSharePct)}
          </span>
        </div>
        <div className="at-metric-cell">
          <span className="at-metric-label">迭代轮次</span>
          <span className="at-metric-value">{summary.turns} 轮</span>
          <span className="at-metric-sub">
            压缩 {summary.compactions} 次
            {(summary.reviewRounds > 0 || summary.renderRounds > 0)
              ? ` · 审校 ${summary.reviewRounds} / 渲染 ${summary.renderRounds}`
              : ""}
          </span>
        </div>
        <div className="at-metric-cell">
          <span className="at-metric-label">工具调用</span>
          <span className="at-metric-value">{summary.toolCalls} 次</span>
          <span className="at-metric-sub">
            失败 {summary.toolErrors} 次{toolErrorRate !== null ? ` (${toolErrorRate.toFixed(1)}%)` : ""}
          </span>
        </div>
      </div>

      {summary.degraded && summary.degraded.length > 0 && (
        <p className="at-degraded-alert" role="status">
          降级区块：{summary.degraded.join(", ")}
        </p>
      )}

      {interventionParts.length > 0 && (
        <div className="at-interventions" role="region" aria-label="系统干预与约束摘要">
          <span className="at-interventions-label">系统引导与约束触发</span>
          <div className="at-interventions-items">
            {interventionParts.map(item => (
              <span key={item.key} className="at-step-flag" data-tone={item.tone}>
                {item.text}
              </span>
            ))}
          </div>
          <button
            type="button"
            className="at-inline-link"
            onClick={() => {
              onTabChange("timeline");
              onFilter("interventions");
            }}
          >
            仅看含干预步骤 ({interventionStepCount})
          </button>
        </div>
      )}

      <details className="at-meta-disclosure">
        <summary className="at-meta-summary">
          运行元信息 · <code className="ra-mono">{summary.runId.slice(0, 8)}</code> · {fmtDateTime(summary.startedAt)}
        </summary>
        <div className="at-meta-grid">
          <span>Run ID：<code className="ra-mono">{summary.runId}</code></span>
          <span>开始：{fmtDateTime(summary.startedAt)}</span>
          <span>结束：{fmtDateTime(summary.endedAt)}</span>
          {summary.settledBy && <span>结算：{summary.settledBy === "agent" ? "Agent 正常结束" : "Harness 兜底结算"}</span>}
          {summary.sectionsRead !== undefined && <span>已读节数：{summary.sectionsRead}</span>}
          {summary.charsRead !== undefined && summary.charsRead > 0 && <span>已读字符：{fmtNum(summary.charsRead)}</span>}
          {summary.blocks !== undefined && <span>产出区块：{summary.blocks}</span>}
        </div>
      </details>

      <Tabs value={activeTab} onValueChange={onTabChange} className="gap-3">
        <TabsList className="at-tabs-list">
          <TabsTrigger value="timeline">思维链 ({steps.length})</TabsTrigger>
          <TabsTrigger value="guidance">引导与限制 ({promptContexts.length})</TabsTrigger>
          <TabsTrigger value="tools">工具 ({toolStats.length})</TabsTrigger>
          <TabsTrigger value="tokens">Token 明细 ({allModelSteps.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline" className="flex flex-col gap-3">
          <div className="at-filters">
            <div className="at-seg" role="group" aria-label="时间轴筛选">
              <button type="button" aria-pressed={filter === "all"} onClick={() => onFilter("all")}>
                全部 ({steps.length})
              </button>
              <button type="button" aria-pressed={filter === "interventions"} onClick={() => onFilter("interventions")}>
                含系统干预 ({interventionStepCount})
              </button>
              <button type="button" aria-pressed={filter === "thinking"} onClick={() => onFilter("thinking")}>
                含思考链 ({thinkingStepCount})
              </button>
              <button type="button" aria-pressed={filter === "errors"} onClick={() => onFilter("errors")}>
                含失败 ({errorStepCount})
              </button>
            </div>
          </div>

          {visibleSteps.length === 0 ? (
            <p className="text-sm text-muted-foreground">当前筛选条件下无执行步骤。</p>
          ) : (
            <div className="at-timeline">
              {visibleSteps.map(step => {
                const ctxId = step.guidance?.promptContextId ?? step.promptContextId;
                const ctx = ctxId ? contextById.get(ctxId) : undefined;
                return (
                  <StepCard
                    key={`${step.step}:${step.phase}:${expandKey}`}
                    step={step}
                    promptContext={ctx}
                    isContextStart={isFirstContextStep(step)}
                    defaultExpanded={defaultExpanded}
                  />
                );
              })}
            </div>
          )}

          {auxCalls.length > 0 && (
            <div className="at-section-sub">
              <h4>辅助与独立审校模型调用 ({auxCalls.length})</h4>
              <div className="at-timeline">
                {auxCalls.map(call => {
                  const ctxId = call.guidance?.promptContextId ?? call.promptContextId;
                  const ctx = ctxId ? contextById.get(ctxId) : undefined;
                  return (
                    <StepCard
                      key={`aux:${call.step}:${call.phase}:${call.startedAt ?? ""}`}
                      step={call}
                      promptContext={ctx}
                      isContextStart={Boolean(ctx)}
                      defaultExpanded={false}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {childTraces && childTraces.length > 0 && (
            <div className="at-section-sub">
              <h4>关联业务板块生成追踪 ({childTraces.length})</h4>
              <div className="min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="min-w-[42rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead>业务板块</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">轮次</TableHead>
                      <TableHead className="text-right">工具 (失败)</TableHead>
                      <TableHead className="text-right">总耗时</TableHead>
                      <TableHead className="text-right">总 Token</TableHead>
                      <TableHead>思维链</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {childTraces.map(c => (
                      <TableRow key={c.traceId}>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="font-medium">{c.label}</span>
                            <code className="ra-mono text-xs text-muted-foreground">{c.articleKey.slice(0, 12)}</code>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="at-badge" data-tone={STATUS_META[c.status]?.tone ?? "neutral"}>
                            {STATUS_META[c.status]?.label ?? c.status}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">{c.turns}</TableCell>
                        <TableCell className="text-right">{c.toolCalls} ({c.toolErrors})</TableCell>
                        <TableCell className="text-right">{fmtMs(c.totalDurationMs)}</TableCell>
                        <TableCell className="text-right">{fmtNum(c.totalTokens)}</TableCell>
                        <TableCell>{c.hasThinking ? "已采集" : "无"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="guidance" className="flex flex-col gap-3">
          <PromptGuidanceTab
            promptContexts={promptContexts}
            promptFidelity={summary.promptFidelity}
          />
        </TabsContent>

        <TabsContent value="tools">
          {toolStats.length === 0 ? (
            <p className="text-sm text-muted-foreground">本篇未发生工具调用。</p>
          ) : (
            <div className="min-w-0 overflow-x-auto" tabIndex={0}>
              <Table className="min-w-[44rem] tabular-nums">
                <TableHeader>
                  <TableRow>
                    <TableHead>工具名称</TableHead>
                    <TableHead className="text-right">调用次数</TableHead>
                    <TableHead className="text-right">失败次数</TableHead>
                    <TableHead className="text-right">失败率</TableHead>
                    <TableHead className="text-right">累计耗时</TableHead>
                    <TableHead className="text-right">平均耗时</TableHead>
                    <TableHead className="text-right">最大耗时</TableHead>
                    <TableHead>工具耗时占比</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {toolStats.map(t => {
                    const errRate = t.calls > 0 ? (t.errors / t.calls) * 100 : 0;
                    return (
                      <TableRow key={t.name}>
                        <TableCell><code className="ra-mono text-xs font-medium">{t.name}</code></TableCell>
                        <TableCell className="text-right">{fmtNum(t.calls)}</TableCell>
                        <TableCell className="text-right">{fmtNum(t.errors)}</TableCell>
                        <TableCell className="text-right">{errRate > 0 ? `${errRate.toFixed(1)}%` : "0%"}</TableCell>
                        <TableCell className="text-right">{fmtMs(t.totalDurationMs)}</TableCell>
                        <TableCell className="text-right">{fmtMs(t.avgDurationMs)}</TableCell>
                        <TableCell className="text-right">{fmtMs(t.maxDurationMs)}</TableCell>
                        <TableCell>
                          {t.shareOfToolTimePct !== null ? (
                            <div className="flex items-center">
                              <span className="at-share-track" aria-hidden="true">
                                <span className="at-share-fill" style={{ width: `${Math.min(100, t.shareOfToolTimePct)}%`, display: "block" }} />
                              </span>
                              <span>{t.shareOfToolTimePct.toFixed(1)}%</span>
                            </div>
                          ) : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="tokens">
          {allModelSteps.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无阶段 Token 明细。</p>
          ) : (
            <div className="min-w-0 overflow-x-auto" tabIndex={0}>
              <Table className="min-w-[52rem] tabular-nums">
                <TableHeader>
                  <TableRow>
                    <TableHead>阶段 / 轮次</TableHead>
                    <TableHead>模型</TableHead>
                    <TableHead>推理档位</TableHead>
                    <TableHead className="text-right">LLM 耗时</TableHead>
                    <TableHead className="text-right">工具耗时</TableHead>
                    <TableHead className="text-right">输入</TableHead>
                    <TableHead className="text-right">缓存命中</TableHead>
                    <TableHead className="text-right">输出</TableHead>
                    <TableHead className="text-right">思考</TableHead>
                    <TableHead>状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {allModelSteps.map((s, idx) => (
                    <TableRow key={`${s.kind}:${s.step}:${s.phase}:${idx}`}>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium">#{s.step} {s.label ?? s.phase}</span>
                          <code className="ra-mono text-xs text-muted-foreground">{s.phase}</code>
                        </div>
                      </TableCell>
                      <TableCell><code className="ra-mono text-xs">{s.model ?? "—"}</code></TableCell>
                      <TableCell>{s.effort ?? "—"}</TableCell>
                      <TableCell className="text-right">{fmtMs(s.llmDurationMs)}</TableCell>
                      <TableCell className="text-right">{fmtMs(s.toolDurationMs)}</TableCell>
                      <TableCell className="text-right">{fmtNum(s.usage.inputTokens)}</TableCell>
                      <TableCell className="text-right">{fmtNum(s.usage.cachedTokens)}</TableCell>
                      <TableCell className="text-right">{fmtNum(s.usage.outputTokens)}</TableCell>
                      <TableCell className="text-right">
                        {s.usage.reasoningTokens !== null ? fmtNum(s.usage.reasoningTokens) : "—"}
                      </TableCell>
                      <TableCell>
                        {s.error ? (
                          <span className="at-badge" data-tone="error">失败</span>
                        ) : s.reused ? (
                          <span className="at-badge">命中缓存</span>
                        ) : (
                          <span className="at-badge" data-tone="ok">{s.stopReason ?? "ok"}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="font-semibold">
                    <TableCell colSpan={3}>合计</TableCell>
                    <TableCell className="text-right">{fmtMs(summary.llmDurationMs + summary.auxDurationMs)}</TableCell>
                    <TableCell className="text-right">{fmtMs(summary.toolDurationMs)}</TableCell>
                    <TableCell className="text-right">{fmtNum(summary.usage.inputTokens)}</TableCell>
                    <TableCell className="text-right">{fmtNum(summary.usage.cachedTokens)}</TableCell>
                    <TableCell className="text-right">{fmtNum(summary.usage.outputTokens)}</TableCell>
                    <TableCell className="text-right">
                      {summary.usage.reasoningTokens !== null ? fmtNum(summary.usage.reasoningTokens) : "—"}
                    </TableCell>
                    <TableCell />
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

function PromptGuidanceTab({
  promptContexts,
  promptFidelity,
}: {
  promptContexts: TracePromptContext[];
  promptFidelity?: "captured" | "reconstructed";
}) {
  if (promptContexts.length === 0) {
    return <p className="text-sm text-muted-foreground">当前链路暂无系统引导 Prompt 与 Harness 限制记录。</p>;
  }

  return (
    <div className="at-guidance-tab">
      {promptFidelity === "reconstructed" && (
        <p className="at-note" role="status">
          该记录生成于完整 Prompt 埋点上线前；工具拦截、压缩与轮次信息来自实录追踪，系统提示词与约束边界按对应版本代码规则模板还原。
        </p>
      )}
      {promptContexts.map(ctx => (
        <PromptContextCard key={ctx.id} ctx={ctx} />
      ))}
    </div>
  );
}

function PromptContextCard({ ctx }: { ctx: TracePromptContext }) {
  const limitEntries = useMemo(
    () => buildLimitEntries(ctx.limits, ctx.tools?.length ?? 0),
    [ctx.limits, ctx.tools],
  );
  const headings = useMemo(() => extractPromptHeadings(ctx.systemPrompt), [ctx.systemPrompt]);
  const openingPreview = useMemo(
    () => (ctx.openingPrompt ? parseOpeningPreview(ctx.openingPrompt) : null),
    [ctx.openingPrompt],
  );

  return (
    <article className="at-ctx-card">
      <div className="at-ctx-head">
        <div className="at-step-id">
          <h4 className="at-ctx-title">{ctx.label ?? ctx.phase}</h4>
          <code className="at-step-phase ra-mono">{ctx.phase}</code>
          <span className="at-step-flag" data-tone={ctx.source === "captured" ? "ok" : "warn"}>
            {ctx.source === "captured" ? "实录" : "模板还原"}
          </span>
        </div>
        <div className="at-step-meta">
          {ctx.model && <code className="ra-mono text-xs">{ctx.model}</code>}
          {ctx.effort && <span>· {ctx.effort}</span>}
        </div>
      </div>

      {limitEntries.length > 0 && (
        <dl className="at-limit-grid" aria-label="Harness 硬限制与约束规则">
          {limitEntries.map((entry, idx) => (
            <div key={`${entry.label}:${idx}`} className="at-limit-item">
              <dt>{entry.label}</dt>
              <dd>{entry.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <details className="at-prompt-disclosure" open>
        <summary>
          系统提示词 (System Prompt) · {fmtNum(ctx.systemPromptChars ?? ctx.systemPrompt.length)} 字符
          {ctx.systemPromptTruncated ? "（已截断）" : ""}
        </summary>
        <div className="at-prompt-body">
          <div className="at-prompt-bar">
            <div className="at-prompt-headings">
              {headings.map(h => (
                <span key={h} className="at-heading-chip">{h}</span>
              ))}
            </div>
            <CopyTextButton text={ctx.systemPrompt} label="复制 System" />
          </div>
          <pre
            className="at-prompt-pre"
            role="region"
            aria-label={`${ctx.label ?? ctx.phase} 系统提示词`}
            tabIndex={0}
          >
            <code>{ctx.systemPrompt}</code>
          </pre>
        </div>
      </details>

      {ctx.openingPrompt && openingPreview && (
        <details className="at-prompt-disclosure">
          <summary>
            初始任务引导 (Opening Prompt) · {fmtNum(ctx.openingPromptChars ?? ctx.openingPrompt.length)} 字符
            {ctx.openingPromptTruncated ? "（已截断）" : ""}
          </summary>
          <div className="at-prompt-body">
            {openingPreview.firstDirective && (
              <div className="at-first-callout">
                <span className="at-guide-tag">首轮核心指令 (first)</span>
                <p>{openingPreview.firstDirective}</p>
              </div>
            )}
            <div className="at-prompt-bar">
              <div className="at-prompt-headings">
                {openingPreview.topKeys.map(k => (
                  <code key={k} className="at-heading-chip ra-mono">{k}</code>
                ))}
              </div>
              <CopyTextButton text={openingPreview.formatted} label="复制 Opening" />
            </div>
            <pre
              className="at-prompt-pre"
              role="region"
              aria-label={`${ctx.label ?? ctx.phase} 初始任务引导`}
              tabIndex={0}
            >
              <code>{openingPreview.formatted}</code>
            </pre>
          </div>
        </details>
      )}

      {ctx.nudgePrompt && (
        <details className="at-prompt-disclosure">
          <summary>无工具调用催促模板 (Nudge · 最多 {ctx.limits?.maxQuietTurns ?? 2} 次)</summary>
          <div className="at-prompt-body">
            <div className="at-guide-block" data-tone="warn">
              <div className="at-guide-text">{ctx.nudgePrompt}</div>
            </div>
          </div>
        </details>
      )}

      {ctx.tools && ctx.tools.length > 0 && (
        <details className="at-prompt-disclosure">
          <summary>允许调用工具清单 ({ctx.tools.length})</summary>
          <div className="at-prompt-body">
            <div className="min-w-0 overflow-x-auto" tabIndex={0}>
              <Table className="min-w-[36rem]">
                <TableHeader>
                  <TableRow>
                    <TableHead>工具</TableHead>
                    <TableHead>并发 / 校验</TableHead>
                    <TableHead>必填参数</TableHead>
                    <TableHead>工具说明（给模型的引导）</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ctx.tools.map(tool => (
                    <TableRow key={tool.name}>
                      <TableCell><code className="ra-mono text-xs font-medium">{tool.name}</code></TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {[
                          tool.concurrent ? "并发" : "串行",
                          tool.strict === false ? "开放 Schema" : "严格 Schema",
                        ].join(" · ")}
                      </TableCell>
                      <TableCell>
                        {tool.requiredParams?.length
                          ? <code className="ra-mono text-xs">{tool.requiredParams.join(", ")}</code>
                          : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-normal">{tool.description}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        </details>
      )}
    </article>
  );
}

function GuidanceEventCallout({ event }: { event: TraceGuidanceEvent }) {
  return (
    <div className="at-guide-block" data-tone={event.tone ?? "info"}>
      <div className="at-guide-head">
        <span className="at-guide-tag">{event.label}</span>
        {event.truncated && <span className="at-step-flag">已截断</span>}
      </div>
      <div className="at-guide-text">{event.text}</div>
    </div>
  );
}

function StepCard({
  step,
  promptContext,
  isContextStart,
  defaultExpanded,
}: {
  step: TraceStep;
  promptContext?: TracePromptContext;
  isContextStart: boolean;
  defaultExpanded: boolean;
}) {
  const hasError = Boolean(step.error) || step.tools.some(t => t.error);
  const sumDuration = step.llmDurationMs + step.toolDurationMs;
  const llmPct = sumDuration > 0 ? (step.llmDurationMs / sumDuration) * 100 : 0;
  const toolPct = sumDuration > 0 ? (step.toolDurationMs / sumDuration) * 100 : 0;
  const metaTooltip = [
    `LLM ${fmtMs(step.llmDurationMs)} / 工具 ${fmtMs(step.toolDurationMs)}`,
    step.usage.totalTokens > 0
      ? `输入 ${fmtNum(step.usage.inputTokens)} / 缓存 ${fmtNum(step.usage.cachedTokens)} / 输出 ${fmtNum(step.usage.outputTokens)}${step.usage.reasoningTokens !== null ? ` / 思考 ${fmtNum(step.usage.reasoningTokens)}` : ""}`
      : null,
  ].filter(Boolean).join(" · ");

  const guidance = step.guidance;
  const budgetState = guidance?.budgetState;
  const allEvents = guidance?.events ?? [];
  const beforeEvents = allEvents.filter(e => e.timing === "before");
  const duringEvents = allEvents.filter(e => e.timing === "during");
  const afterEvents = allEvents.filter(e => e.timing === "after");
  const hasCompactionSummaryEvent = beforeEvents.some(e => e.kind === "compaction");
  const visibleBeforeEvents = beforeEvents.filter(e => e.kind !== "compaction");
  const postLimitEvents = afterEvents.filter(e => e.kind !== "budget-line" && e.kind !== "budget-escalation" && e.kind !== "compaction");
  const isPiSessionAnchor = isContextStart && Boolean(promptContext) && step.kind === "pi-turn";
  const showInlineSystemDisclosure = Boolean(promptContext) && (step.kind === "model-call" || step.kind === "aux-model");
  const openingPreview = isPiSessionAnchor && promptContext?.openingPrompt
    ? parseOpeningPreview(promptContext.openingPrompt)
    : null;
  const limitsSummary = promptContext ? summarizeLimitsLine(promptContext) : "";

  return (
    <article className="at-step" data-error={hasError ? "true" : undefined}>
      <div className="at-step-head">
        <div className="at-step-id">
          <span className="at-step-num">#{step.step} {step.label ?? step.phase}</span>
          {step.label && <code className="at-step-phase ra-mono">{step.phase}</code>}
          {step.reused && <span className="at-step-flag">复用缓存</span>}
          {step.error && <span className="at-step-flag" data-tone="error">异常</span>}
        </div>
        <div className="at-step-meta" title={metaTooltip}>
          <span>{fmtMs(step.totalDurationMs)}</span>
          {step.usage.totalTokens > 0 && (
            <span>· {fmtNum(step.usage.totalTokens)} tok</span>
          )}
        </div>
      </div>

      {sumDuration > 0 && (
        <div className="at-bar-track" aria-hidden="true">
          <div className="at-bar-llm" style={{ width: `${llmPct}%` }} />
          <div className="at-bar-tool" style={{ width: `${toolPct}%` }} />
        </div>
      )}

      {budgetState && (
        <div className="at-limit-line">
          <span>
            轮次 {budgetState.turn}{budgetState.maxTurns != null ? `/${budgetState.maxTurns}` : ""}
            {budgetState.turnsRemaining != null ? ` · 剩 ${budgetState.turnsRemaining}` : ""}
          </span>
          {budgetState.elapsedMs != null && (
            <span>
              · 耗时 {fmtMs(budgetState.elapsedMs)}{budgetState.wallMs != null ? ` / ${fmtMs(budgetState.wallMs)}` : ""}
            </span>
          )}
          {budgetState.messagesCount != null && (
            <span>
              · 上下文 {budgetState.messagesCount} 条
              {budgetState.contextChars != null ? ` (${fmtNum(budgetState.contextChars)} 字)` : ""}
            </span>
          )}
          {budgetState.maxTokens != null && (
            <span>· Token {fmtNum(budgetState.spentTokens)} / {fmtNum(budgetState.maxTokens)}</span>
          )}
          {budgetState.lastRound && <span className="at-step-flag" data-tone="warn">最后回合</span>}
          {budgetState.capped && <span className="at-step-flag" data-tone="error">配额熔断</span>}
        </div>
      )}

      {isPiSessionAnchor && promptContext && (
        <div className="at-session-anchor">
          <div className="at-session-anchor-head">
            <span className="at-guide-tag">
              会话起点系统约束 · {promptContext.source === "captured" ? "实录" : "模板还原"}
            </span>
            {limitsSummary && <span className="text-xs text-muted-foreground">{limitsSummary}</span>}
          </div>
          <div className="at-session-anchor-disclosures">
            <details className="at-prompt-disclosure">
              <summary>
                系统提示词 (System) · {fmtNum(promptContext.systemPromptChars ?? promptContext.systemPrompt.length)} 字符
              </summary>
              <div className="at-prompt-body">
                <div className="at-prompt-bar">
                  <span className="text-xs text-muted-foreground">System Prompt</span>
                  <CopyTextButton text={promptContext.systemPrompt} label="复制" />
                </div>
                <pre
                  className="at-prompt-pre"
                  role="region"
                  aria-label={`Step ${step.step} 系统提示词`}
                  tabIndex={0}
                >
                  <code>{promptContext.systemPrompt}</code>
                </pre>
              </div>
            </details>
            {promptContext.openingPrompt && openingPreview && (
              <details className="at-prompt-disclosure">
                <summary>
                  初始任务引导 (Opening) · {fmtNum(promptContext.openingPromptChars ?? promptContext.openingPrompt.length)} 字符
                </summary>
                <div className="at-prompt-body">
                  {openingPreview.firstDirective && (
                    <div className="at-first-callout">
                      <span className="at-guide-tag">首轮核心指令 (first)</span>
                      <p>{openingPreview.firstDirective}</p>
                    </div>
                  )}
                  <div className="at-prompt-bar">
                    <span className="text-xs text-muted-foreground">Opening Prompt</span>
                    <CopyTextButton text={openingPreview.formatted} label="复制" />
                  </div>
                  <pre
                    className="at-prompt-pre"
                    role="region"
                    aria-label={`Step ${step.step} 初始任务引导`}
                    tabIndex={0}
                  >
                    <code>{openingPreview.formatted}</code>
                  </pre>
                </div>
              </details>
            )}
          </div>
        </div>
      )}

      {showInlineSystemDisclosure && promptContext && (
        <details className="at-prompt-disclosure">
          <summary>
            系统引导提示词 · {fmtNum(promptContext.systemPromptChars ?? promptContext.systemPrompt.length)} 字符
            {limitsSummary ? `（${limitsSummary}）` : ""}
          </summary>
          <div className="at-prompt-body">
            <div className="at-prompt-bar">
              <span className="text-xs text-muted-foreground">
                {promptContext.source === "captured" ? "实录 System Prompt" : "模板还原 System Prompt"}
              </span>
              <CopyTextButton text={promptContext.systemPrompt} label="复制" />
            </div>
            <pre
              className="at-prompt-pre"
              role="region"
              aria-label={`Step ${step.step} 系统引导提示词`}
              tabIndex={0}
            >
              <code>{promptContext.systemPrompt}</code>
            </pre>
          </div>
        </details>
      )}

      {guidance?.userPrompt && (
        <details className="at-prompt-disclosure">
          <summary>
            本步输入载荷 (User Payload) · {fmtNum(guidance.userPromptChars ?? guidance.userPrompt.length)} 字符
            {guidance.userPromptTruncated ? "（已截断）" : ""}
          </summary>
          <div className="at-prompt-body">
            <div className="at-prompt-bar">
              <span className="text-xs text-muted-foreground">Payload</span>
              <CopyTextButton text={guidance.userPrompt} label="复制" />
            </div>
            <pre
              className="at-prompt-pre"
              role="region"
              aria-label={`Step ${step.step} 输入载荷`}
              tabIndex={0}
            >
              <code>{guidance.userPrompt}</code>
            </pre>
          </div>
        </details>
      )}

      {step.compactions && step.compactions.length > 0 && (
        <div className="at-guide-block" data-tone="warn">
          <div className="at-guide-head">
            <span className="at-guide-tag">
              上下文压缩：{step.compactions.map(c => `${c.reason}（摘要 ${c.entries} 条）`).join("；")}
            </span>
          </div>
          {step.compactions.map((c, idx) => (
            <div key={idx} className="flex flex-col gap-1">
              {c.instructions && (
                <div className="text-xs text-muted-foreground">压缩指令：{c.instructions}</div>
              )}
              {c.summaryText && (
                <details className="at-prompt-disclosure">
                  <summary>
                    查看压缩后注入模型的摘要内容 · {fmtNum(c.summaryText.length)} 字符{c.summaryTruncated ? "（已截断）" : ""}
                  </summary>
                  <div className="at-prompt-body">
                    <div className="at-prompt-bar">
                      <span className="text-xs text-muted-foreground">Compaction Summary</span>
                      <CopyTextButton text={c.summaryText} label="复制摘要" />
                    </div>
                    <pre
                      className="at-prompt-pre"
                      role="region"
                      aria-label="上下文压缩摘要"
                      tabIndex={0}
                    >
                      <code>{c.summaryText}</code>
                    </pre>
                  </div>
                </details>
              )}
            </div>
          ))}
        </div>
      )}

      {!step.compactions?.length && hasCompactionSummaryEvent && beforeEvents
        .filter(e => e.kind === "compaction")
        .map((ev, idx) => <GuidanceEventCallout key={`cmp:${idx}`} event={ev} />)}

      {visibleBeforeEvents.map((ev, idx) => (
        <GuidanceEventCallout key={`before:${idx}`} event={ev} />
      ))}

      {step.kind === "tool-stage" && duringEvents.map((ev, idx) => (
        <GuidanceEventCallout key={`during:${idx}`} event={ev} />
      ))}

      {step.error && (
        <p className="ra-error text-xs">{step.error}</p>
      )}

      {step.thinking.trim().length > 0 ? (
        <details className="at-cot" open={defaultExpanded}>
          <summary>
            思考过程 · {fmtNum(step.thinking.length)} 字符{step.thinkingTruncated ? "（已截断）" : ""}
          </summary>
          <div className="at-cot-body">{step.thinking}</div>
        </details>
      ) : step.thinkingUnavailableReason ? (
        <p className="text-[13px] text-muted-foreground">{step.thinkingUnavailableReason}</p>
      ) : null}

      {step.text.trim().length > 0 && (
        <details className="at-cot">
          <summary>模型可见输出 · {fmtNum(step.text.length)} 字符</summary>
          <div className="at-text-block">{step.text}</div>
        </details>
      )}

      {step.tools.length > 0 && (
        <div className="at-tools-list">
          {step.tools.map((tool, idx) => (
            <details key={`${tool.callId ?? tool.name}:${idx}`} className="at-tool" data-error={tool.error ? "true" : undefined}>
              <summary>
                <span className="at-tool-head">
                  <code className="ra-mono text-xs font-semibold">{tool.name}</code>
                  {tool.concurrent && <span className="at-step-flag">并发</span>}
                  {tool.error && <span className="at-step-flag" data-tone="error">失败</span>}
                  {tool.harness?.gateLabel && (
                    <span className="at-step-flag" data-tone="error">{tool.harness.gateLabel}</span>
                  )}
                  {tool.harness?.resultTruncatedForModel && (
                    <span className="at-step-flag" data-tone="warn">返回截断</span>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">{fmtMs(tool.durationMs)}</span>
                </span>
              </summary>
              <div className="at-tool-payloads">
                {tool.harness?.resultTruncatedForModel && (
                  <div className="at-guide-block" data-tone="warn">
                    <div className="at-guide-text">
                      {tool.harness.originalObservationChars != null
                        ? `工具原始返回 ${fmtNum(tool.harness.originalObservationChars)} 字符，模型窗口截断至 ${fmtNum(tool.harness.modelResultLimitChars)} 字符并附带 Result cut 提示。`
                        : `工具返回超出模型窗口上限${tool.harness.modelResultLimitChars != null ? `（${fmtNum(tool.harness.modelResultLimitChars)} 字符）` : ""}，系统已截断并附带 Result cut 提示。`}
                    </div>
                  </div>
                )}
                {tool.args && (
                  <div>
                    <div className="at-tool-label">入参</div>
                    <pre>{tool.args}</pre>
                  </div>
                )}
                {tool.observation && (
                  <div>
                    <div className="at-tool-label">返回</div>
                    <pre>{tool.observation}</pre>
                  </div>
                )}
              </div>
            </details>
          ))}
        </div>
      )}

      {guidance?.budgetLine && (
        <div className="at-budget-tail" data-escalated={guidance.budgetEscalated ? "true" : undefined}>
          <span className="at-guide-tag">
            {guidance.budgetEscalated ? "动态催促与预算引导" : "尾部系统引导"}
            {guidance.source === "reconstructed" ? "（还原）" : ""}
          </span>
          <span className="at-budget-tail-text">{guidance.budgetLine}</span>
        </div>
      )}

      {postLimitEvents.map((ev, idx) => (
        <GuidanceEventCallout key={`after:${idx}`} event={ev} />
      ))}
    </article>
  );
}
