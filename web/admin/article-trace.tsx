import { useEffect, useMemo, useRef, useState } from "react";
import { Refresh as RefreshCw } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  ArticleTraceApiResponse,
  ArticleTraceDocument,
  ArticleTraceKind,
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
  const [filterState, setFilterState] = useState<{ key: string; value: "all" | "thinking" | "errors" }>({ key: "", value: "all" });
  const [expandState, setExpandState] = useState<{ key: string; value: boolean | null }>({ key: "", value: null });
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
  filter,
  onFilter,
  defaultExpanded,
  expandKey,
}: {
  trace: ArticleTraceDocument;
  filter: "all" | "thinking" | "errors";
  onFilter: (next: "all" | "thinking" | "errors") => void;
  defaultExpanded: boolean;
  expandKey: string;
}) {
  const { summary, toolStats, steps, auxCalls, childTraces } = trace;
  const toolErrorRate = summary.toolCalls > 0 ? (summary.toolErrors / summary.toolCalls) * 100 : null;

  const visibleSteps = useMemo(() => {
    if (filter === "thinking") return steps.filter(s => s.thinking.trim().length > 0);
    if (filter === "errors") return steps.filter(s => Boolean(s.error) || s.tools.some(t => t.error));
    return steps;
  }, [steps, filter]);

  const allModelSteps = useMemo(() => [...steps, ...auxCalls], [steps, auxCalls]);
  const thinkingStepCount = useMemo(() => steps.filter(s => s.thinking.trim().length > 0).length, [steps]);
  const errorStepCount = useMemo(() => steps.filter(s => Boolean(s.error) || s.tools.some(t => t.error)).length, [steps]);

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

      <Tabs defaultValue="timeline" className="gap-3">
        <TabsList className="at-tabs-list">
          <TabsTrigger value="timeline">思维链 ({steps.length})</TabsTrigger>
          <TabsTrigger value="tools">工具 ({toolStats.length})</TabsTrigger>
          <TabsTrigger value="tokens">Token 明细 ({allModelSteps.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline" className="flex flex-col gap-3">
          <div className="at-filters">
            <div className="at-seg" role="group" aria-label="时间轴筛选">
              <button type="button" aria-pressed={filter === "all"} onClick={() => onFilter("all")}>
                全部 ({steps.length})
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
              {visibleSteps.map(step => (
                <StepCard key={`${step.step}:${step.phase}:${expandKey}`} step={step} defaultExpanded={defaultExpanded} />
              ))}
            </div>
          )}

          {auxCalls.length > 0 && (
            <div className="at-section-sub">
              <h4>辅助与独立审校模型调用 ({auxCalls.length})</h4>
              <div className="at-timeline">
                {auxCalls.map(call => (
                  <StepCard key={`aux:${call.step}:${call.phase}:${call.startedAt ?? ""}`} step={call} defaultExpanded={false} />
                ))}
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

function StepCard({ step, defaultExpanded }: { step: TraceStep; defaultExpanded: boolean }) {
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

      {step.compactions && step.compactions.length > 0 && (
        <div className="at-note">
          上下文压缩：{step.compactions.map(c => `${c.reason}（摘要 ${c.entries} 条）`).join("；")}
        </div>
      )}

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
                  <span className="text-xs text-muted-foreground tabular-nums">{fmtMs(tool.durationMs)}</span>
                </span>
              </summary>
              <div className="at-tool-payloads">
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
    </article>
  );
}
