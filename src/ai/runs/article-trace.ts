import type {
  ArticleTraceDocument,
  ArticleTraceKind,
  TraceChildSummary,
  TraceInterventionSummary,
  TracePromptContext,
  TracePromptFidelity,
  TraceStep,
  TraceTokenUsage,
  TraceToolHarnessMeta,
  TraceToolStat,
} from "./article-trace-contract.ts";

export type AiUsageTraceRow = {
  at: string;
  stage: string;
  provider: string;
  model: string;
  reasoning: string | null;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  reasoning_tokens: number | null;
  duration_ms: number;
  outcome: string;
  search_calls: number;
};

export type BuildArticleTraceInput = {
  traceId: string;
  runId: string;
  articleKind: ArticleTraceKind;
  ticker: string | null;
  articleKey: string;
  articleVersion?: string | null;
  subjectLabel?: string | null;
  profile?: string | null;
  mode?: string | null;
  status: string;
  settledBy?: string | null;
  model?: string | null;
  effort?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  reviewRounds?: number;
  renderRounds?: number;
  sectionsRead?: number;
  charsRead?: number;
  blocks?: number;
  degraded?: string[];
  fidelity?: "full" | "legacy";
  legacyNote?: string;
  promptFidelity?: TracePromptFidelity;
  promptContexts?: TracePromptContext[];
  steps: TraceStep[];
  auxCalls?: TraceStep[];
  childTraces?: TraceChildSummary[];
  totalDurationMs?: number;
};

export function classifyToolHarnessGate(
  toolName: string,
  observation: string,
): Pick<TraceToolHarnessMeta, "gateCategory" | "gateLabel"> | null {
  const obs = observation.trim();
  if (obs.startsWith("Not run: the analysis is already settled.")) {
    return { gateCategory: "already-settled", gateLabel: "已结算跳过" };
  }
  if (obs.startsWith("Not run: at most ")) {
    return { gateCategory: "calls-per-turn", gateLabel: "超出单轮调用上限" };
  }
  if (obs.startsWith('There is no tool "')) {
    return { gateCategory: "unknown-tool", gateLabel: "工具不在白名单" };
  }
  if (obs.startsWith("The arguments do not match ")) {
    return { gateCategory: "schema-invalid", gateLabel: "参数 Schema 拦截" };
  }
  if (obs.includes(" took longer than ")) {
    return { gateCategory: "timeout", gateLabel: "工具超时限制" };
  }
  if (
    obs.startsWith("No web searches are left")
    || /allowance exhausted|quota|limit reached/i.test(obs)
  ) {
    return { gateCategory: "quota-exhausted", gateLabel: "配额上限拦截" };
  }
  if (obs.startsWith("Not published yet. The evidence review found problems")) {
    return { gateCategory: "review-content", gateLabel: "独立内容审校退回" };
  }
  if (obs.startsWith("Not published yet. The independent filing audit found problems")) {
    return { gateCategory: "review-semantic", gateLabel: "全文语义审计退回" };
  }
  if (obs.startsWith("Not published yet. The rendered report has problems")) {
    return { gateCategory: "review-render", gateLabel: "渲染与视觉质检退回" };
  }
  if (
    obs.startsWith("Not published:")
    || obs.startsWith("Not published yet:")
    || obs.startsWith("Write the required blocks first:")
  ) {
    return { gateCategory: "precheck", gateLabel: "发布前置闸门拦截" };
  }
  if (
    obs.includes("not saved. Fix and write again:")
    || obs.startsWith("Block ids are lowercase")
    || obs.startsWith("A document holds at most")
    || obs.startsWith("Submit the complete report")
    || obs.includes("is being rewritten from scratch")
  ) {
    return { gateCategory: "validation", gateLabel: "区块结构与引用校验拦截" };
  }
  if (obs.startsWith("Not run:")) {
    return { gateCategory: "policy-pre", gateLabel: "策略前置拦截" };
  }
  void toolName;
  return { gateCategory: "policy-post", gateLabel: "工具校验拒绝" };
}

export function isBudgetLineEscalated(budgetLine: string, turnsRemaining?: number | null): boolean {
  if (turnsRemaining != null && turnsRemaining <= 5) return true;
  return /Finish now|Submit the complete report|Write the blocks now|Batch every remaining|budget is almost spent|provider-request limit/i.test(budgetLine);
}

