import type {
  ArticleTraceDocument,
  TraceCompaction,
  TraceGuidanceEvent,
  TraceHarnessLimits,
  TracePromptContext,
  TraceStep,
  TraceToolCall,
  TraceToolSpec,
} from "@/src/api/admin/types/article-trace-admin";

export type TrajectoryCategory = "system" | "user" | "context" | "thinking" | "assistant" | "tool" | "subcall";
export type TrajectoryLane = "input" | "model" | "tool";
export type TrajectoryScaleMode = "duration" | "turn" | "call";
export type TrajectoryFilterMode = "all" | "interventions" | "errors";
export type TrajectoryTone = "neutral" | "info" | "warn" | "error" | "ok";

export type OpeningPreview = {
  formatted: string;
  isJson: boolean;
  firstDirective: string | null;
  topKeys: string[];
};

export type TrajectoryEvent = {
  id: string;
  seq: number;
  turn: number;
  turnStart: boolean;
  category: TrajectoryCategory;
  lane: TrajectoryLane;
  badgeLabel: string;
  subTag?: string;
  tone: TrajectoryTone;
  title: string;
  previewPrimary: string;
  previewSecondary?: string;
  startedAt?: string | null;
  endedAt?: string | null;
  durationMs?: number | null;
  searchText: string;
  isIntervention: boolean;
  isError: boolean;
  isSubcall: boolean;
  step?: TraceStep;
  tool?: TraceToolCall;
  toolSpec?: TraceToolSpec;
  promptContext?: TracePromptContext;
  guidanceEvent?: TraceGuidanceEvent;
  compaction?: TraceCompaction;
  openingPreview?: OpeningPreview;
};

export type MinimapSegment = {
  eventId: string;
  seq: number;
  lane: TrajectoryLane;
  leftPct: number;
  widthPct: number;
  tone: TrajectoryTone;
  isSubcall: boolean;
  isError: boolean;
  label: string;
};

export function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("zh-CN");
}

