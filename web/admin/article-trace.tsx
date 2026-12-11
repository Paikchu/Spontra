import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  BranchDown,
  Check,
  Clock3,
  Copy,
  Layers,
  List,
  Maximize2,
  Minimize,
  Refresh as RefreshCw,
  Search,
  Xmark as X,
} from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  ArticleTraceApiResponse,
  ArticleTraceDocument,
  ArticleTraceKind,
  TracePromptContext,
} from "@/src/api/admin/types/article-trace-admin";
import { adminApi, AdminApiError } from "./admin-api";
import {
  buildLimitEntries,
  buildTrajectoryEvents,
  computeMinimapSegments,
  extractPromptHeadings,
  filterTrajectoryEvents,
  fmtDateTime,
  fmtMs,
  fmtNum,
  fmtPct,
  fmtTimestampFull,
  parseOpeningPreview,
  singleLinePreview,
  summarizeLimitsLine,
  type TrajectoryEvent,
  type TrajectoryFilterMode,
  type TrajectoryScaleMode,
} from "./trace-trajectory";
import "./article-trace.css";

type Props = {
  kind: Extract<ArticleTraceKind, "filing-report" | "valuation" | "business-guide-doc" | "business-guide-overview" | "business-tree">;
  ticker: string;
  articleKey: string;
  version?: string | null;
  accession?: string | null;
  runId?: string | null;
  runOptions?: ReadonlyArray<{ runId: string; label: string }>;
  onSelectRunId?: (runId: string | null) => void;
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

function CopyIconButton({ text, label = "复制", compact = false }: { text: string; label?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return (
    <button
      type="button"
      className={compact ? "at-icon-copy" : "at-copy-btn"}
      aria-label={copied ? "已复制" : label}
      title={copied ? "已复制" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => setCopied(false), 1600);
        }).catch(() => undefined);
      }}
    >
      {copied ? <Check size={12} strokeWidth={2} aria-hidden="true" /> : <Copy size={12} strokeWidth={1.6} aria-hidden="true" />}
      {!compact && <span>{copied ? "已复制" : label}</span>}
    </button>
  );
}

function parseJsonPreview(raw: string): { ok: boolean; formatted: string; lines: string[] } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const formatted = JSON.stringify(JSON.parse(trimmed), null, 2);
      return { ok: true, formatted, lines: formatted.split("\n") };
    } catch {
      /* fallback to plain string */
    }
  }
  return { ok: false, formatted: raw, lines: raw.split("\n") };
}

/** Lightweight syntax-tinted JSON viewer without external highlighter bloat. */
function JsonValueView({ raw, label }: { raw: string; label: string }) {
  const { ok, formatted, lines } = useMemo(() => parseJsonPreview(raw), [raw]);
  const tooManyLines = lines.length > 600;

  return (
    <div className="at-code-wrap">
      <pre className="at-json-pre" role="region" aria-label={label} tabIndex={0}>
        <code>
          {!ok || tooManyLines
            ? formatted
            : lines.map((line, i) => {
                const kv = /^(\s*)("(?:\\.|[^"\\])*")(\s*:\s*)(.*)$/.exec(line);
                if (kv) {
                  const [, indent, keyTok, colon, rest] = kv;
                  return (
                    <Fragment key={i}>
                      {indent}
                      <span className="at-tok-key">{keyTok}</span>
                      {colon}
                      {renderJsonLiteral(rest!)}
                      {i < lines.length - 1 ? "\n" : ""}
                    </Fragment>
                  );
                }
                const strOnly = /^(\s*)("(?:\\.|[^"\\])*")(,?)$/.exec(line);
                if (strOnly) {
                  const [, indent, strTok, comma] = strOnly;
                  return (
                    <Fragment key={i}>
                      {indent}
                      <span className="at-tok-str">{strTok}</span>
                      {comma}
                      {i < lines.length - 1 ? "\n" : ""}
                    </Fragment>
                  );
                }
                return (
                  <Fragment key={i}>
                    {line}
                    {i < lines.length - 1 ? "\n" : ""}
                  </Fragment>
                );
              })}
        </code>
      </pre>
    </div>
  );
}

function renderJsonLiteral(token: string) {
  const m = /^("(?:\\.|[^"\\])*")(\s*,?)$/.exec(token);
  if (m) {
    return (
      <>
        <span className="at-tok-str">{m[1]}</span>
        {m[2]}
      </>
    );
  }
  const num = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(\s*,?)$/.exec(token);
  if (num) {
    return (
      <>
        <span className="at-tok-num">{num[1]}</span>
        {num[2]}
      </>
    );
  }
  const kw = /^(true|false|null)(\s*,?)$/.exec(token);
  if (kw) {
    return (
      <>
        <span className="at-tok-kw">{kw[1]}</span>
        {kw[2]}
      </>
    );
  }
  return token;
}

