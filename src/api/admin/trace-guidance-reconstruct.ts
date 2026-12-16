import {
  buildGuidePromptContextsTemplate,
  TREE_BUDGET,
  TREE_DESCRIBE_PROMPT,
  TREE_DESCRIBE_REVIEW_PROMPT,
  TREE_REVIEW_PROMPT,
  PURE_PI_TREE_SYSTEM,
} from "../../agents/company/business/index.ts";
import { PURE_PI_FILING_SYSTEM } from "../../agents/company/earnings/index.ts";
import {
  classifyToolHarnessGate,
  isBudgetLineEscalated,
  summarizeInterventions,
} from "../../ai/runs/article-trace.ts";
import type {
  ArticleTraceDocument,
  TraceGuidanceEvent,
  TracePromptContext,
  TraceStep,
  TraceStepBudgetState,
  TraceToolCall,
} from "../../ai/runs/article-trace-contract.ts";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";

function buildTreeTemplateContext(doc: ArticleTraceDocument): TracePromptContext {
  return {
    id: `session:${doc.summary.traceId}:tree`,
    source: "reconstructed",
    phase: "business-tree",
    label: "业务脑图拆解会话",
    model: doc.summary.model,
    effort: doc.summary.effort,
    systemPrompt: PURE_PI_TREE_SYSTEM,
    systemPromptChars: PURE_PI_TREE_SYSTEM.length,
    nudgePrompt: "Continue the breakdown by calling the tools; call finish when it is complete.",
    limits: {
      maxTurns: TREE_BUDGET.turns,
      hardTurnCap: 400,
      wallMs: 60 * 60_000,
      maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
      contextWindow: 128_000,
      callsPerTurn: 4,
      resultChars: 12_000,
      maxQuietTurns: 2,
      toolExecution: "sequential",
      outputFormat: "tool_loop",
      extraRules: [
        { label: "搜索预算", value: `${TREE_BUDGET.searches} 次 search_web` },
        { label: "阅读预算", value: `${TREE_BUDGET.reads} 次 read` },
      ],
    },
  };
}

function enrichTreeAuxCalls(
  auxCalls: readonly TraceStep[],
): { auxCalls: TraceStep[]; auxPromptContexts: TracePromptContext[] } {
  const contexts = new Map<string, TracePromptContext>();
  const enriched = auxCalls.map(call => {
    let key: string | null = null;
    let label = call.label ?? call.phase;
    let prompt: string | null = null;
    if (call.phase.startsWith("business-tree-describe-review-")) {
      key = "tree-judge:describe-review";
      label = "节点描述独立复核";
      prompt = `${TREE_DESCRIBE_REVIEW_PROMPT}\nReturn one valid JSON object only.`;
    } else if (call.phase.startsWith("business-tree-describe-")) {
      key = "tree-judge:describe";
      label = "节点描述撰写";
      prompt = `${TREE_DESCRIBE_PROMPT}\nReturn one valid JSON object only.`;
    } else if (call.phase.startsWith("business-tree-review-")) {
      key = "tree-judge:review";
      label = "业务脑图独立审校";
      prompt = `${TREE_REVIEW_PROMPT}\nReturn one valid JSON object only.`;
    }
    if (!key || !prompt) return call;
    if (!contexts.has(key)) {
      contexts.set(key, {
        id: key,
        source: "reconstructed",
        phase: call.phase,
        label,
        model: call.model,
        effort: call.effort ?? null,
        systemPrompt: prompt,
        systemPromptChars: prompt.length,
        limits: {
          wallMs: 5 * 60_000,
          maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
          outputFormat: "json_object",
        },
      });
    }
    return {
      ...call,
      promptContextId: key,
      guidance: {
        source: "reconstructed" as const,
        promptContextId: key,
      },
    };
  });
  return { auxCalls: enriched, auxPromptContexts: [...contexts.values()] };
}