export function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(1)}%`;
}

export function fmtDateTime(value: string | null | undefined): string {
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

export function fmtTimestampFull(value: string | null | undefined): string {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
  const millis = String(d.getMilliseconds()).padStart(3, "0");
  return `${parts.replaceAll("/", "-")}.${millis}`;
}

export function singleLinePreview(raw: string | null | undefined, maxLen = 180): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

export function extractPromptHeadings(prompt: string): string[] {
  const headings: string[] = [];
  for (const line of prompt.split("\n")) {
    const m = /^##+\s+(.+)$/.exec(line.trim());
    if (m?.[1]) headings.push(m[1].trim().slice(0, 40));
    if (headings.length >= 10) break;
  }
  return headings;
}

export function parseOpeningPreview(opening: string): OpeningPreview {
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

export function summarizeLimitsLine(ctx: TracePromptContext): string {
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

export function buildLimitEntries(
  limits: TraceHarnessLimits | undefined,
  toolCount: number,
): Array<{ label: string; value: string }> {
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
  for (const extra of limits.extraRules ?? []) entries.push(extra);
  return entries;
}

function eventToneFromGuidance(ev: TraceGuidanceEvent): TrajectoryTone {
  if (ev.tone === "error") return "error";
  if (ev.tone === "warn") return "warn";
  return "info";
}

function guidanceSubTag(kind: TraceGuidanceEvent["kind"]): string {
  switch (kind) {
    case "compaction": return "压缩";
    case "nudge": return "催促";
    case "budget-escalation": return "动态催促";
    case "budget-line": return "预算引导";
    case "truncation": return "返回截断";
    case "harness-gate": return "闸门拦截";
    case "repair": return "返工修订";
    case "continuation": return "续写引导";
    case "limit-hit": return "上限熔断";
    case "terminate": return "终止控制";
    default: return "系统引导";
  }
}

export function buildTrajectoryEvents(trace: ArticleTraceDocument): TrajectoryEvent[] {
  const promptContexts = trace.promptContexts ?? [];
  const contextById = new Map(promptContexts.map(c => [c.id, c]));
  const toolSpecByContext = new Map<string, Map<string, TraceToolSpec>>();
  for (const ctx of promptContexts) {
    if (ctx.tools?.length) {
      toolSpecByContext.set(ctx.id, new Map(ctx.tools.map(t => [t.name, t])));
    }
  }

  const seenContexts = new Set<string>();
  const rawMainEvents: Array<Omit<TrajectoryEvent, "seq" | "turnStart"> & { _turnGroup: number }> = [];

  for (const step of trace.steps) {
    const ctxId = step.guidance?.promptContextId ?? step.promptContextId;
    const ctx = ctxId ? contextById.get(ctxId) : undefined;
    const toolMap = ctxId ? toolSpecByContext.get(ctxId) : undefined;
    const isNewContext = Boolean(ctx && ctxId && !seenContexts.has(ctxId));
    if (ctx && ctxId && isNewContext) seenContexts.add(ctxId);

    const stepStartMs = step.startedAt ?? trace.summary.startedAt;
    const limitsLine = ctx ? summarizeLimitsLine(ctx) : "";

    // Initial session System Prompt appears above Turn 1 (turn: 0) or before standalone stage steps.
    if (isNewContext && ctx) {
      const isBootstrapPi = step.kind === "pi-turn" && step.step <= 1;
      const sysGroup = isBootstrapPi ? 0 : step.step;
      rawMainEvents.push({
        id: `sys:${ctx.id}:${step.step}`,
        turn: sysGroup,
        _turnGroup: sysGroup,
        category: "system",
        lane: "input",
        badgeLabel: "系统",
        subTag: ctx.source === "captured" ? "实录" : "规则还原",
        tone: ctx.source === "captured" ? "info" : "warn",
        title: ctx.label ?? `初始系统提示词 (${ctx.phase})`,
        previewPrimary: `${ctx.label ?? "初始系统提示词"} · ${fmtNum(ctx.systemPromptChars ?? ctx.systemPrompt.length)} 字${limitsLine ? ` · ${limitsLine}` : ""}`,
        previewSecondary: singleLinePreview(ctx.systemPrompt, 120),
        startedAt: stepStartMs,
        endedAt: stepStartMs,
        durationMs: 0,
        searchText: [ctx.label, ctx.phase, ctx.systemPrompt, limitsLine].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: true,
        isError: false,
        isSubcall: false,
        step,
        promptContext: ctx,
      });

      if (ctx.openingPrompt) {
        const parsed = parseOpeningPreview(ctx.openingPrompt);
        rawMainEvents.push({
          id: `open:${ctx.id}:${step.step}`,
          turn: step.step,
          _turnGroup: step.step,
          category: "user",
          lane: "input",
          badgeLabel: "用户",
          subTag: parsed.firstDirective ? "首轮指令" : "任务输入",
          tone: "info",
          title: "初始任务引导 (Opening Prompt)",
          previewPrimary: singleLinePreview(parsed.firstDirective ?? parsed.formatted, 180),
          startedAt: stepStartMs,
          endedAt: stepStartMs,
          durationMs: 0,
          searchText: [ctx.openingPrompt, parsed.firstDirective].filter(Boolean).join(" ").toLowerCase(),
          isIntervention: true,
          isError: false,
          isSubcall: false,
          step,
          promptContext: ctx,
          openingPreview: parsed,
        });
      }
    }

    // Direct model-call user payload
    if (step.kind === "model-call" && step.guidance?.userPrompt) {
      rawMainEvents.push({
        id: `user:${step.step}:${step.phase}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "user",
        lane: "input",
        badgeLabel: "用户",
        subTag: "阶段载荷",
        tone: "info",
        title: `${step.label ?? step.phase} · 输入载荷`,
        previewPrimary: singleLinePreview(step.guidance.userPrompt, 180),
        startedAt: step.startedAt,
        endedAt: step.startedAt,
        durationMs: 0,
        searchText: [step.phase, step.label, step.guidance.userPrompt].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: true,
        isError: false,
        isSubcall: false,
        step,
        promptContext: ctx,
      });
    }

    // Compactions (pre-turn summary injection)
    for (const [cmpIdx, cmp] of (step.compactions ?? []).entries()) {
      const cmpSummary = cmp.summaryText ? singleLinePreview(cmp.summaryText, 160) : `${cmp.reason}（摘要 ${cmp.entries} 条）`;
      rawMainEvents.push({
        id: `cmp:${step.step}:${cmpIdx}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "context",
        lane: "input",
        badgeLabel: "上下文",
        subTag: "压缩注入",
        tone: "warn",
        title: `上下文压缩 (${cmp.reason})`,
        previewPrimary: cmp.instructions ? `[${cmp.reason}] ${cmp.instructions} — ${cmpSummary}` : cmpSummary,
        startedAt: cmp.at ?? step.startedAt,
        endedAt: cmp.at ?? step.startedAt,
        durationMs: 0,
        searchText: ["compaction", cmp.reason, cmp.instructions, cmp.summaryText].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: true,
        isError: false,
        isSubcall: false,
        step,
        compaction: cmp,
        promptContext: ctx,
      });
    }

    const allEvents = step.guidance?.events ?? [];
    const beforeEvents = allEvents.filter(e => e.timing === "before" && e.kind !== "compaction");
    const duringStageEvents = step.kind === "tool-stage" ? allEvents.filter(e => e.timing === "during") : [];
    const afterEvents = allEvents.filter(e => e.timing === "after" && e.kind !== "compaction" && e.kind !== "budget-line" && e.kind !== "budget-escalation");

    for (const [evIdx, ev] of [...beforeEvents, ...duringStageEvents].entries()) {
      rawMainEvents.push({
        id: `pre:${step.step}:${ev.kind}:${evIdx}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "context",
        lane: "input",
        badgeLabel: "上下文",
        subTag: guidanceSubTag(ev.kind),
        tone: eventToneFromGuidance(ev),
        title: ev.label,
        previewPrimary: singleLinePreview(ev.text, 180),
        startedAt: step.startedAt,
        endedAt: step.startedAt,
        durationMs: 0,
        searchText: [ev.label, ev.text, ev.kind].join(" ").toLowerCase(),
        isIntervention: true,
        isError: ev.tone === "error",
        isSubcall: false,
        step,
        guidanceEvent: ev,
        promptContext: ctx,
      });
    }

    // Model thinking + visible assistant output
    const hasThinking = step.thinking.trim().length > 0;
    const hasText = step.text.trim().length > 0;
    if (hasThinking) {
      rawMainEvents.push({
        id: `think:${step.step}:${step.phase}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "thinking",
        lane: "model",
        badgeLabel: "思考",
        tone: step.error ? "error" : "neutral",
        title: `${step.label ?? step.phase} · 思考链`,
        previewPrimary: singleLinePreview(step.thinking, 180),
        startedAt: step.startedAt,
        endedAt: step.endedAt,
        durationMs: step.llmDurationMs,
        searchText: [step.phase, step.label, step.model, step.thinking].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: Boolean(step.guidance?.budgetState?.lastRound || step.guidance?.budgetState?.capped),
        isError: Boolean(step.error),
        isSubcall: false,
        step,
        promptContext: ctx,
      });
    }

    if (hasText || step.error || (!hasThinking && step.tools.length === 0)) {
      const assistantText = step.error
        ? `${step.error}${hasText ? ` · ${step.text}` : ""}`
        : hasText
          ? step.text
          : (step.thinkingUnavailableReason ?? `${step.label ?? step.phase} (${step.stopReason ?? "done"})`);
      rawMainEvents.push({
        id: `asst:${step.step}:${step.phase}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "assistant",
        lane: "model",
        badgeLabel: "助手",
        subTag: step.reused ? "缓存" : undefined,
        tone: step.error ? "error" : "neutral",
        title: step.label ?? step.phase,
        previewPrimary: singleLinePreview(assistantText, 180),
        startedAt: step.startedAt,
        endedAt: step.endedAt,
        durationMs: hasThinking ? 0 : step.llmDurationMs,
        searchText: [step.phase, step.label, step.model, step.text, step.error].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: Boolean(step.error),
        isError: Boolean(step.error),
        isSubcall: false,
        step,
        promptContext: ctx,
      });
    }

    // Tool calls in this turn
    for (const [toolIdx, tool] of step.tools.entries()) {
      const toolSpec = toolMap?.get(tool.name);
      const isGate = Boolean(tool.harness?.gateCategory);
      const isTrunc = Boolean(tool.harness?.resultTruncatedForModel);
      const isErr = Boolean(tool.error);
      const subTag = tool.harness?.gateLabel ?? (isTrunc ? "返回截断" : tool.concurrent ? "并发" : undefined);
      const argsPreview = singleLinePreview(tool.args, 90);
      const obsPreview = singleLinePreview(tool.observation, 90);
      rawMainEvents.push({
        id: `tool:${step.step}:${toolIdx}:${tool.callId ?? tool.name}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "tool",
        lane: "tool",
        badgeLabel: "工具",
        subTag,
        tone: isErr || isGate ? "error" : isTrunc ? "warn" : "neutral",
        title: tool.name,
        previewPrimary: `${argsPreview || "{}"}  ${obsPreview}`,
        startedAt: tool.startedAt ?? step.startedAt,
        endedAt: null,
        durationMs: tool.durationMs,
        searchText: [tool.name, tool.args, tool.observation, subTag, toolSpec?.description].filter(Boolean).join(" ").toLowerCase(),
        isIntervention: isGate || isTrunc || Boolean(tool.harness?.terminated),
        isError: isErr,
        isSubcall: false,
        step,
        tool,
        toolSpec,
        promptContext: ctx,
      });
    }

    // Post-turn budgetLine & system tail controls
    if (step.guidance?.budgetLine) {
      const escalated = Boolean(step.guidance.budgetEscalated);
      rawMainEvents.push({
        id: `budget:${step.step}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "context",
        lane: "input",
        badgeLabel: "上下文",
        subTag: escalated ? "动态催促" : "预算引导",
        tone: escalated ? "warn" : "info",
        title: escalated ? "系统动态催促与预算引导" : "系统尾部预算引导",
        previewPrimary: singleLinePreview(step.guidance.budgetLine, 180),
        startedAt: step.endedAt ?? step.startedAt,
        endedAt: step.endedAt ?? step.startedAt,
        durationMs: 0,
        searchText: ["budget", step.guidance.budgetLine, escalated ? "escalated" : ""].join(" ").toLowerCase(),
        isIntervention: escalated || step.guidance.source === "captured",
        isError: false,
        isSubcall: false,
        step,
        guidanceEvent: {
          kind: escalated ? "budget-escalation" : "budget-line",
          timing: "after",
          tone: escalated ? "warn" : "info",
          label: escalated ? "系统动态催促与预算引导" : "系统尾部预算引导",
          text: step.guidance.budgetLine,
        },
        promptContext: ctx,
      });
    }

    for (const [evIdx, ev] of afterEvents.entries()) {
      rawMainEvents.push({
        id: `post:${step.step}:${ev.kind}:${evIdx}`,
        turn: step.step,
        _turnGroup: step.step,
        category: "context",
        lane: "input",
        badgeLabel: "上下文",
        subTag: guidanceSubTag(ev.kind),
        tone: eventToneFromGuidance(ev),
        title: ev.label,
        previewPrimary: singleLinePreview(ev.text, 180),
        startedAt: step.endedAt ?? step.startedAt,
        endedAt: step.endedAt ?? step.startedAt,
        durationMs: 0,
        searchText: [ev.label, ev.text, ev.kind].join(" ").toLowerCase(),
        isIntervention: true,
        isError: ev.tone === "error",
        isSubcall: false,
        step,
        guidanceEvent: ev,
        promptContext: ctx,
      });
    }
  }

  // Merge auxCalls chronologically if startedAt timestamps exist, otherwise append at end
  const auxEvents: Array<Omit<TrajectoryEvent, "seq" | "turnStart"> & { _turnGroup: number }> = trace.auxCalls.map((call, idx) => {
    const ctxId = call.guidance?.promptContextId ?? call.promptContextId;
    const ctx = ctxId ? contextById.get(ctxId) : undefined;
    const callMs = call.startedAt ? Date.parse(call.startedAt) : Number.NaN;
    let nearestTurn = trace.steps.at(-1)?.step ?? 1;
    if (Number.isFinite(callMs)) {
      for (const s of trace.steps) {
        const sMs = s.startedAt ? Date.parse(s.startedAt) : Number.NaN;
        if (Number.isFinite(sMs) && sMs <= callMs) nearestTurn = s.step;
      }
    }
    const contentPreview = call.error
      ? call.error
      : call.thinking.trim()
        ? call.thinking
        : call.text || `${call.label ?? call.phase} (${call.stopReason ?? "done"})`;
    return {
      id: `sub:${idx}:${call.phase}:${call.startedAt ?? ""}`,
      turn: nearestTurn,
      _turnGroup: -1, // rendered without restarting turn gutter unless standalone
      category: "subcall",
      lane: "model",
      badgeLabel: "审校",
      subTag: call.reused ? "复用" : "子调用",
      tone: call.error ? "error" : "ok",
      title: call.label ?? call.phase,
      previewPrimary: `${call.label ?? call.phase} — ${singleLinePreview(contentPreview, 140)}`,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      durationMs: call.totalDurationMs,
      searchText: [call.phase, call.label, call.model, call.text, call.thinking, call.error, ctx?.systemPrompt]
        .filter(Boolean).join(" ").toLowerCase(),
      isIntervention: true,
      isError: Boolean(call.error),
      isSubcall: true,
      step: call,
      promptContext: ctx,
    };
  });

  // Stable chronological interleave when timestamps are present
  const merged = [...rawMainEvents];
  for (const aux of auxEvents) {
    const auxMs = aux.startedAt ? Date.parse(aux.startedAt) : Number.NaN;
    if (!Number.isFinite(auxMs)) {
      merged.push(aux);
      continue;
    }
    let insertIdx = merged.length;
    for (let i = 0; i < merged.length; i++) {
      const evMs = merged[i]!.startedAt ? Date.parse(merged[i]!.startedAt!) : Number.NaN;
      if (Number.isFinite(evMs) && evMs > auxMs) {
        insertIdx = i;
        break;
      }
    }
    merged.splice(insertIdx, 0, aux);
  }

  const seenTurnGroups = new Set<number>();
  return merged.map((item, idx) => {
    const { _turnGroup, ...rest } = item;
    const isTurnStart = _turnGroup > 0 && !seenTurnGroups.has(_turnGroup);
    if (isTurnStart) seenTurnGroups.add(_turnGroup);
    return {
      ...rest,
      seq: idx + 1,
      turnStart: isTurnStart,
    };
  });
}