export function summarizeInterventions(steps: readonly TraceStep[]): TraceInterventionSummary {
  let nudges = 0;
  let escalations = 0;
  let truncations = 0;
  let gateBlocks = 0;
  let compactions = 0;
  let limitStops = 0;

  for (const step of steps) {
    const events = step.guidance?.events ?? [];
    const afterNudges = events.filter(e => e.kind === "nudge" && e.timing === "after").length;
    const beforeNudges = events.filter(e => e.kind === "nudge" && e.timing === "before").length;
    nudges += afterNudges > 0 ? afterNudges : beforeNudges;

    if (step.guidance?.budgetEscalated || events.some(e => e.kind === "budget-escalation")) {
      escalations += 1;
    }

    const toolTruncations = step.tools.filter(t => t.harness?.resultTruncatedForModel).length;
    const eventTruncations = events.filter(e => e.kind === "truncation").length;
    truncations += toolTruncations > 0 ? toolTruncations : eventTruncations;

    const toolGates = step.tools.filter(t => Boolean(t.harness?.gateCategory)).length;
    const eventGates = events.filter(e => e.kind === "harness-gate").length;
    gateBlocks += toolGates > 0 ? toolGates : eventGates;

    compactions += step.compactions?.length ?? 0;

    if (events.some(e => e.kind === "limit-hit" || (e.kind === "terminate" && e.tone === "error"))) {
      limitStops += 1;
    }
  }

  return { nudges, escalations, truncations, gateBlocks, compactions, limitStops };
}

export const emptyUsage = (): TraceTokenUsage => ({
  inputTokens: 0,
  cachedTokens: 0,
  uncachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: null,
  cacheWriteTokens: 0,
  totalTokens: 0,
});

export function normalizeUsage(partial: Partial<TraceTokenUsage>): TraceTokenUsage {
  const inputTokens = Math.max(0, Math.round(partial.inputTokens ?? 0));
  const cachedTokens = Math.max(0, Math.round(partial.cachedTokens ?? 0));
  const cacheWriteTokens = Math.max(0, Math.round(partial.cacheWriteTokens ?? 0));
  const uncachedInputTokens = partial.uncachedInputTokens !== undefined
    ? Math.max(0, Math.round(partial.uncachedInputTokens))
    : Math.max(0, inputTokens - cachedTokens);
  const outputTokens = Math.max(0, Math.round(partial.outputTokens ?? 0));
  const reasoningTokens = partial.reasoningTokens !== undefined && partial.reasoningTokens !== null && Number.isFinite(partial.reasoningTokens)
    ? Math.max(0, Math.round(partial.reasoningTokens))
    : null;
  const totalTokens = partial.totalTokens !== undefined
    ? Math.max(0, Math.round(partial.totalTokens))
    : inputTokens + outputTokens;
  return {
    inputTokens,
    cachedTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens,
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    totalTokens,
  };
}

export function sumUsage(list: readonly TraceTokenUsage[]): TraceTokenUsage {
  let inputTokens = 0;
  let cachedTokens = 0;
  let uncachedInputTokens = 0;
  let outputTokens = 0;
  let cacheWriteTokens = 0;
  let totalTokens = 0;
  let reasoningSum: number | null = null;
  for (const item of list) {
    inputTokens += item.inputTokens;
    cachedTokens += item.cachedTokens;
    uncachedInputTokens += item.uncachedInputTokens;
    outputTokens += item.outputTokens;
    cacheWriteTokens += item.cacheWriteTokens ?? 0;
    totalTokens += item.totalTokens;
    if (item.reasoningTokens !== null && item.reasoningTokens !== undefined) {
      reasoningSum = (reasoningSum ?? 0) + item.reasoningTokens;
    }
  }
  return {
    inputTokens,
    cachedTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens: reasoningSum,
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    totalTokens,
  };
}

