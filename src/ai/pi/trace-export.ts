import {
  AssistantEntry,
  CompactionEntry,
  ToolResultEntry,
  type EntryRecord,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { normalizeUsage } from "../runs/article-trace.ts";
import type {
  TraceCompaction,
  TraceGuidanceEvent,
  TracePromptContext,
  TraceStep,
  TraceToolCall,
  TraceToolSpec,
} from "../runs/article-trace-contract.ts";

export type PiSessionTrace = {
  operationId: string;
  kind: string;
  model: string;
  effort: string;
  startedAt: string;
  endedAt: string;
  turns: number;
  spent: number;
  capped: boolean;
  promptContext?: TracePromptContext;
  steps: TraceStep[];
};

const PROMPT_CAPTURE_CHARS = 80_000;
const THINKING_CAPTURE_CHARS = 40_000;
const TEXT_CAPTURE_CHARS = 20_000;
const ARGS_CAPTURE_CHARS = 4_000;

function formatToolResultObservation(msg: ToolResultMessage): string {
  const parts: string[] = [];
  for (const part of msg.content ?? []) {
    if (part.type === "text") {
      parts.push(part.text);
    } else if (part.type === "image") {
      parts.push(`[image:${part.mimeType}]`);
    }
  }
  const joined = parts.join("\n").trim();
  const cap = msg.isError ? 10_000 : 6_000;
  return joined.slice(0, cap);
}

/**
 * Losslessly projects Pi Durable's native `EntryRecord[]` transcript into Spontra's
 * Admin Trace `TraceStep[]` format — eliminating all shadow trace tables.
 */
export function projectPiEntriesToTraceSteps(
  entries: readonly EntryRecord[],
  meta: {
    phase: string;
    model: string;
    provider: string;
    effort: string;
    promptContextId: string;
    maxTurns?: number | null;
    wallMs?: number | null;
  },
): TraceStep[] {
  const steps: TraceStep[] = [];
  const callIndex = new Map<string, { stepIdx: number; toolIdx: number }>();
  let pendingCompactions: TraceCompaction[] = [];

  for (const entry of entries) {
    if (CompactionEntry.is(entry)) {
      const msg = entry.model?.[0];
      const summaryText =
        msg && msg.role === "user" && typeof msg.content === "string"
          ? msg.content.slice(0, 12_000)
          : undefined;
      pendingCompactions.push({
        reason: entry.data?.reason ?? "threshold",
        entries: 0,
        at: new Date().toISOString(),
        ...(summaryText ? { summaryText } : {}),
      });
      continue;
    }

    if (AssistantEntry.is(entry)) {
      const msg = entry.model?.[0] as AssistantMessage | undefined;
      if (!msg || msg.role !== "assistant") continue;

      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const tools: TraceToolCall[] = [];
      const stepIdx = steps.length;

      for (const block of msg.content ?? []) {
        if (block.type === "text" && block.text.trim()) {
          textParts.push(block.text.trim());
        } else if (block.type === "thinking" && block.thinking.trim()) {
          thinkingParts.push(block.thinking.trim());
        } else if (block.type === "toolCall") {
          const rawArgs = typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {});
          const toolIdx = tools.length;
          tools.push({
            callId: block.id,
            name: block.name.slice(0, 64),
            args: rawArgs.slice(0, ARGS_CAPTURE_CHARS),
            observation: "",
            durationMs: null,
            startedAt: null,
            error: false,
            ...(rawArgs.length > ARGS_CAPTURE_CHARS ? { truncated: true } : {}),
          });
          callIndex.set(block.id, { stepIdx, toolIdx });
        }
      }

      const rawThinking = thinkingParts.join("\n\n");
      const rawText = textParts.join("\n").trim();
      const startedMs = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
      const llmDurationMs = typeof msg.durationMs === "number" ? Math.max(0, Math.round(msg.durationMs)) : 0;
      const endedMs = startedMs + llmDurationMs;
      const u = msg.usage;
      const inputTokens = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
      const events: TraceGuidanceEvent[] = pendingCompactions.map((c) => ({
        kind: "compaction",
        timing: "before",
        tone: "warn",
        label: "上下文压缩注入",
        text: c.summaryText || `${c.reason}`,
        meta: { reason: c.reason },
      }));

      const turn = steps.length + 1;
      const failed = msg.stopReason === "error" || msg.stopReason === "aborted";
      steps.push({
        step: turn,
        phase: meta.phase,
        kind: "pi-turn",
        model: msg.responseModel ?? msg.model ?? meta.model,
        provider: msg.provider ?? meta.provider,
        effort: msg.providerThinkingLevel ?? msg.thinkingLevel ?? meta.effort,
        startedAt: new Date(startedMs).toISOString(),
        endedAt: new Date(endedMs).toISOString(),
        llmDurationMs,
        toolDurationMs: 0,
        totalDurationMs: llmDurationMs,
        ...(msg.stopReason ? { stopReason: String(msg.stopReason) } : {}),
        ...(failed ? { error: String(msg.errorMessage ?? msg.stopReason).slice(0, 1000) } : {}),
        usage: normalizeUsage({
          inputTokens,
          cachedTokens: u?.cacheRead ?? 0,
          uncachedInputTokens: (u?.input ?? 0) + (u?.cacheWrite ?? 0),
          outputTokens: u?.output ?? 0,
          reasoningTokens: typeof u?.reasoning === "number" ? u.reasoning : null,
          cacheWriteTokens: u?.cacheWrite ?? 0,
          totalTokens: u?.totalTokens ?? inputTokens + (u?.output ?? 0),
        }),
        thinking: rawThinking.slice(0, THINKING_CAPTURE_CHARS),
        ...(rawThinking.length > THINKING_CAPTURE_CHARS ? { thinkingTruncated: true } : {}),
        text: rawText.slice(0, TEXT_CAPTURE_CHARS),
        tools,
        ...(pendingCompactions.length ? { compactions: pendingCompactions } : {}),
        promptContextId: meta.promptContextId,
        guidance: {
          source: "captured",
          promptContextId: meta.promptContextId,
          budgetState: {
            turn,
            maxTurns: meta.maxTurns ?? null,
            turnsRemaining: meta.maxTurns ? Math.max(0, meta.maxTurns - turn) : null,
            wallMs: meta.wallMs ?? null,
          },
          ...(events.length ? { events } : {}),
        },
      });
      pendingCompactions = [];
      continue;
    }

    if (ToolResultEntry.is(entry)) {
      const msg = entry.model?.[0] as ToolResultMessage | undefined;
      if (!msg || msg.role !== "toolResult") continue;
      const loc = callIndex.get(msg.toolCallId);
      if (!loc) continue;
      const step = steps[loc.stepIdx];
      const tool = step?.tools[loc.toolIdx];
      if (!step || !tool) continue;

      const obs = formatToolResultObservation(msg);
      const dur = typeof msg.durationMs === "number" ? Math.max(0, Math.round(msg.durationMs)) : null;
      const endTs = typeof msg.timestamp === "number" ? msg.timestamp : null;
      const startTs = endTs !== null && dur !== null ? endTs - dur : null;

      tool.observation = obs;
      tool.error = Boolean(msg.isError);
      tool.durationMs = dur;
      tool.startedAt = startTs !== null ? new Date(startTs).toISOString() : null;
      if (msg.content?.some((p) => p.type === "text" && p.text.length > (msg.isError ? 10_000 : 6_000))) {
        tool.truncated = true;
      }

      if (dur !== null) {
        step.toolDurationMs += dur;
        step.totalDurationMs = step.llmDurationMs + step.toolDurationMs;
        if (endTs !== null) {
          step.endedAt = new Date(endTs).toISOString();
        }
      }
    }
  }

  return steps;
}

