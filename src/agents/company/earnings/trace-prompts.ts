import { ARTIFACT_LAYOUT_LIMITS, ARTIFACT_MAX_BLOCKS } from "../../../foundation/publishing/artifact-contract.ts";
import { composerGuide } from "../../../foundation/publishing/artifact/compose.ts";
import { ARTIFACT_VISUAL_LIMITS, ARTIFACT_VISUAL_SYSTEM } from "../../../foundation/publishing/artifact/qa.ts";
import { ARTIFACT_ARBITER_SYSTEM, ARTIFACT_REVIEW_LIMITS, ARTIFACT_REVIEW_SYSTEM } from "../../../foundation/publishing/artifact/review.ts";
import { PUBLIC_RESEARCH_GUIDE } from "../../market/shared/index.ts";
import type {
  TraceHarnessLimits,
  TracePromptContext,
  TracePromptFidelity,
  TraceStep,
} from "../../../ai/runs/article-trace-contract.ts";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../../lib/retry-policy.ts";
import { EARNINGS_QUESTION_REVIEW_SYSTEM } from "./earnings-handoff.ts";
import { memoryExtractionSystemPrompt } from "./memory-workflow.ts";
import { PERIODIC_BLOCKS } from "./periodic.ts";
import { FILING_SYSTEM, profileById, type ProfileId } from "./profiles.ts";
import { EXPECTATIONS_GUIDE, PERIODIC_EVIDENCE, PERIODIC_SYSTEM } from "./prompts.ts";
import { SEMANTIC_AUDIT_POLICY, SEMANTIC_AUDIT_SYSTEM } from "./semantic-audit.ts";
import { TOPIC_ROUTER_SYSTEM } from "./topic-router.ts";

const PROMPT_CHAR_CAP = 80_000;

export function filingExtraRules(
  profileId: ProfileId,
  mode?: string | null,
  hasFlow = false,
): Array<{ label: string; value: string }> {
  const requiredBlocks = profileId === "periodic" ? PERIODIC_BLOCKS.join(", ") : "summary";
  const rules: Array<{ label: string; value: string }> = [
    { label: "必填区块", value: requiredBlocks },
    {
      label: "HTML 布局约束",
      value: `最多 ${ARTIFACT_MAX_BLOCKS} 个区块 · h2 ≤ ${ARTIFACT_LAYOUT_LIMITS.headingChars} 字 · 表格 ≤ ${ARTIFACT_LAYOUT_LIMITS.tableColumns} 列 · 单元格 ≤ ${ARTIFACT_LAYOUT_LIMITS.cellChars} 字 · 卡片 ≤ ${ARTIFACT_LAYOUT_LIMITS.cards} · 徽章 ≤ ${ARTIFACT_LAYOUT_LIMITS.badges}`,
    },
    {
      label: "Web 检索限额",
      value: hasFlow ? "禁用外部 Web 搜索（CopyFlow 仅读归档材料）" : "最多 8 次 search · 最多 8 次网页读取",
    },
    {
      label: "发布前置闸门",
      value: "需完成至少 1 条 record_investment_impact 投资链、set_report_card（2–4 条要点 + 7 档方向信号），并通过独立内容审校 + 全文语义审计 + 浏览器视觉质检",
    },
  ];
  if (mode === "evolve") {
    rules.push({
      label: "专题演进规则",
      value: "需先读新到材料；若无实质新增可调用 confirm_no_revision 保守维持原版",
    });
  }
  return rules;
}

export function filingNudgeTemplate(profileId: ProfileId, mode?: string | null): string {
  if (mode === "resume") {
    return "Complete only the saved report's targeted repairs, then call finish early. Reuse saved evidence and read an original passage only to resolve a specific gap; independent reviews share the same provider allowance.";
  }
  if (mode === "evolve") {
    return "Inspect the existing published Artifact with outline/read_block, thoroughly read the newly arrived source(s) (Prepared Remarks and Q&A), and either batch surgical updates across affected blocks and call finish OR call confirm_no_revision if no material revision is needed.";
  }
  if (profileId === "periodic") {
    return "Continue the same research: finish the sources, facts, computations and context, then submit the complete report in one write_blocks call and call finish. If the report exists, batch every needed focused correction together before calling finish again.";
  }
  return "Continue reading and writing blocks, then call finish.";
}