export function ArticleTracePanel({
  kind,
  ticker,
  articleKey,
  version,
  accession,
  runId = null,
  runOptions,
  onSelectRunId,
  title,
  embedded = false,
  onUnauthorized,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<FetchState>();
  const [tabState, setTabState] = useState<{ key: string; value: string }>({ key: "", value: "timeline" });
  const unauthRef = useRef(onUnauthorized);
  useEffect(() => { unauthRef.current = onUnauthorized; }, [onUnauthorized]);

  const query = useMemo(() => {
    const params = new URLSearchParams({ kind, ticker, key: articleKey });
    if (version) params.set("version", version);
    if (accession) params.set("accession", accession);
    if (runId) params.set("runId", runId);
    return `traces/article?${params.toString()}`;
  }, [kind, ticker, articleKey, version, accession, runId]);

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
          {!embedded && <h3>Agent 调用轨迹与耗时</h3>}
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
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="at-ghost-action"
            onClick={() => setRefresh(n => n + 1)}
            aria-label="刷新 Agent 分析链路"
          >
            <RefreshCw size={14} strokeWidth={1.6} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </header>

      {runOptions && runOptions.length > 0 && onSelectRunId && (
        <div className="at-run-switcher" role="group" aria-label="切换运行轨迹">
          <button
            type="button"
            className="at-run-chip"
            aria-pressed={!runId}
            onClick={() => onSelectRunId(null)}
          >
            当前发布版
          </button>
          {runOptions.map(opt => (
            <button
              key={opt.runId}
              type="button"
              className="at-run-chip"
              aria-pressed={runId === opt.runId}
              onClick={() => onSelectRunId(opt.runId)}
              title={opt.runId}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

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
          traceKey={query}
          trace={trace}
          activeTab={activeTab}
          onTabChange={next => setTabState({ key: query, value: next })}
        />
      )}
    </section>
  );
}

function TraceContent({
  traceKey,
  trace,
  activeTab,
  onTabChange,
}: {
  traceKey: string;
  trace: ArticleTraceDocument;
  activeTab: string;
  onTabChange: (next: string) => void;
}) {
  const { summary, toolStats, steps, auxCalls, childTraces } = trace;
  const promptContexts = useMemo(() => trace.promptContexts ?? [], [trace.promptContexts]);
  const trajectoryEvents = useMemo(() => buildTrajectoryEvents(trace), [trace]);
  const [filterRequest, setFilterRequest] = useState<{ key: string; mode: TrajectoryFilterMode }>({ key: "", mode: "all" });
  const toolErrorRate = summary.toolCalls > 0 ? (summary.toolErrors / summary.toolCalls) * 100 : null;
  const allModelSteps = useMemo(() => [...steps, ...auxCalls], [steps, auxCalls]);

  const activeFilter = filterRequest.key === traceKey ? filterRequest.mode : "all";
  const setActiveFilter = (mode: TrajectoryFilterMode) => setFilterRequest({ key: traceKey, mode });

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
          <span className="at-interventions-label">系统引导与约束</span>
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
              setActiveFilter(activeFilter === "interventions" ? "all" : "interventions");
            }}
          >
            {activeFilter === "interventions" ? "显示全部轨迹" : "仅看干预节点"}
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
          <TabsTrigger value="timeline">调用轨迹 ({trajectoryEvents.length})</TabsTrigger>
          <TabsTrigger value="guidance">引导与限制 ({promptContexts.length})</TabsTrigger>
          <TabsTrigger value="tools">工具 ({toolStats.length})</TabsTrigger>
          <TabsTrigger value="tokens">Token 明细 ({allModelSteps.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline" className="flex flex-col gap-3">
          <TrajectoryWorkbench
            key={trace.summary.traceId}
            trace={trace}
            events={trajectoryEvents}
            filter={activeFilter}
            onFilterChange={setActiveFilter}
          />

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

/* ─────────────────── DeepSeek Harness Call Trajectory Workbench ─────────────────── */

function TrajectoryWorkbench({
  trace,
  events,
  filter,
  onFilterChange,
}: {
  trace: ArticleTraceDocument;
  events: TrajectoryEvent[];
  filter: TrajectoryFilterMode;
  onFilterChange: (next: TrajectoryFilterMode) => void;
}) {
  const [scaleMode, setScaleMode] = useState<TrajectoryScaleMode>("duration");
  const [showSubcalls, setShowSubcalls] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const firstInteresting = events.find(e => e.category === "tool" || e.category === "user" || e.category === "system");
    return firstInteresting?.id ?? events[0]?.id ?? null;
  });

  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const auxCount = useMemo(() => events.filter(e => e.isSubcall).length, [events]);

  const visibleEvents = useMemo(
    () => filterTrajectoryEvents(events, { query: searchQuery, showSubcalls, filter }),
    [events, searchQuery, showSubcalls, filter],
  );

  const minimapSegments = useMemo(
    () => computeMinimapSegments(visibleEvents, scaleMode, trace),
    [visibleEvents, scaleMode, trace],
  );

  const selectedEvent = useMemo(() => {
    if (!selectedId) return null;
    return visibleEvents.find(e => e.id === selectedId) ?? null;
  }, [visibleEvents, selectedId]);

  const activeSegment = useMemo(() => {
    if (!selectedEvent) return null;
    return minimapSegments.find(s => s.eventId === selectedEvent.id) ?? null;
  }, [minimapSegments, selectedEvent]);

  const selectEvent = useCallback((id: string, scrollIntoView = false) => {
    setSelectedId(id);
    if (scrollIntoView) {
      window.requestAnimationFrame(() => {
        rowRefs.current.get(id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }
  }, []);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const handleStreamKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (visibleEvents.length === 0) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const currentIdx = selectedEvent ? visibleEvents.findIndex(x => x.id === selectedEvent.id) : -1;
    const nextIdx = e.key === "ArrowDown"
      ? Math.min(visibleEvents.length - 1, currentIdx + 1)
      : Math.max(0, currentIdx <= 0 ? 0 : currentIdx - 1);
    const next = visibleEvents[nextIdx];
    if (next) selectEvent(next.id, true);
  };

  const lanes: Array<{ key: "input" | "model" | "tool"; label: string }> = [
    { key: "input", label: "输入" },
    { key: "model", label: "模型" },
    { key: "tool", label: "工具" },
  ];

  const playheadLeftPct = activeSegment
    ? Math.min(99.5, Math.max(0.2, activeSegment.leftPct + activeSegment.widthPct / 2))
    : null;

  return (
    <div
      className="at-traj-shell"
      data-fullscreen={fullscreen ? "true" : undefined}
      data-has-detail={selectedEvent ? "true" : undefined}
      role="region"
      aria-label="Agent 调用轨迹工作台"
    >
      {/* Top Toolbar */}
      <div className="at-traj-toolbar">
        <div className="at-traj-toolbar-left">
          <div className="at-scale-bar" role="group" aria-label="时间轴刻度与子调用开关">
            <button
              type="button"
              className="at-scale-btn"
              aria-pressed={scaleMode === "duration"}
              onClick={() => setScaleMode("duration")}
            >
              <Clock3 size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>时长</span>
            </button>
            <button
              type="button"
              className="at-scale-btn"
              aria-pressed={scaleMode === "turn"}
              onClick={() => setScaleMode("turn")}
            >
              <Layers size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>轮次</span>
            </button>
            <button
              type="button"
              className="at-scale-btn"
              aria-pressed={scaleMode === "call"}
              onClick={() => setScaleMode("call")}
            >
              <List size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>调用</span>
            </button>
            {auxCount > 0 && (
              <>
                <span className="at-toolbar-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="at-scale-btn"
                  aria-pressed={showSubcalls}
                  onClick={() => setShowSubcalls(v => !v)}
                >
                  <BranchDown size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>子调用</span>
                </button>
              </>
            )}
          </div>

          <div className="at-traj-quickfilters" role="group" aria-label="节点筛选">
            <button
              type="button"
              className="at-qf-btn"
              aria-pressed={filter === "all"}
              onClick={() => onFilterChange("all")}
            >
              全部
            </button>
            <button
              type="button"
              className="at-qf-btn"
              aria-pressed={filter === "interventions"}
              onClick={() => onFilterChange("interventions")}
            >
              系统引导/限制
            </button>
            <button
              type="button"
              className="at-qf-btn"
              aria-pressed={filter === "errors"}
              onClick={() => onFilterChange("errors")}
            >
              失败/拦截
            </button>
          </div>
        </div>

        <div className="at-traj-toolbar-right">
          <label className="at-search-box">
            <Search size={13} strokeWidth={1.6} aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="搜索"
              aria-label="搜索轨迹事件、工具或提示词"
            />
            {searchQuery && (
              <button
                type="button"
                className="at-search-clear"
                aria-label="清除搜索"
                onClick={() => setSearchQuery("")}
              >
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
          </label>

          <button
            type="button"
            className="at-fs-btn"
            aria-label={fullscreen ? "退出全屏轨迹视图" : "全屏查看调用轨迹"}
            title={fullscreen ? "退出全屏 (Esc)" : "全屏查看（左右分栏独立滚动）"}
            onClick={() => setFullscreen(v => !v)}
          >
            {fullscreen
              ? <Minimize size={13} strokeWidth={1.7} aria-hidden="true" />
              : <Maximize2 size={13} strokeWidth={1.7} aria-hidden="true" />}
            <span>{fullscreen ? "退出全屏" : "全屏"}</span>
          </button>
        </div>
      </div>

      {/* 3-Lane Swimlane Minimap */}
      {minimapSegments.length > 0 && (
        <div className="at-minimap" role="region" aria-label="调用时间轴概览泳道">
          <div className="at-minimap-lanes">
            {lanes.map(lane => (
              <div key={lane.key} className="at-mini-row">
                <span className="at-mini-label">{lane.label}</span>
                <div className="at-mini-track">
                  {minimapSegments
                    .filter(seg => seg.lane === lane.key)
                    .map(seg => (
                      <button
                        key={seg.eventId}
                        type="button"
                        className="at-mini-bar"
                        data-lane={seg.lane}
                        data-tone={seg.tone}
                        data-subcall={seg.isSubcall ? "true" : undefined}
                        data-error={seg.isError ? "true" : undefined}
                        data-active={selectedEvent?.id === seg.eventId ? "true" : undefined}
                        style={{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }}
                        title={seg.label}
                        aria-label={seg.label}
                        onClick={() => selectEvent(seg.eventId, true)}
                      />
                    ))}
                  {playheadLeftPct !== null && (
                    <span
                      className="at-playhead"
                      style={{ left: `${playheadLeftPct}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Master–Detail Body */}
      <div className="at-traj-body">
        <div
          className="at-traj-stream"
          role="listbox"
          aria-label="Chronological trajectory events"
          tabIndex={0}
          onKeyDown={handleStreamKeyDown}
        >
          {visibleEvents.length === 0 ? (
            <p className="at-traj-empty">当前筛选或搜索条件下没有匹配的轨迹记录。</p>
          ) : (
            visibleEvents.map(ev => {
              const isSelected = selectedEvent?.id === ev.id;
              return (
                <button
                  key={ev.id}
                  ref={node => {
                    if (node) rowRefs.current.set(ev.id, node);
                    else rowRefs.current.delete(ev.id);
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className="at-traj-row"
                  data-selected={isSelected ? "true" : undefined}
                  data-turn-start={ev.turnStart ? "true" : undefined}
                  data-tone={ev.tone}
                  data-category={ev.category}
                  onClick={() => selectEvent(ev.id, false)}
                >
                  <span className="at-gutter" aria-hidden="true">
                    {ev.turnStart
                      ? <span className="at-gutter-turn">第 {ev.turn} 轮</span>
                      : <span className="at-gutter-dot">•</span>}
                  </span>

                  <span
                    className="at-role-pill"
                    data-category={ev.category}
                    data-tone={ev.tone}
                  >
                    {ev.badgeLabel}
                  </span>

                  <span className="at-row-content">
                    {ev.category === "tool" ? (
                      <>
                        <code className="at-row-toolname">{ev.title}</code>
                        <span className="at-row-args">{singleLinePreview(ev.tool?.args ?? "{}", 85)}</span>
                        <span className="at-row-obs">{singleLinePreview(ev.tool?.observation ?? "", 95)}</span>
                      </>
                    ) : (
                      <>
                        {ev.subTag && (
                          <span className="at-row-subtag" data-tone={ev.tone}>{ev.subTag}</span>
                        )}
                        <span className="at-row-text">{ev.previewPrimary}</span>
                      </>
                    )}
                  </span>

                  <span className="at-row-flags">
                    {ev.category === "tool" && ev.subTag && (
                      <span className="at-row-flag" data-tone={ev.tone}>{ev.subTag}</span>
                    )}
                    {ev.durationMs != null && ev.durationMs > 0 && (
                      <span className="at-row-dur">{fmtMs(ev.durationMs)}</span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {selectedEvent && (
          <TrajectoryDetailDrawer
            event={selectedEvent}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen(v => !v)}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>
    </div>
  );
}

/* ─────────────────── Right / Docked Event Detail Inspector ─────────────────── */

function TrajectoryDetailDrawer({
  event,
  fullscreen,
  onToggleFullscreen,
  onClose,
}: {
  event: TrajectoryEvent;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
}) {
  const [subTabState, setSubTabState] = useState<{ eventId: string; tab: string }>({ eventId: "", tab: "overview" });
  const activeSubTab = subTabState.eventId === event.id ? subTabState.tab : "overview";
  const setSubTab = (tab: string) => setSubTabState({ eventId: event.id, tab });

  const turnLabel = event.turn > 0 ? `第 ${event.turn} 轮 · 第 ${event.seq} 步` : `会话起点 · 第 ${event.seq} 步`;

  const subTabs: Array<{ id: string; label: string }> = useMemo(() => {
    if (event.category === "tool") {
      return [
        { id: "overview", label: "概述" },
        { id: "args", label: "参数" },
        { id: "result", label: "结果" },
        { id: "schema", label: "Schema" },
        { id: "timing", label: "计时" },
      ];
    }
    if (event.category === "system") {
      return [
        { id: "overview", label: "概述" },
        { id: "prompt", label: "提示词" },
        ...(event.promptContext?.tools?.length ? [{ id: "tools", label: `工具清单 (${event.promptContext.tools.length})` }] : []),
        ...(event.promptContext?.nudgePrompt ? [{ id: "nudge", label: "催促模板" }] : []),
      ];
    }
    if (event.category === "user") {
      return [
        { id: "overview", label: "概述" },
        { id: "raw", label: "完整载荷" },
      ];
    }
    if (event.category === "context") {
      return [
        { id: "overview", label: "概述" },
        ...(event.step?.guidance?.budgetState ? [{ id: "budget", label: "预算状态" }] : []),
      ];
    }
    return [
      { id: "overview", label: "概述" },
      ...(event.step?.thinking.trim() ? [{ id: "thinking", label: "思考链" }] : []),
      ...(event.step?.text.trim() || event.step?.error ? [{ id: "output", label: "输出" }] : []),
      ...(event.promptContext || event.step?.guidance ? [{ id: "guidance", label: "引导与限制" }] : []),
      { id: "timing", label: "计时" },
    ];
  }, [event]);

  return (
    <aside className="at-traj-detail" aria-label="轨迹节点详情检查器">
      <div className="at-detail-head">
        <div className="at-detail-title">
          <span className="at-role-pill" data-category={event.category} data-tone={event.tone}>
            {event.badgeLabel}
          </span>
          <span className="at-detail-pos">{turnLabel}</span>
          {event.subTag && (
            <span className="at-row-flag" data-tone={event.tone}>{event.subTag}</span>
          )}
        </div>
        <div className="at-detail-head-actions">
          <button
            type="button"
            className="at-detail-icon-btn"
            aria-label={fullscreen ? "退出全屏" : "全屏查看"}
            title={fullscreen ? "退出全屏" : "全屏查看"}
            onClick={onToggleFullscreen}
          >
            {fullscreen
              ? <Minimize size={13} strokeWidth={1.7} aria-hidden="true" />
              : <Maximize2 size={13} strokeWidth={1.7} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="at-detail-icon-btn"
            aria-label="关闭详情面板"
            title="关闭详情"
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="at-detail-tabs" role="tablist" aria-label="节点详情视图">
        {subTabs.map(t => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeSubTab === t.id}
            className="at-detail-tab"
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="at-detail-body">
        {event.category === "tool" && <ToolDetailBody event={event} tab={activeSubTab} />}
        {event.category === "system" && <SystemDetailBody event={event} tab={activeSubTab} />}
        {event.category === "user" && <UserDetailBody event={event} tab={activeSubTab} />}
        {event.category === "context" && <ContextDetailBody event={event} tab={activeSubTab} />}
        {(event.category === "thinking" || event.category === "assistant" || event.category === "subcall") && (
          <ModelDetailBody event={event} tab={activeSubTab} />
        )}
      </div>
    </aside>
  );
}

function DetailSection({
  title,
  copyText,
  children,
}: {
  title: string;
  copyText?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="at-detail-sec">
      <div className="at-detail-sec-head">
        <h5>{title}</h5>
        {copyText !== undefined && copyText.length > 0 && (
          <CopyIconButton text={copyText} compact label={`复制${title}`} />
        )}
      </div>
      {children}
    </section>
  );
}

function ToolDetailBody({ event, tab }: { event: TrajectoryEvent; tab: string }) {
  const tool = event.tool!;
  const harness = tool.harness;
  const spec = event.toolSpec;

  const statusText = harness?.gateLabel
    ? `${tool.error ? "失败" : "跳过"} · ${harness.gateLabel}`
    : tool.error
      ? "失败"
      : "已完成";

  const schemaObj = spec
    ? {
        name: spec.name,
        description: spec.description,
        requiredParams: spec.requiredParams ?? [],
        concurrent: Boolean(spec.concurrent),
        strict: spec.strict !== false,
      }
    : {
        name: tool.name,
        concurrent: Boolean(tool.concurrent),
        note: "当前工具声明未在 Prompt Context 工具表中显式附带。",
      };
  const schemaRaw = JSON.stringify(schemaObj, null, 2);

  if (tab === "args") {
    return (
      <DetailSection title="入参 (Arguments)" copyText={tool.args || "{}"}>
        <JsonValueView raw={tool.args || "{}"} label={`${tool.name} 入参`} />
      </DetailSection>
    );
  }

  if (tab === "result") {
    return (
      <>
        {harness?.resultTruncatedForModel && (
          <div className="at-guide-block" data-tone="warn">
            <div className="at-guide-text">
              {harness.originalObservationChars != null
                ? `工具原始返回 ${fmtNum(harness.originalObservationChars)} 字符，模型窗口截断至 ${fmtNum(harness.modelResultLimitChars)} 字符并附带 Result cut 提示。`
                : `工具返回超出模型窗口上限${harness.modelResultLimitChars != null ? `（${fmtNum(harness.modelResultLimitChars)} 字符）` : ""}，系统已截断并附带 Result cut 提示。`}
            </div>
          </div>
        )}
        <DetailSection title="返回结果 (Observation)" copyText={tool.observation}>
          <pre className="at-prompt-pre" role="region" aria-label={`${tool.name} 返回结果`} tabIndex={0}>
            <code>{tool.observation || "（无输出）"}</code>
          </pre>
        </DetailSection>
      </>
    );
  }

  if (tab === "schema") {
    return (
      <DetailSection title="工具 Schema 与调用约束" copyText={schemaRaw}>
        {spec?.description && (
          <p className="at-detail-desc">{spec.description}</p>
        )}
        <JsonValueView raw={schemaRaw} label={`${tool.name} Schema`} />
      </DetailSection>
    );
  }

  if (tab === "timing") {
    return (
      <dl className="at-kv-list">
        <dt>工具名称</dt>
        <dd><code className="ra-mono">{tool.name}</code></dd>
        <dt>开始时间</dt>
        <dd>{fmtTimestampFull(tool.startedAt ?? event.startedAt)}</dd>
        <dt>执行耗时</dt>
        <dd>{fmtMs(tool.durationMs)}</dd>
        <dt>并发标志</dt>
        <dd>{tool.concurrent ? "并发Batch（只读安全）" : "串行执行"}</dd>
        {harness?.terminated && (
          <>
            <dt>终止控制</dt>
            <dd>本轮后触发系统 terminate 结算会话</dd>
          </>
        )}
      </dl>
    );
  }

  // "overview" (matches DeepSeek Harness right inspector layout)
  return (
    <>
      <dl className="at-kv-list">
        <dt>层级</dt>
        <dd>助手消息 · <code className="ra-mono">{tool.name}</code></dd>
        <dt>状态</dt>
        <dd>
          <span className="at-step-flag" data-tone={tool.error ? "error" : harness?.resultTruncatedForModel ? "warn" : "ok"}>
            {statusText}
          </span>
        </dd>
      </dl>

      {harness?.resultTruncatedForModel && (
        <div className="at-guide-block" data-tone="warn">
          <div className="at-guide-text">
            {harness.originalObservationChars != null
              ? `工具原始返回 ${fmtNum(harness.originalObservationChars)} 字符，模型窗口截断至 ${fmtNum(harness.modelResultLimitChars)} 字符。`
              : `工具返回超出模型窗口上限${harness.modelResultLimitChars != null ? `（${fmtNum(harness.modelResultLimitChars)} 字符）` : ""}，已附带 Result cut 提示。`}
          </div>
        </div>
      )}

      <DetailSection title="参数" copyText={tool.args || "{}"}>
        <JsonValueView raw={tool.args || "{}"} label={`${tool.name} 参数`} />
      </DetailSection>

      <DetailSection title="结果" copyText={tool.observation}>
        <pre className="at-prompt-pre" role="region" aria-label={`${tool.name} 结果`} tabIndex={0}>
          <code>{tool.observation || "（无返回）"}</code>
        </pre>
      </DetailSection>

      <DetailSection title="Schema" copyText={schemaRaw}>
        <div className="at-detail-kv-inline">
          <strong>{tool.name}</strong>
          {spec?.description && <p className="at-detail-desc">{spec.description}</p>}
        </div>
        <JsonValueView raw={schemaRaw} label={`${tool.name} Schema`} />
      </DetailSection>

      <DetailSection title="计时">
        <dl className="at-kv-list">
          <dt>开始时间</dt>
          <dd>{fmtTimestampFull(tool.startedAt ?? event.startedAt)}</dd>
          <dt>时长</dt>
          <dd>{fmtMs(tool.durationMs)}</dd>
        </dl>
      </DetailSection>
    </>
  );
}

function SystemDetailBody({ event, tab }: { event: TrajectoryEvent; tab: string }) {
  const ctx = event.promptContext;
  if (!ctx) return <p className="text-sm text-muted-foreground">暂无系统上下文数据。</p>;

  const headings = extractPromptHeadings(ctx.systemPrompt);
  const limitEntries = buildLimitEntries(ctx.limits, ctx.tools?.length ?? 0);

  if (tab === "prompt") {
    return (
      <DetailSection title={`System Prompt · ${fmtNum(ctx.systemPromptChars ?? ctx.systemPrompt.length)} 字符`} copyText={ctx.systemPrompt}>
        {headings.length > 0 && (
          <div className="at-prompt-headings">
            {headings.map(h => <span key={h} className="at-heading-chip">{h}</span>)}
          </div>
        )}
        <pre className="at-prompt-pre at-prompt-pre-tall" role="region" aria-label="系统提示词全文" tabIndex={0}>
          <code>{ctx.systemPrompt}</code>
        </pre>
      </DetailSection>
    );
  }

  if (tab === "tools") {
    return (
      <DetailSection title={`允许调用工具清单 (${ctx.tools?.length ?? 0})`}>
        <div className="at-detail-tools-list">
          {(ctx.tools ?? []).map(t => (
            <div key={t.name} className="at-detail-tool-item">
              <div className="at-detail-tool-top">
                <code className="ra-mono text-xs font-semibold">{t.name}</code>
                <span className="text-[11px] text-muted-foreground">
                  {t.concurrent ? "并发" : "串行"} · {t.strict === false ? "开放" : "严格"}
                </span>
              </div>
              {t.requiredParams?.length ? (
                <div className="text-[11px] text-muted-foreground">
                  必填：<code className="ra-mono">{t.requiredParams.join(", ")}</code>
                </div>
              ) : null}
              <p className="at-detail-desc">{t.description}</p>
            </div>
          ))}
        </div>
      </DetailSection>
    );
  }

  if (tab === "nudge") {
    return (
      <DetailSection title={`无工具调用催促模板 (最多 ${ctx.limits?.maxQuietTurns ?? 2} 次)`} copyText={ctx.nudgePrompt ?? ""}>
        <div className="at-guide-block" data-tone="warn">
          <div className="at-guide-text">{ctx.nudgePrompt}</div>
        </div>
      </DetailSection>
    );
  }

  return (
    <>
      <dl className="at-kv-list">
        <dt>阶段标识</dt>
        <dd><code className="ra-mono">{ctx.phase}</code></dd>
        <dt>采集来源</dt>
        <dd>
          <span className="at-step-flag" data-tone={ctx.source === "captured" ? "ok" : "warn"}>
            {ctx.source === "captured" ? "运行时实录" : "按代码规则模板还原"}
          </span>
        </dd>
        {ctx.model && (
          <>
            <dt>模型 / 推理</dt>
            <dd><code className="ra-mono">{ctx.model}</code>{ctx.effort ? ` · ${ctx.effort}` : ""}</dd>
          </>
        )}
      </dl>

      {limitEntries.length > 0 && (
        <DetailSection title="Harness 硬限制与约束规则">
          <dl className="at-limit-grid">
            {limitEntries.map((entry, idx) => (
              <div key={`${entry.label}:${idx}`} className="at-limit-item">
                <dt>{entry.label}</dt>
                <dd>{entry.value}</dd>
              </div>
            ))}
          </dl>
        </DetailSection>
      )}

      <DetailSection title={`系统提示词 (${fmtNum(ctx.systemPromptChars ?? ctx.systemPrompt.length)} 字符)`} copyText={ctx.systemPrompt}>
        {headings.length > 0 && (
          <div className="at-prompt-headings">
            {headings.map(h => <span key={h} className="at-heading-chip">{h}</span>)}
          </div>
        )}
        <pre className="at-prompt-pre" role="region" aria-label="系统提示词预览" tabIndex={0}>
          <code>{ctx.systemPrompt}</code>
        </pre>
      </DetailSection>
    </>
  );
}

function UserDetailBody({ event, tab }: { event: TrajectoryEvent; tab: string }) {
  const opening = event.promptContext?.openingPrompt;
  const userPayload = event.step?.guidance?.userPrompt;
  const raw = opening ?? userPayload ?? "";
  const preview = event.openingPreview ?? (opening ? parseOpeningPreview(opening) : null);

  if (tab === "raw") {
    return (
      <DetailSection title="完整输入载荷" copyText={preview?.formatted ?? raw}>
        <JsonValueView raw={preview?.formatted ?? raw} label="完整输入载荷" />
      </DetailSection>
    );
  }

  return (
    <>
      {preview?.firstDirective && (
        <div className="at-first-callout">
          <span className="at-guide-tag">首轮核心指令 (first)</span>
          <p>{preview.firstDirective}</p>
        </div>
      )}
      <DetailSection title={opening ? "初始任务引导 (Opening Prompt)" : "阶段输入载荷 (User Payload)"} copyText={preview?.formatted ?? raw}>
        <JsonValueView raw={preview?.formatted ?? raw} label="输入载荷" />
      </DetailSection>
    </>
  );
}

function ContextDetailBody({ event, tab }: { event: TrajectoryEvent; tab: string }) {
  const step = event.step;
  const budgetState = step?.guidance?.budgetState;
  const cmp = event.compaction;
  const ge = event.guidanceEvent;

  if (tab === "budget" && budgetState) {
    return (
      <DetailSection title="当前轮次系统预算与上下文快照">
        <dl className="at-kv-list">
          <dt>轮次</dt>
          <dd>{budgetState.turn}{budgetState.maxTurns != null ? ` / ${budgetState.maxTurns}` : ""}{budgetState.turnsRemaining != null ? `（剩余 ${budgetState.turnsRemaining} 轮）` : ""}</dd>
          {budgetState.elapsedMs != null && (
            <>
              <dt>累计运行时长</dt>
              <dd>{fmtMs(budgetState.elapsedMs)}{budgetState.wallMs != null ? ` / ${fmtMs(budgetState.wallMs)}` : ""}</dd>
            </>
          )}
          {budgetState.messagesCount != null && (
            <>
              <dt>上下文体量</dt>
              <dd>{budgetState.messagesCount} 条消息{budgetState.contextChars != null ? `（${fmtNum(budgetState.contextChars)} 字符）` : ""}</dd>
            </>
          )}
          {budgetState.spentTokens != null && (
            <>
              <dt>Token 累计</dt>
              <dd>{fmtNum(budgetState.spentTokens)}{budgetState.maxTokens != null ? ` / ${fmtNum(budgetState.maxTokens)}` : ""}</dd>
            </>
          )}
          <dt>控制状态</dt>
          <dd>
            {budgetState.capped ? "触发配额熔断 (capped)" : budgetState.lastRound ? "标记最后回合 (lastRound)" : "正常预算内"}
          </dd>
        </dl>
      </DetailSection>
    );
  }

  return (
    <>
      <dl className="at-kv-list">
        <dt>触发类型</dt>
        <dd>{event.title}</dd>
        <dt>注入时机</dt>
        <dd>{ge?.timing === "before" || cmp ? "模型请求前 (beforeRequest)" : ge?.timing === "during" ? "工具阶段执行中" : "工具返回 / 响应后"}</dd>
        {step?.guidance?.source && (
          <>
            <dt>数据来源</dt>
            <dd>{step.guidance.source === "captured" ? "运行时实录" : "按规则模板还原"}</dd>
          </>
        )}
      </dl>

      {cmp && (
        <div className="at-guide-block" data-tone="warn">
          <div className="at-guide-head">
            <span className="at-guide-tag">上下文压缩 · {cmp.reason}（{cmp.entries} 条）</span>
          </div>
          {cmp.instructions && (
            <p className="text-xs text-muted-foreground mb-2">压缩指令：{cmp.instructions}</p>
          )}
          {cmp.summaryText && (
            <DetailSection title={`注入模型的压缩摘要 · ${fmtNum(cmp.summaryText.length)} 字符`} copyText={cmp.summaryText}>
              <pre className="at-prompt-pre" role="region" aria-label="上下文压缩摘要" tabIndex={0}>
                <code>{cmp.summaryText}</code>
              </pre>
            </DetailSection>
          )}
        </div>
      )}

      {ge && !cmp && (
        <DetailSection title="系统引导 / 限制内容" copyText={ge.text}>
          <div className="at-guide-block" data-tone={ge.tone ?? "info"}>
            <div className="at-guide-text">{ge.text}</div>
          </div>
        </DetailSection>
      )}
    </>
  );
}

function ModelDetailBody({ event, tab }: { event: TrajectoryEvent; tab: string }) {
  const step = event.step!;
  const ctx = event.promptContext;

  if (tab === "thinking") {
    return (
      <DetailSection title={`思考过程 · ${fmtNum(step.thinking.length)} 字符`} copyText={step.thinking}>
        <pre className="at-prompt-pre at-prompt-pre-tall" role="region" aria-label="模型思考链" tabIndex={0}>
          <code>{step.thinking}</code>
        </pre>
      </DetailSection>
    );
  }

  if (tab === "output") {
    return (
      <>
        {step.error && (
          <div className="at-guide-block" data-tone="error">
            <div className="at-guide-text">{step.error}</div>
          </div>
        )}
        {step.text.trim() && (
          <DetailSection title={`模型可见输出 · ${fmtNum(step.text.length)} 字符`} copyText={step.text}>
            <pre className="at-prompt-pre at-prompt-pre-tall" role="region" aria-label="模型可见输出" tabIndex={0}>
              <code>{step.text}</code>
            </pre>
          </DetailSection>
        )}
      </>
    );
  }

  if (tab === "guidance") {
    return (
      <>
        {ctx && (
          <DetailSection title={`系统引导提示词 (${ctx.source === "captured" ? "实录" : "模板还原"})`} copyText={ctx.systemPrompt}>
            <pre className="at-prompt-pre" role="region" aria-label="系统提示词" tabIndex={0}>
              <code>{ctx.systemPrompt}</code>
            </pre>
          </DetailSection>
        )}
        {step.guidance?.userPrompt && (
          <DetailSection title="本步输入载荷 (User Payload)" copyText={step.guidance.userPrompt}>
            <JsonValueView raw={step.guidance.userPrompt} label="本步输入载荷" />
          </DetailSection>
        )}
        {(step.guidance?.events ?? []).map((ev, idx) => (
          <div key={idx} className="at-guide-block" data-tone={ev.tone ?? "info"}>
            <div className="at-guide-head">
              <span className="at-guide-tag">{ev.label}</span>
            </div>
            <div className="at-guide-text">{ev.text}</div>
          </div>
        ))}
      </>
    );
  }

  if (tab === "timing") {
    return (
      <dl className="at-kv-list">
        <dt>模型 / 推理档位</dt>
        <dd><code className="ra-mono">{step.model ?? "—"}</code>{step.effort ? ` · ${step.effort}` : ""}</dd>
        <dt>开始时间</dt>
        <dd>{fmtTimestampFull(step.startedAt)}</dd>
        <dt>结束时间</dt>
        <dd>{fmtTimestampFull(step.endedAt)}</dd>
        <dt>LLM 耗时 / 总耗时</dt>
        <dd>{fmtMs(step.llmDurationMs)} / {fmtMs(step.totalDurationMs)}</dd>
        <dt>Token 明细</dt>
        <dd>
          入 {fmtNum(step.usage.inputTokens)}（缓存 {fmtNum(step.usage.cachedTokens)}）· 出 {fmtNum(step.usage.outputTokens)}
          {step.usage.reasoningTokens !== null ? ` · 思考 ${fmtNum(step.usage.reasoningTokens)}` : ""}
        </dd>
      </dl>
    );
  }

  // "overview"
  return (
    <>
      <dl className="at-kv-list">
        <dt>阶段 / 模型</dt>
        <dd>
          <code className="ra-mono">{step.phase}</code>
          {step.model ? ` · ${step.model}` : ""}
          {step.effort ? ` (${step.effort})` : ""}
        </dd>
        <dt>Token / 耗时</dt>
        <dd>{fmtNum(step.usage.totalTokens)} tok · {fmtMs(step.totalDurationMs)}</dd>
        {step.stopReason && (
          <>
            <dt>结束原因</dt>
            <dd><code className="ra-mono">{step.stopReason}</code></dd>
          </>
        )}
      </dl>

      {step.error && (
        <div className="at-guide-block" data-tone="error">
          <div className="at-guide-text">{step.error}</div>
        </div>
      )}

      {event.category === "thinking" && step.thinking.trim() && (
        <DetailSection title="思考链正文" copyText={step.thinking}>
          <pre className="at-prompt-pre" role="region" aria-label="思考链正文" tabIndex={0}>
            <code>{step.thinking}</code>
          </pre>
        </DetailSection>
      )}

      {event.category !== "thinking" && step.text.trim() && (
        <DetailSection title="模型输出" copyText={step.text}>
          <pre className="at-prompt-pre" role="region" aria-label="模型输出" tabIndex={0}>
            <code>{step.text}</code>
          </pre>
        </DetailSection>
      )}

      {event.category === "subcall" && ctx && (
        <DetailSection title="独立审校系统 Prompt" copyText={ctx.systemPrompt}>
          <pre className="at-prompt-pre" role="region" aria-label="审校系统提示词" tabIndex={0}>
            <code>{ctx.systemPrompt}</code>
          </pre>
        </DetailSection>
      )}
    </>
  );
}

/* ─────────────────── System Prompts & Harness Limits Tab ─────────────────── */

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
  const limitsLine = useMemo(() => summarizeLimitsLine(ctx), [ctx]);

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
          {limitsLine && <span>· {limitsLine}</span>}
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
            <CopyIconButton text={ctx.systemPrompt} label="复制 System" />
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
              <CopyIconButton text={openingPreview.formatted} label="复制 Opening" />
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