export function buildToolStats(steps: readonly TraceStep[]): TraceToolStat[] {
  const grouped = new Map<string, {
    calls: number;
    errors: number;
    timedCount: number;
    totalDurationMs: number;
    maxDurationMs: number;
  }>();
  let knownTotalToolMs = 0;

  for (const step of steps) {
    for (const tool of step.tools) {
      const current = grouped.get(tool.name) ?? {
        calls: 0,
        errors: 0,
        timedCount: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
      };
      current.calls += 1;
      if (tool.error) current.errors += 1;
      if (typeof tool.durationMs === "number" && Number.isFinite(tool.durationMs) && tool.durationMs >= 0) {
        const ms = Math.round(tool.durationMs);
        current.timedCount += 1;
        current.totalDurationMs += ms;
        if (ms > current.maxDurationMs) current.maxDurationMs = ms;
        knownTotalToolMs += ms;
      }
      grouped.set(tool.name, current);
    }
  }

  const stats: TraceToolStat[] = [];
  for (const [name, g] of grouped.entries()) {
    const hasTiming = g.timedCount > 0;
    stats.push({
      name,
      calls: g.calls,
      errors: g.errors,
      totalDurationMs: hasTiming ? g.totalDurationMs : null,
      avgDurationMs: hasTiming ? Math.round(g.totalDurationMs / g.timedCount) : null,
      maxDurationMs: hasTiming ? g.maxDurationMs : null,
      shareOfToolTimePct: hasTiming && knownTotalToolMs > 0
        ? Math.round((g.totalDurationMs / knownTotalToolMs) * 1000) / 10
        : null,
    });
  }

  return stats.sort((a, b) => {
    const durDiff = (b.totalDurationMs ?? -1) - (a.totalDurationMs ?? -1);
    if (durDiff !== 0) return durDiff;
    const callsDiff = b.calls - a.calls;
    return callsDiff !== 0 ? callsDiff : a.name.localeCompare(b.name);
  });
}

export function auxCallsFromUsageRows(
  rows: readonly AiUsageTraceRow[],
  options: { excludeStages?: readonly RegExp[]; excludeModels?: readonly string[]; stepOffset?: number } = {},
): TraceStep[] {
  const excludedModels = new Set(options.excludeModels ?? []);
  const filtered = rows.filter(row => {
    if (excludedModels.has(row.model)) return false;
    if (options.excludeStages?.some(pattern => pattern.test(row.stage))) return false;
    return true;
  });
  const offset = options.stepOffset ?? 1;
  return filtered.map((row, idx) => {
    const startedMs = Date.parse(row.at);
    const durationMs = Math.max(0, Math.round(row.duration_ms));
    const endedAt = Number.isFinite(startedMs) ? new Date(startedMs + durationMs).toISOString() : row.at;
    return {
      step: offset + idx,
      phase: row.stage,
      label: auxStageLabel(row.stage),
      kind: "aux-model",
      model: row.model,
      provider: row.provider,
      effort: row.reasoning,
      startedAt: row.at,
      endedAt,
      llmDurationMs: durationMs,
      toolDurationMs: 0,
      totalDurationMs: durationMs,
      stopReason: row.outcome === "ok" ? "stop" : row.outcome,
      ...(row.outcome !== "ok" ? { error: row.outcome } : {}),
      usage: normalizeUsage({
        inputTokens: row.input_tokens,
        cachedTokens: row.cached_tokens,
        outputTokens: row.output_tokens,
        reasoningTokens: row.reasoning_tokens,
      }),
      thinking: "",
      ...(row.provider === "openai"
        ? { thinkingUnavailableReason: "该审校模型接口仅返回推理 Token 计数，不提供原始思维链文本" }
        : { thinkingUnavailableReason: "该辅助调用仅记录模型用量指标，未保留原始思维链" }),
      text: "",
      tools: [],
    };
  });
}

function auxStageLabel(stage: string): string {
  if (stage === "analysis-challenge") return "研究中的独立质疑";
  if (stage.startsWith("analysis-search-")) return "核查反证 · 第 " + stage.slice("analysis-search-".length) + " 轮";
  if (stage.startsWith("analysis-review-")) return "独立审查 · 第 " + stage.slice("analysis-review-".length) + " 轮";
  if (stage.startsWith("artifact-review-")) return `区块内容审校 (${stage.slice("artifact-review-".length)})`;
  if (stage.startsWith("filing-block-audit-")) return `区块语义与计算审计 (${stage.slice("filing-block-audit-".length)})`;
  if (stage === "filing-consistency-audit") return "跨区块口径与结论一致性审计";
  if (stage === "filing-omission-audit") return "当期漏项与否定披露审计";
  if (stage.startsWith("artifact-arbiter-")) return `审校裁决 (${stage.slice("artifact-arbiter-".length)})`;
  if (stage === "filing-semantic-audit") return "全文语义与一致性审计";
  if (stage === "artifact-visual") return "浏览器多视口视觉质检";
  if (stage.startsWith("artifact-designer")) return "舞台视觉设计子代理";
  if (stage.startsWith("artifact-visual-qa")) return "视觉质检子代理";
  if (stage === "topic-router") return "披露路由分类";
  if (stage === "earnings-release-questions") return "业绩会追踪问题核验";
  if (stage === "memory-extract") return "公司记忆抽取";
  return stage;
}