function reconstructFilingBudgetLine(
  doc: ArticleTraceDocument,
  step: TraceStep,
  maxTurns: number,
  left: number,
): string {
  const mode = doc.summary.mode;
  const profile = doc.summary.profile === "periodic" ? "periodic" : "current";
  const base = `Budget left: ${left} turn${left === 1 ? "" : "s"}.${left <= 1 ? " Finish now with what you have." : ""}`;
  const resumeNote = mode === "resume"
    ? " Independent reviews, retries and compaction also consume the shared provider-request limit; turns left are not provider requests left."
    : "";
  const isEvolve = mode === "evolve";
  const writeThreshold = isEvolve ? 20 : 35;
  const batchThreshold = mode === "resume" ? Math.floor(maxTurns / 2) : isEvolve ? 35 : 60;
  let escalation = "";
  if (step.step >= batchThreshold && step.tools.some(t => t.name === "write_blocks" || t.name === "finish")) {
    escalation = " Batch every remaining targeted fix across blocks together before calling finish again so independent audit rounds do not exhaust the budget.";
  } else if (step.step >= writeThreshold && step.step < batchThreshold) {
    escalation = profile === "periodic"
      ? " Submit the complete report in one write_blocks call now, then call finish; leave turns for focused corrections."
      : " Write the blocks now with write_blocks: the review at finish and its fixes need the turns that are left.";
  }
  return `${base}${resumeNote}${escalation}`;
}

function buildFilingTemplateContext(doc: ArticleTraceDocument): TracePromptContext {
  return {
    id: `session:${doc.summary.traceId}:filing`,
    source: "reconstructed",
    phase: "filing-report",
    label: doc.summary.profile === "periodic" ? "定期财报分析会话" : "实时公告分析会话",
    model: doc.summary.model,
    effort: doc.summary.effort,
    systemPrompt: PURE_PI_FILING_SYSTEM,
    systemPromptChars: PURE_PI_FILING_SYSTEM.length,
    limits: {
      maxTurns: 60,
      wallMs: 30 * 60_000,
      maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
      toolExecution: "parallel",
      outputFormat: "pi_harness",
    },
  };
}