export function buildPromptContext(meta: {
  operationId: string;
  phase: string;
  label?: string;
  model: string;
  effort: string;
  systemPrompt: string;
  openingPrompt?: string | null;
  maxTurns: number;
  wallMs: number;
  maxTokens?: number | null;
  strictBudget?: boolean;
  tools: TraceToolSpec[];
}): TracePromptContext {
  const opening = meta.openingPrompt ?? null;
  return {
    id: `session:${meta.operationId}`,
    source: "captured",
    phase: meta.phase,
    ...(meta.label ? { label: meta.label } : {}),
    model: meta.model,
    effort: meta.effort,
    systemPrompt: meta.systemPrompt.slice(0, PROMPT_CAPTURE_CHARS),
    systemPromptChars: meta.systemPrompt.length,
    ...(meta.systemPrompt.length > PROMPT_CAPTURE_CHARS ? { systemPromptTruncated: true } : {}),
    ...(opening !== null
      ? {
          openingPrompt: opening.slice(0, PROMPT_CAPTURE_CHARS),
          openingPromptChars: opening.length,
          ...(opening.length > PROMPT_CAPTURE_CHARS ? { openingPromptTruncated: true } : {}),
        }
      : {}),
    limits: {
      maxTurns: meta.maxTurns,
      hardTurnCap: meta.maxTurns,
      wallMs: meta.wallMs,
      maxTokens: meta.maxTokens ?? null,
      strictBudget: Boolean(meta.strictBudget),
      toolExecution: "parallel",
      settlement: "agent",
    },
    tools: meta.tools,
  };
}