export function buildArticleTrace(input: BuildArticleTraceInput): ArticleTraceDocument {
  const steps = input.steps;
  const auxCalls = input.auxCalls ?? [];
  const allSteps = [...steps, ...auxCalls];
  const toolStats = buildToolStats(steps);

  const llmDurationMs = steps.reduce((sum, s) => sum + Math.max(0, Math.round(s.llmDurationMs)), 0);
  const stepToolMs = steps.reduce((sum, s) => sum + Math.max(0, Math.round(s.toolDurationMs)), 0);
  const timedToolsMs = toolStats.reduce((sum, t) => sum + (t.totalDurationMs ?? 0), 0);
  const toolDurationMs = stepToolMs > 0 ? stepToolMs : timedToolsMs;
  const auxDurationMs = auxCalls.reduce((sum, s) => sum + Math.max(0, Math.round(s.totalDurationMs)), 0);

  const times = allSteps.flatMap(s => [s.startedAt, s.endedAt])
    .filter((v): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)));
  const minStarted = times.length ? times.reduce((a, b) => (a < b ? a : b)) : null;
  const maxEnded = times.length ? times.reduce((a, b) => (a > b ? a : b)) : null;
  const startedAt = input.startedAt ?? minStarted ?? new Date().toISOString();
  const endedAt = input.endedAt ?? maxEnded ?? startedAt;

  const wallMs = Date.parse(endedAt) - Date.parse(startedAt);
  const summedMs = steps.reduce((sum, s) => sum + Math.max(0, Math.round(s.totalDurationMs)), 0) + auxDurationMs;
  const totalDurationMs = typeof input.totalDurationMs === "number" && Number.isFinite(input.totalDurationMs) && input.totalDurationMs >= 0
    ? Math.round(input.totalDurationMs)
    : Number.isFinite(wallMs) && wallMs > 0
      ? Math.round(wallMs)
      : Math.max(summedMs, llmDurationMs + toolDurationMs + auxDurationMs);

  const usage = sumUsage(allSteps.map(s => s.usage));
  const cacheHitRatePct = usage.inputTokens > 0
    ? Math.round((usage.cachedTokens / usage.inputTokens) * 1000) / 10
    : null;
  const reasoningSharePct = usage.outputTokens > 0 && usage.reasoningTokens !== null
    ? Math.round((usage.reasoningTokens / usage.outputTokens) * 1000) / 10
    : null;

  const toolCalls = steps.reduce((sum, s) => sum + s.tools.length, 0);
  const toolErrors = steps.reduce((sum, s) => sum + s.tools.filter(t => t.error).length, 0);
  const compactions = steps.reduce((sum, s) => sum + (s.compactions?.length ?? 0), 0);
  const hasThinking = steps.some(s => s.thinking.trim().length > 0) || auxCalls.some(s => s.thinking.trim().length > 0);
  const primaryModel = input.model ?? steps.find(s => s.model)?.model ?? auxCalls.find(s => s.model)?.model ?? null;
  const primaryEffort = input.effort ?? steps.find(s => s.effort)?.effort ?? null;
  const promptContexts = input.promptContexts?.length ? input.promptContexts : undefined;
  const promptFidelity: TracePromptFidelity | undefined = input.promptFidelity
    ?? (promptContexts?.some(c => c.source === "captured") || allSteps.some(s => s.guidance?.source === "captured")
      ? "captured"
      : (promptContexts?.length || allSteps.some(s => Boolean(s.guidance)))
        ? "reconstructed"
        : undefined);
  const interventions = summarizeInterventions(steps);
  const hasInterventions = promptFidelity !== undefined || Object.values(interventions).some(v => v > 0);

  return {
    schemaVersion: "article-trace.v1",
    summary: {
      traceId: input.traceId,
      runId: input.runId,
      articleKind: input.articleKind,
      ticker: input.ticker,
      articleKey: input.articleKey,
      articleVersion: input.articleVersion ?? null,
      subjectLabel: input.subjectLabel ?? null,
      profile: input.profile ?? null,
      mode: input.mode ?? null,
      status: input.status,
      settledBy: input.settledBy ?? null,
      model: primaryModel,
      effort: primaryEffort,
      startedAt,
      endedAt,
      totalDurationMs,
      llmDurationMs,
      toolDurationMs,
      auxDurationMs,
      turns: steps.filter(s => s.kind === "pi-turn" || s.kind === "model-call").length || steps.length,
      toolCalls,
      toolErrors,
      compactions,
      reviewRounds: input.reviewRounds ?? 0,
      renderRounds: input.renderRounds ?? 0,
      ...(input.sectionsRead !== undefined ? { sectionsRead: input.sectionsRead } : {}),
      ...(input.charsRead !== undefined ? { charsRead: input.charsRead } : {}),
      ...(input.blocks !== undefined ? { blocks: input.blocks } : {}),
      ...(input.degraded !== undefined ? { degraded: input.degraded } : {}),
      usage,
      cacheHitRatePct,
      reasoningSharePct,
      hasThinking,
      fidelity: input.fidelity ?? "full",
      ...(input.legacyNote ? { legacyNote: input.legacyNote } : {}),
      ...(promptFidelity ? { promptFidelity } : {}),
      ...(hasInterventions ? { interventions } : {}),
    },
    toolStats,
    ...(promptContexts ? { promptContexts } : {}),
    steps,
    auxCalls,
    ...(input.childTraces?.length ? { childTraces: input.childTraces } : {}),
  };
}

