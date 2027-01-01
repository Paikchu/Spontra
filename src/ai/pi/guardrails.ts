export type GuardrailConfig = {
  dedupWindow: number;
  maxIdenticalCalls: number;
  consecutiveErrorWarn: number;
  consecutiveErrorTrip: number;
  maxYieldRepairs: number;
};

export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  dedupWindow: 10,
  maxIdenticalCalls: 2,
  consecutiveErrorWarn: 3,
  consecutiveErrorTrip: 6,
  maxYieldRepairs: 2,
};

export type GuardrailStopReason = "consecutive_errors" | null;

export type GuardrailStats = {
  blockedDuplicates: number;
  maxConsecutiveErrors: number;
  errorCircuitWarnings: number;
  stopReason: GuardrailStopReason;
};

export type GuardrailState = {
  recentCalls: Array<{ fp: string; tool: string }>;
  consecutiveErrors: number;
  totalRequests?: number;
  resumeRequests?: number;
  stats: GuardrailStats;
};

const MUTATING_TOOLS = new Set(["write", "edit", "delete"]);

export function createGuardrailState(): GuardrailState {
  return {
    recentCalls: [],
    consecutiveErrors: 0,
    totalRequests: 0,
    resumeRequests: 0,
    stats: {
      blockedDuplicates: 0,
      maxConsecutiveErrors: 0,
      errorCircuitWarnings: 0,
      stopReason: null,
    },
  };
}

export function parseGuardrailState(raw: string | null | undefined): GuardrailState {
  if (!raw) return createGuardrailState();
  try {
    const parsed = JSON.parse(raw) as Partial<GuardrailState>;
    const base = createGuardrailState();
    return {
      recentCalls: Array.isArray(parsed.recentCalls) ? parsed.recentCalls : [],
      consecutiveErrors: typeof parsed.consecutiveErrors === "number" ? parsed.consecutiveErrors : 0,
      totalRequests: typeof parsed.totalRequests === "number" ? parsed.totalRequests : 0,
      resumeRequests: typeof parsed.resumeRequests === "number" ? parsed.resumeRequests : 0,
      stats: {
        ...base.stats,
        ...(parsed.stats && typeof parsed.stats === "object" ? parsed.stats : {}),
      },
    };
  } catch {
    return createGuardrailState();
  }
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function canonicalizeValue(value: unknown, normalizeWhitespace = false): unknown {
  if (typeof value === "string") {
    return normalizeWhitespace ? value.replace(/\s+/g, " ").trim() : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, normalizeWhitespace));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        out[key] = canonicalizeValue(val, normalizeWhitespace && key === "command");
      }
    }
    return out;
  }
  return value;
}

export function canonicalToolFingerprint(toolName: string, args: unknown): string {
  const canonical = canonicalizeValue(args ?? {}, toolName === "exec");
  return `${toolName}:${fnv1aHex(JSON.stringify(canonical))}`;
}

export function isToolResultFailure(
  toolName: string,
  result: { isError?: boolean; output?: readonly { type: string; text?: string }[] },
): boolean {
  if (result.isError) return true;
  const text = (result.output ?? [])
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
  if (!text) return false;
  if (toolName === "exec" && /"exitCode"\s*:\s*(?!0\b)-?\d+/.test(text)) {
    return true;
  }
  return false;
}

export function evaluateBeforeTool(
  state: GuardrailState,
  call: { name: string; arguments: unknown },
  config: GuardrailConfig = DEFAULT_GUARDRAIL_CONFIG,
): { block?: string } {
  if (MUTATING_TOOLS.has(call.name)) return {};
  const fp = canonicalToolFingerprint(call.name, call.arguments);

  const priorCount = state.recentCalls.filter((entry) => entry.fp === fp).length;
  if (priorCount >= config.maxIdenticalCalls) {
    state.stats.blockedDuplicates += 1;
    return {
      block:
        "系统提示 [重复调用拦截]：检测到连续使用相同参数重复调用工具且工作区无新变化。请调整查询参数、读取其他资料，或基于现有信息推进研究与写作。",
    };
  }

  state.recentCalls.push({ fp, tool: call.name });
  if (state.recentCalls.length > config.dedupWindow) {
    state.recentCalls = state.recentCalls.slice(-config.dedupWindow);
  }
  return {};
}

export function evaluateAfterTool(
  state: GuardrailState,
  call: { name: string; arguments: unknown },
  result: { isError?: boolean; output?: readonly { type: string; text?: string }[] },
  config: GuardrailConfig = DEFAULT_GUARDRAIL_CONFIG,
): { appendWarning?: string; tripCircuit?: boolean } {
  if (!isToolResultFailure(call.name, result)) {
    state.consecutiveErrors = 0;
    if (MUTATING_TOOLS.has(call.name)) {
      state.recentCalls = [];
    }
    return {};
  }

  state.consecutiveErrors += 1;
  if (state.consecutiveErrors > state.stats.maxConsecutiveErrors) {
    state.stats.maxConsecutiveErrors = state.consecutiveErrors;
  }

  if (state.consecutiveErrors >= config.consecutiveErrorTrip) {
    state.stats.stopReason = "consecutive_errors";
    return {
      tripCircuit: true,
      appendWarning: `\n\n[系统熔断：连续 ${state.consecutiveErrors} 次工具调用失败，已终止继续重试。]`,
    };
  }

  if (state.consecutiveErrors >= config.consecutiveErrorWarn) {
    state.stats.errorCircuitWarnings += 1;
    return {
      appendWarning: `\n\n[系统提示：已连续 ${state.consecutiveErrors} 次工具调用失败。请停止重复失败的操作，检查参数或直接基于已掌握的资料收束并撰写中文报告（明确说明数据局限）。]`,
    };
  }

  return {};
}

export function recordModelRequest(state: GuardrailState): number {
  state.totalRequests = (state.totalRequests ?? 0) + 1;
  state.resumeRequests = (state.resumeRequests ?? 0) + 1;
  return state.totalRequests;
}