export function buildFilingPromptContextTemplate(opts: {
  traceId: string;
  ticker: string;
  profileId: ProfileId;
  mode?: string | null;
  model?: string | null;
  effort?: string | null;
}): TracePromptContext {
  const profile = profileById(opts.profileId);
  const systemPrompt = opts.profileId === "periodic"
    ? `${EXPECTATIONS_GUIDE}\n${PERIODIC_SYSTEM(opts.ticker)}\n\n${composerGuide("agent")}\n${PERIODIC_EVIDENCE}\n${PUBLIC_RESEARCH_GUIDE}`
    : `${FILING_SYSTEM(opts.ticker)}\n${profile.prompt}\n\n${composerGuide("agent")}\n${PERIODIC_EVIDENCE}\n${PUBLIC_RESEARCH_GUIDE}`;

  return {
    id: `session:${opts.traceId}:report`,
    source: "reconstructed",
    phase: `filing.${opts.profileId}.material.v1`,
    label: `财报分析主会话 (${opts.profileId}${opts.mode ? ` · ${opts.mode}` : ""})`,
    model: opts.model ?? null,
    effort: opts.effort ?? profile.reasoning,
    systemPrompt: systemPrompt.slice(0, PROMPT_CHAR_CAP),
    systemPromptChars: systemPrompt.length,
    ...(systemPrompt.length > PROMPT_CHAR_CAP ? { systemPromptTruncated: true } : {}),
    nudgePrompt: filingNudgeTemplate(opts.profileId, opts.mode),
    limits: {
      maxTurns: profile.turns,
      hardTurnCap: 400,
      wallMs: profile.wallMs,
      maxOutputTokens: SEC_MODEL_OUTPUT_TOKENS,
      contextWindow: 128_000,
      callsPerTurn: null,
      resultChars: 90_000,
      maxQuietTurns: 2,
      toolExecution: "hybrid",
      settlement: "agent",
      outputFormat: "tool_loop",
      extraRules: filingExtraRules(opts.profileId, opts.mode),
    },
  };
}

type AuxPromptSpec = {
  key: string;
  label: string;
  systemPrompt: string;
  limits: TraceHarnessLimits;
};