const safeSegment = (value: string) => value.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 140);

export type TraceStorageEnv = {
  DB?: D1Database;
  SEC_FILINGS?: {
    get(key: string): Promise<{ text(): Promise<string> } | null>;
    put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  };
};

export async function saveArticleTrace(env: TraceStorageEnv, doc: ArticleTraceDocument): Promise<string | null> {
  if (!env.DB || !env.SEC_FILINGS) return null;
  const s = doc.summary;
  const r2Key = `agent-traces/${safeSegment(s.articleKind)}/${safeSegment(s.ticker ?? "global")}/${safeSegment(s.traceId)}.json`;
  const compactTools = Object.fromEntries(doc.toolStats.map(t => [t.name, {
    calls: t.calls,
    errors: t.errors,
    durationMs: t.totalDurationMs,
  }]));
  const now = new Date().toISOString();
  try {
    await env.SEC_FILINGS.put(r2Key, JSON.stringify(doc), { httpMetadata: { contentType: "application/json" } });
    await env.DB.prepare(`INSERT INTO agent_article_traces (
      trace_id, run_id, article_kind, ticker, article_key, article_version, subject_label,
      profile, mode, status, settled_by, model, effort, started_at, ended_at,
      total_duration_ms, llm_duration_ms, tool_duration_ms, aux_duration_ms,
      turns, tool_calls, tool_errors, compactions, review_rounds, render_rounds,
      input_tokens, cached_tokens, uncached_input_tokens, output_tokens, reasoning_tokens, total_tokens,
      has_thinking, tools_json, r2_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(trace_id) DO UPDATE SET
      run_id = excluded.run_id,
      article_kind = excluded.article_kind,
      ticker = excluded.ticker,
      article_key = excluded.article_key,
      article_version = excluded.article_version,
      subject_label = excluded.subject_label,
      profile = excluded.profile,
      mode = excluded.mode,
      status = excluded.status,
      settled_by = excluded.settled_by,
      model = excluded.model,
      effort = excluded.effort,
      started_at = excluded.started_at,
      ended_at = excluded.ended_at,
      total_duration_ms = excluded.total_duration_ms,
      llm_duration_ms = excluded.llm_duration_ms,
      tool_duration_ms = excluded.tool_duration_ms,
      aux_duration_ms = excluded.aux_duration_ms,
      turns = excluded.turns,
      tool_calls = excluded.tool_calls,
      tool_errors = excluded.tool_errors,
      compactions = excluded.compactions,
      review_rounds = excluded.review_rounds,
      render_rounds = excluded.render_rounds,
      input_tokens = excluded.input_tokens,
      cached_tokens = excluded.cached_tokens,
      uncached_input_tokens = excluded.uncached_input_tokens,
      output_tokens = excluded.output_tokens,
      reasoning_tokens = excluded.reasoning_tokens,
      total_tokens = excluded.total_tokens,
      has_thinking = excluded.has_thinking,
      tools_json = excluded.tools_json,
      r2_key = excluded.r2_key,
      created_at = excluded.created_at`).bind(
      s.traceId, s.runId, s.articleKind, s.ticker, s.articleKey, s.articleVersion, s.subjectLabel,
      s.profile, s.mode, s.status, s.settledBy, s.model, s.effort, s.startedAt, s.endedAt,
      s.totalDurationMs, s.llmDurationMs, s.toolDurationMs, s.auxDurationMs,
      s.turns, s.toolCalls, s.toolErrors, s.compactions, s.reviewRounds, s.renderRounds,
      s.usage.inputTokens, s.usage.cachedTokens, s.usage.uncachedInputTokens, s.usage.outputTokens, s.usage.reasoningTokens, s.usage.totalTokens,
      s.hasThinking ? 1 : 0, JSON.stringify(compactTools), r2Key, now,
    ).run();
    return r2Key;
  } catch (error) {
    console.warn(JSON.stringify({
      event: "agent-article-trace-save",
      traceId: s.traceId,
      articleKind: s.articleKind,
      error: error instanceof Error ? error.message : String(error),
    }));
    return null;
  }
}