export function ensureTraceGuidance(doc: ArticleTraceDocument): ArticleTraceDocument {
  const alreadyCaptured = Boolean(
    doc.promptContexts?.some(c => c.source === "captured")
    || doc.steps.some(s => s.guidance?.source === "captured"),
  );
  if (alreadyCaptured || doc.promptContexts?.length) {
    const interventions = doc.summary.interventions ?? summarizeInterventions(doc.steps);
    return {
      ...doc,
      summary: {
        ...doc.summary,
        promptFidelity: doc.summary.promptFidelity ?? (alreadyCaptured ? "captured" : "reconstructed"),
        interventions,
      },
    };
  }

  const kind = doc.summary.articleKind;
  let mainContexts: TracePromptContext[] = [];
  if (kind === "filing-report") {
    mainContexts = [buildFilingTemplateContext(doc)];
  } else if (kind === "business-guide-doc" || kind === "business-guide-overview") {
    mainContexts = buildGuidePromptContextsTemplate(kind, {
      model: doc.summary.model,
      effort: doc.summary.effort,
    });
  } else if (kind === "business-tree") {
    mainContexts = [buildTreeTemplateContext(doc)];
  }

  let auxCalls = doc.auxCalls;
  let auxContexts: TracePromptContext[] = [];
  if (kind === "business-tree" && doc.auxCalls.length) {
    const enriched = enrichTreeAuxCalls(doc.auxCalls);
    auxCalls = enriched.auxCalls;
    auxContexts = enriched.auxPromptContexts;
  }

  const runStartMs = Date.parse(doc.summary.startedAt);
  const defaultMain = mainContexts[0];
  const maxTurns = defaultMain?.limits?.maxTurns ?? null;
  const wallMs = defaultMain?.limits?.wallMs ?? null;
  const resultLimit = defaultMain?.limits?.resultChars ?? null;

  const steps: TraceStep[] = doc.steps.map((step, idx) => {
    const isLastStep = idx === doc.steps.length - 1;
    let promptContextId: string | undefined = defaultMain?.id;
    if ((kind === "business-guide-doc" || kind === "business-guide-overview") && step.phase.startsWith("guide-")) {
      const stage = step.phase.slice("guide-".length);
      const matched = mainContexts.find(c => c.id === `guide:${stage}`);
      promptContextId = matched?.id;
    } else if (step.kind === "tool-stage") {
      promptContextId = undefined;
    }

    const stepStartMs = step.startedAt ? Date.parse(step.startedAt) : Number.NaN;
    const elapsedMs = Number.isFinite(runStartMs) && Number.isFinite(stepStartMs)
      ? Math.max(0, Math.round(stepStartMs - runStartMs))
      : null;
    const turnsRemaining = maxTurns != null ? Math.max(0, maxTurns - step.step) : null;
    const budgetState: TraceStepBudgetState | undefined = step.kind === "pi-turn"
      ? {
          turn: step.step,
          maxTurns,
          turnsRemaining,
          elapsedMs,
          wallMs,
        }
      : undefined;

    const events: TraceGuidanceEvent[] = [];
    for (const c of step.compactions ?? []) {
      events.push({
        kind: "compaction",
        timing: "before",
        tone: "warn",
        label: "上下文压缩注入",
        text: `${c.reason}（摘要 ${c.entries} 条）`,
        meta: { reason: c.reason, entries: c.entries },
      });
    }

    const enrichedTools: TraceToolCall[] = step.tools.map(tool => {
      const hasCutNotice = tool.observation.includes("[Result cut:");
      const gate = (tool.error || tool.observation.trim().startsWith("Not run:"))
        ? classifyToolHarnessGate(tool.name, tool.observation)
        : null;
      if (!hasCutNotice && !gate) return tool;
      if (hasCutNotice) {
        events.push({
          kind: "truncation",
          timing: "during",
          tone: "warn",
          label: `工具返回截断 · ${tool.name}`,
          text: tool.observation.slice(tool.observation.indexOf("[Result cut:")).slice(0, 300),
        });
      }
      if (gate) {
        events.push({
          kind: "harness-gate",
          timing: "during",
          tone: "error",
          label: `${gate.gateLabel ?? "系统拦截"} · ${tool.name}`,
          text: tool.observation.slice(0, 800),
          meta: { category: gate.gateCategory ?? null, tool: tool.name },
        });
      }
      return {
        ...tool,
        harness: {
          ...(hasCutNotice ? { resultTruncatedForModel: true, ...(resultLimit ? { modelResultLimitChars: resultLimit } : {}) } : {}),
          ...(gate ?? {}),
        },
      };
    });

    if (step.kind === "tool-stage" && step.phase === "research-fetch") {
      events.push({
        kind: "harness-gate",
        timing: "during",
        tone: "info",
        label: "外部检索筛选与截断规则",
        text: "最多读取 6 篇外部网页 · 单域名上限 2 篇 · 时效窗口 120d/180d/365d · 过滤低质/SEO 域名 · 摘录截断 4,500 字符",
      });
    } else if (step.kind === "tool-stage" && step.phase === "render-and-qa") {
      events.push({
        kind: "harness-gate",
        timing: "during",
        tone: "info",
        label: "确定性文案门禁与浏览器 QA",
        text: "禁用内部字段名、禁用十亿美元机器翻译、禁用 AI 套话，并通过 Puppeteer 真实浏览器布局与交互校验",
      });
    }

    let budgetLine: string | undefined;
    let budgetEscalated = false;
    if (step.kind === "pi-turn") {
      if (enrichedTools.length === 0 && !isLastStep && !step.error && defaultMain?.nudgePrompt) {
        events.push({
          kind: "nudge",
          timing: "after",
          tone: "warn",
          label: "无工具调用 · 推断触发系统催促",
          text: defaultMain.nudgePrompt,
        });
      } else if (enrichedTools.length > 0 && !isLastStep && maxTurns != null) {
        const left = Math.max(0, maxTurns - step.step);
        if (kind === "filing-report") {
          budgetLine = reconstructFilingBudgetLine(doc, step, maxTurns, left);
        } else if (kind === "business-tree") {
          budgetLine = `Budget left: ${left} turns.${left <= 2 ? " The budget is almost spent: add what you have verified to the tree, then finish." : ""}`;
        }
        if (budgetLine) {
          budgetEscalated = isBudgetLineEscalated(budgetLine, left);
          events.push({
            kind: budgetEscalated ? "budget-escalation" : "budget-line",
            timing: "after",
            tone: budgetEscalated ? "warn" : "info",
            label: budgetEscalated ? "按规则还原动态催促" : "按规则还原尾部预算引导",
            text: budgetLine,
          });
        }
      }
    }

    return {
      ...step,
      tools: enrichedTools,
      ...(promptContextId ? { promptContextId } : {}),
      guidance: {
        source: "reconstructed",
        ...(promptContextId ? { promptContextId } : {}),
        ...(budgetState ? { budgetState } : {}),
        ...(budgetLine ? { budgetLine, budgetEscalated } : {}),
        ...(events.length ? { events } : {}),
      },
    };
  });

  const promptContexts = [...mainContexts, ...auxContexts];
  const interventions = summarizeInterventions(steps);
  return {
    ...doc,
    summary: {
      ...doc.summary,
      promptFidelity: "reconstructed",
      interventions,
    },
    ...(promptContexts.length ? { promptContexts } : {}),
    steps,
    auxCalls,
  };
}