function specForAuxStage(stage: string): AuxPromptSpec | null {
  if (stage.startsWith("artifact-review-")) {
    return {
      key: "aux:artifact-review",
      label: "区块内容独立审校",
      systemPrompt: `${ARTIFACT_REVIEW_SYSTEM}\nReturn one valid JSON object only.`,
      limits: {
        maxOutputTokens: ARTIFACT_REVIEW_LIMITS.maxTokens,
        wallMs: 300_000,
        outputFormat: "json_object",
        extraRules: [
          { label: "单源截断上限", value: `${ARTIFACT_REVIEW_LIMITS.sourceChars.toLocaleString("en-US")} 字符` },
          { label: "总来源预算", value: `${ARTIFACT_REVIEW_LIMITS.totalSourcesChars.toLocaleString("en-US")} 字符` },
          { label: "已核验事实预算", value: `${ARTIFACT_REVIEW_LIMITS.establishedChars.toLocaleString("en-US")} 字符` },
          { label: "检索补充预算", value: `${ARTIFACT_REVIEW_LIMITS.foundChars.toLocaleString("en-US")} 字符` },
        ],
      },
    };
  }
  if (stage.startsWith("artifact-arbiter-")) {
    return {
      key: "aux:artifact-arbiter",
      label: "审校异议独立裁决",
      systemPrompt: ARTIFACT_ARBITER_SYSTEM,
      limits: {
        maxOutputTokens: 16_000,
        wallMs: 300_000,
        outputFormat: "json_schema (strict)",
      },
    };
  }
  if (stage === "filing-semantic-audit" || stage.startsWith("filing-block-audit-") || stage === "filing-consistency-audit" || stage === "filing-omission-audit") {
    const label = stage.startsWith("filing-block-audit-")
      ? "区块语义与计算审计 (Plan A Stage 1)"
      : stage === "filing-consistency-audit"
        ? "跨区块口径与结论一致性审计 (Plan A Stage 2)"
        : stage === "filing-omission-audit"
          ? "当期漏项与否定披露审计 (Plan A Stage 3)"
          : "全文语义与一致性审计";
    const key = stage.startsWith("filing-block-audit-") ? "aux:filing-block-audit" : `aux:${stage}`;
    return {
      key,
      label,
      systemPrompt: SEMANTIC_AUDIT_SYSTEM,
      limits: {
        maxOutputTokens: 16_000,
        wallMs: 240_000,
        outputFormat: "json_object",
        extraRules: [
          { label: "审计策略", value: SEMANTIC_AUDIT_POLICY },
        ],
      },
    };
  }
  if (stage === "artifact-visual" || stage.startsWith("artifact-visual-qa")) {
    return {
      key: "aux:artifact-visual",
      label: "浏览器多视口视觉质检",
      systemPrompt: ARTIFACT_VISUAL_SYSTEM,
      limits: {
        maxOutputTokens: 16_000,
        wallMs: 300_000,
        outputFormat: "json_schema (strict)",
        extraRules: [
          { label: "截图上限", value: `最多 ${ARTIFACT_VISUAL_LIMITS.maxImages} 张` },
          { label: "检验视口", value: ARTIFACT_VISUAL_LIMITS.viewports.join(" / ") },
          { label: "通过标准", value: ARTIFACT_VISUAL_LIMITS.passRule },
        ],
      },
    };
  }
  if (stage.startsWith("artifact-designer")) {
    return {
      key: "aux:artifact-designer",
      label: "舞台视觉设计子代理",
      systemPrompt: "Stage Designer subagent collaborating with the lead research agent to arrange Tailwind layout, charts, and custom theme-safe SVG diagrams.",
      limits: {
        maxOutputTokens: 16_000,
        wallMs: 240_000,
        outputFormat: "tool_loop",
      },
    };
  }
  if (stage === "topic-router") {
    return {
      key: "aux:topic-router",
      label: "披露路由分类",
      systemPrompt: `${TOPIC_ROUTER_SYSTEM}\nReturn one valid JSON object only.`,
      limits: {
        outputFormat: "json_object",
      },
    };
  }
  if (stage === "earnings-release-questions") {
    return {
      key: "aux:earnings-release-questions",
      label: "业绩会追踪问题核验",
      systemPrompt: EARNINGS_QUESTION_REVIEW_SYSTEM,
      limits: {
        outputFormat: "json_schema (strict)",
        extraRules: [{ label: "问题上限", value: "最多保留 4 条具实证来源的追踪问题" }],
      },
    };
  }
  if (stage === "memory-extract") {
    return {
      key: "aux:memory-extract",
      label: "公司记忆抽取",
      systemPrompt: `${memoryExtractionSystemPrompt()}\nReturn one valid JSON object only.`,
      limits: {
        outputFormat: "json_object",
      },
    };
  }
  return null;
}

export function enrichFilingAuxCalls(
  auxCalls: readonly TraceStep[],
  source: TracePromptFidelity,
): { auxCalls: TraceStep[]; auxPromptContexts: TracePromptContext[] } {
  const contextsByKey = new Map<string, TracePromptContext>();
  const enriched = auxCalls.map(call => {
    const spec = specForAuxStage(call.phase);
    if (!spec) return call;
    if (!contextsByKey.has(spec.key)) {
      contextsByKey.set(spec.key, {
        id: spec.key,
        source,
        phase: call.phase,
        label: spec.label,
        model: call.model,
        effort: call.effort ?? null,
        systemPrompt: spec.systemPrompt.slice(0, PROMPT_CHAR_CAP),
        systemPromptChars: spec.systemPrompt.length,
        ...(spec.systemPrompt.length > PROMPT_CHAR_CAP ? { systemPromptTruncated: true } : {}),
        limits: spec.limits,
      });
    }
    return {
      ...call,
      promptContextId: spec.key,
      guidance: {
        source,
        promptContextId: spec.key,
        ...(call.guidance?.events?.length ? { events: call.guidance.events } : {}),
      },
    };
  });
  return { auxCalls: enriched, auxPromptContexts: [...contextsByKey.values()] };
}