export async function readStoredArticleTrace(env: Pick<TraceStorageEnv, "SEC_FILINGS">, r2Key: string): Promise<ArticleTraceDocument | null> {
  if (!env.SEC_FILINGS) return null;
  try {
    const object = await env.SEC_FILINGS.get(r2Key);
    if (!object) return null;
    const parsed = JSON.parse(await object.text()) as Partial<ArticleTraceDocument>;
    if (parsed?.schemaVersion !== "article-trace.v1" || !parsed.summary || !Array.isArray(parsed.steps)) return null;
    return parsed as ArticleTraceDocument;
  } catch {
    return null;
  }
}

export function isBusinessGuideTraceMerged(doc: ArticleTraceDocument): boolean {
  return doc.steps.some(
    s => s.phase === "guide-blueprint" || s.phase === "guide-compose" || s.phase === "guide-review" || s.phase === "research-fetch",
  );
}

function remapGuideTraceBranch(
  prefixId: string,
  prefixLabel: string,
  doc: ArticleTraceDocument,
): { promptContexts: TracePromptContext[]; steps: TraceStep[]; auxCalls: TraceStep[] } {
  const contextMap = new Map<string, string>();
  const promptContexts: TracePromptContext[] = (doc.promptContexts ?? []).map(ctx => {
    const nextId = `${prefixId}:${ctx.id}`;
    contextMap.set(ctx.id, nextId);
    const ctxLabel = ctx.label ?? ctx.id;
    return {
      ...ctx,
      id: nextId,
      label: ctxLabel.startsWith("[") ? ctxLabel : `${prefixLabel}${ctxLabel}`,
    };
  });
  const mapStep = (step: TraceStep): TraceStep => {
    const mappedCtxId = step.promptContextId && contextMap.has(step.promptContextId)
      ? contextMap.get(step.promptContextId)
      : step.promptContextId;
    const mappedGuidanceCtxId = step.guidance?.promptContextId && contextMap.has(step.guidance.promptContextId)
      ? contextMap.get(step.guidance.promptContextId)
      : step.guidance?.promptContextId;
    const stepLabel = step.label ?? step.phase;
    return {
      ...step,
      label: stepLabel.startsWith("[") ? stepLabel : `${prefixLabel}${stepLabel}`,
      ...(mappedCtxId !== undefined ? { promptContextId: mappedCtxId } : {}),
      ...(step.guidance
        ? {
            guidance: {
              ...step.guidance,
              ...(mappedGuidanceCtxId !== undefined ? { promptContextId: mappedGuidanceCtxId } : {}),
            },
          }
        : {}),
    };
  };
  return {
    promptContexts,
    steps: doc.steps.map(mapStep),
    auxCalls: doc.auxCalls.map(mapStep),
  };
}