export function filterTrajectoryEvents(
  events: readonly TrajectoryEvent[],
  opts: { query: string; showSubcalls: boolean; filter: TrajectoryFilterMode },
): TrajectoryEvent[] {
  const tokens = opts.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return events.filter(ev => {
    if (!opts.showSubcalls && ev.isSubcall) return false;
    if (opts.filter === "interventions" && !ev.isIntervention) return false;
    if (opts.filter === "errors" && !ev.isError) return false;
    if (tokens.length > 0 && !tokens.every(tok => ev.searchText.includes(tok))) return false;
    return true;
  });
}

export function computeMinimapSegments(
  events: readonly TrajectoryEvent[],
  mode: TrajectoryScaleMode,
  trace: ArticleTraceDocument,
): MinimapSegment[] {
  if (events.length === 0) return [];
  const total = events.length;

  if (mode === "call") {
    const slotW = 100 / total;
    return events.map((ev, idx) => ({
      eventId: ev.id,
      seq: ev.seq,
      lane: ev.lane,
      leftPct: idx * slotW,
      widthPct: Math.max(slotW * 0.88, 0.55),
      tone: ev.tone,
      isSubcall: ev.isSubcall,
      isError: ev.isError,
      label: `#${ev.seq} ${ev.badgeLabel}: ${ev.title}`,
    }));
  }

  if (mode === "turn") {
    const turnNumbers = [...new Set(events.map(e => e.turn))].sort((a, b) => a - b);
    const turnBandWidth = 100 / Math.max(1, turnNumbers.length);
    const turnIndexMap = new Map(turnNumbers.map((t, i) => [t, i]));
    const eventsByTurn = new Map<number, TrajectoryEvent[]>();
    for (const ev of events) {
      const list = eventsByTurn.get(ev.turn) ?? [];
      list.push(ev);
      eventsByTurn.set(ev.turn, list);
    }
    return events.map(ev => {
      const bandIdx = turnIndexMap.get(ev.turn) ?? 0;
      const peers = eventsByTurn.get(ev.turn) ?? [ev];
      const posInBand = Math.max(0, peers.indexOf(ev));
      const subW = turnBandWidth / Math.max(1, peers.length);
      return {
        eventId: ev.id,
        seq: ev.seq,
        lane: ev.lane,
        leftPct: bandIdx * turnBandWidth + posInBand * subW,
        widthPct: Math.max(subW * 0.86, 0.55),
        tone: ev.tone,
        isSubcall: ev.isSubcall,
        isError: ev.isError,
        label: `第 ${ev.turn} 轮 · #${ev.seq} ${ev.badgeLabel}: ${ev.title}`,
      };
    });
  }

  // "duration" mode: real timestamp scale if valid range > 0, else proportional weights
  const startTimes = events.map(e => (e.startedAt ? Date.parse(e.startedAt) : Number.NaN)).filter(Number.isFinite);
  const endTimes = events.map(e => {
    const s = e.startedAt ? Date.parse(e.startedAt) : Number.NaN;
    if (e.endedAt && Number.isFinite(Date.parse(e.endedAt))) return Date.parse(e.endedAt);
    if (Number.isFinite(s)) return s + Math.max(0, e.durationMs ?? 0);
    return Number.NaN;
  }).filter(Number.isFinite);
  const traceStart = trace.summary.startedAt ? Date.parse(trace.summary.startedAt) : Number.NaN;
  const traceEnd = trace.summary.endedAt ? Date.parse(trace.summary.endedAt) : Number.NaN;
  const minMs = Math.min(...(startTimes.length ? startTimes : [0]), Number.isFinite(traceStart) ? traceStart : Infinity);
  const maxMs = Math.max(...(endTimes.length ? endTimes : startTimes), Number.isFinite(traceEnd) ? traceEnd : 0);
  const span = maxMs - minMs;

  if (Number.isFinite(span) && span > 200 && startTimes.length >= Math.ceil(total * 0.5)) {
    return events.map((ev, idx) => {
      const sMs = ev.startedAt && Number.isFinite(Date.parse(ev.startedAt))
        ? Date.parse(ev.startedAt)
        : minMs + (idx / total) * span;
      const rawEnd = ev.endedAt && Number.isFinite(Date.parse(ev.endedAt))
        ? Date.parse(ev.endedAt)
        : sMs + Math.max(250, ev.durationMs ?? 250);
      const leftPct = Math.max(0, Math.min(99.2, ((sMs - minMs) / span) * 100));
      const rawWidthPct = ((Math.max(250, rawEnd - sMs)) / span) * 100;
      const widthPct = Math.max(0.55, Math.min(100 - leftPct, rawWidthPct));
      return {
        eventId: ev.id,
        seq: ev.seq,
        lane: ev.lane,
        leftPct,
        widthPct,
        tone: ev.tone,
        isSubcall: ev.isSubcall,
        isError: ev.isError,
        label: `#${ev.seq} ${ev.badgeLabel}: ${ev.title}${ev.durationMs ? ` (${fmtMs(ev.durationMs)})` : ""}`,
      };
    });
  }

  // Fallback cumulative weighted layout
  const weights = events.map(e => Math.max(200, e.durationMs ?? 200));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = 0;
  return events.map((ev, idx) => {
    const wPct = (weights[idx]! / totalWeight) * 100;
    const leftPct = cursor;
    cursor += wPct;
    return {
      eventId: ev.id,
      seq: ev.seq,
      lane: ev.lane,
      leftPct: Math.min(99.2, leftPct),
      widthPct: Math.max(0.55, Math.min(100 - leftPct, wPct * 0.92)),
      tone: ev.tone,
      isSubcall: ev.isSubcall,
      isError: ev.isError,
      label: `#${ev.seq} ${ev.badgeLabel}: ${ev.title}`,
    };
  });
}