/** Merges segment-level `business-guide-doc` traces with the company-level `business-guide-overview` trace into one unified analysis run. */
export function mergeBusinessGuideOverviewTrace(
  overview: ArticleTraceDocument,
  children: ReadonlyArray<{ label?: string | null; doc: ArticleTraceDocument }>,
): ArticleTraceDocument {
  if (children.length === 0 || isBusinessGuideTraceMerged(overview)) return overview;

  const mergedPromptContexts: TracePromptContext[] = [];
  const rawSteps: TraceStep[] = [];
  const mergedAuxCalls: TraceStep[] = [];

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    const segLabel = child.label || child.doc.summary.subjectLabel || child.doc.summary.articleKey;
    const branch = remapGuideTraceBranch(`seg:${i}`, `[${segLabel}] `, child.doc);
    mergedPromptContexts.push(...branch.promptContexts);
    rawSteps.push(...branch.steps);
    mergedAuxCalls.push(...branch.auxCalls);
  }

  const overviewBranch = remapGuideTraceBranch("overview", "[公司汇总] ", overview);
  mergedPromptContexts.push(...overviewBranch.promptContexts);
  rawSteps.push(...overviewBranch.steps);
  mergedAuxCalls.push(...overviewBranch.auxCalls);

  const numberedSteps = rawSteps.map((s, idx) => ({ ...s, step: idx + 1 }));

  const validStarts = [overview.summary.startedAt, ...children.map(c => c.doc.summary.startedAt)]
    .filter((v): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)));
  const validEnds = [overview.summary.endedAt, ...children.map(c => c.doc.summary.endedAt)]
    .filter((v): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)));

  const startedAt = validStarts.length ? validStarts.reduce((a, b) => (a < b ? a : b)) : overview.summary.startedAt;
  const endedAt = validEnds.length ? validEnds.reduce((a, b) => (a > b ? a : b)) : overview.summary.endedAt;

  const totalDurationMs = children.reduce((sum, c) => sum + Math.max(0, c.doc.summary.totalDurationMs), 0)
    + Math.max(0, overview.summary.totalDurationMs);
  const reviewRounds = children.reduce((sum, c) => sum + Math.max(0, c.doc.summary.reviewRounds), 0)
    + Math.max(0, overview.summary.reviewRounds);
  const renderRounds = children.reduce((sum, c) => sum + Math.max(0, c.doc.summary.renderRounds), 0)
    + Math.max(0, overview.summary.renderRounds);
  const blocks = children.reduce((sum, c) => sum + Math.max(0, c.doc.summary.blocks ?? 0), 0)
    + Math.max(0, overview.summary.blocks ?? 0);

  const childTraces: TraceChildSummary[] = overview.childTraces?.length
    ? overview.childTraces
    : children.map(child => {
        const s = child.doc.summary;
        return {
          traceId: s.traceId,
          articleKind: "business-guide-doc",
          articleKey: s.articleKey,
          label: child.label || s.subjectLabel || s.articleKey,
          status: s.status,
          totalDurationMs: s.totalDurationMs,
          totalTokens: s.usage.totalTokens,
          turns: s.turns,
          toolCalls: s.toolCalls,
          toolErrors: s.toolErrors,
          hasThinking: s.hasThinking,
        };
      });

  const promptFidelity = overview.summary.promptFidelity === "captured"
    || children.some(c => c.doc.summary.promptFidelity === "captured")
    ? "captured"
    : overview.summary.promptFidelity;

  const s = overview.summary;
  return buildArticleTrace({
    traceId: s.traceId,
    runId: s.runId,
    articleKind: "business-guide-overview",
    ticker: s.ticker,
    articleKey: s.articleKey,
    articleVersion: s.articleVersion,
    subjectLabel: s.subjectLabel,
    profile: s.profile,
    mode: s.mode,
    status: s.status,
    settledBy: s.settledBy,
    model: s.model,
    effort: s.effort,
    startedAt,
    endedAt,
    totalDurationMs,
    reviewRounds,
    renderRounds,
    blocks,
    ...(s.degraded ? { degraded: s.degraded } : {}),
    fidelity: s.fidelity,
    ...(s.legacyNote ? { legacyNote: s.legacyNote } : {}),
    ...(promptFidelity ? { promptFidelity } : {}),
    ...(mergedPromptContexts.length ? { promptContexts: mergedPromptContexts } : {}),
    steps: numberedSteps,
    ...(mergedAuxCalls.length ? { auxCalls: mergedAuxCalls } : {}),
    childTraces,
  });
}
