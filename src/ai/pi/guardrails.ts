import type { ComputerFsLike } from "../computer/contract.ts";

export type GuardrailConfig = {
  dedupWindow: number;
  maxIdenticalCalls: number;
  stagnationWarnTurns: number;
  stagnationStopTurns: number;
  consecutiveErrorWarn: number;
  consecutiveErrorTrip: number;
  maxYieldRepairs: number;
  bailoutHint?: string;
};

export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  dedupWindow: 10,
  maxIdenticalCalls: 2,
  stagnationWarnTurns: 6,
  stagnationStopTurns: 10,
  consecutiveErrorWarn: 3,
  consecutiveErrorTrip: 6,
  maxYieldRepairs: 2,
};

export type GuardrailStopReason = "stagnation" | "consecutive_errors" | null;

export type GuardrailStats = {
  blockedDuplicates: number;
  maxConsecutiveErrors: number;
  maxZeroDeltaTurns: number;
  stagnationWarnings: number;
  errorCircuitWarnings: number;
  stopReason: GuardrailStopReason;
};

export type GuardrailState = {
  recentCalls: Array<{ fp: string; tool: string }>;
  readPaths: string[];
  lastOutDigest: string;
  mutatedSinceCheck: boolean;
  newInfoSinceCheck: boolean;
  zeroDeltaTurns: number;
  consecutiveErrors: number;
  lastCheckedTurn?: number;
  totalRequests?: number;
  resumeRequests?: number;
  stats: GuardrailStats;
};

const MUTATING_TOOLS = new Set(["write", "edit", "delete"]);
const READ_TOOLS = new Set(["read", "grep", "ls", "find"]);
const MAX_TRACKED_READS = 500;

export function createGuardrailState(): GuardrailState {
  return {
    recentCalls: [],
    readPaths: [],
    lastOutDigest: "",
    mutatedSinceCheck: false,
    newInfoSinceCheck: false,
    zeroDeltaTurns: 0,
    consecutiveErrors: 0,
    lastCheckedTurn: 0,
    totalRequests: 0,
    resumeRequests: 0,
    stats: {
      blockedDuplicates: 0,
      maxConsecutiveErrors: 0,
      maxZeroDeltaTurns: 0,
      stagnationWarnings: 0,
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
      readPaths: Array.isArray(parsed.readPaths) ? parsed.readPaths : [],
      lastOutDigest: typeof parsed.lastOutDigest === "string" ? parsed.lastOutDigest : "",
      mutatedSinceCheck: Boolean(parsed.mutatedSinceCheck),
      newInfoSinceCheck: Boolean(parsed.newInfoSinceCheck),
      zeroDeltaTurns: typeof parsed.zeroDeltaTurns === "number" ? parsed.zeroDeltaTurns : 0,
      consecutiveErrors: typeof parsed.consecutiveErrors === "number" ? parsed.consecutiveErrors : 0,
      lastCheckedTurn: typeof parsed.lastCheckedTurn === "number" ? parsed.lastCheckedTurn : 0,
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
        "System Warning [action-dedup]: Duplicate call blocked (identical arguments repeated with no workspace change). Change parameters, inspect a different file, or proceed with available data.",
    };
  }

  state.recentCalls.push({ fp, tool: call.name });
  if (state.recentCalls.length > config.dedupWindow) {
    state.recentCalls = state.recentCalls.slice(-config.dedupWindow);
  }
  return {};
}

function normalizeVolatileOutput(text: string): string {
  return text
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<ts>")
    .replace(/"durationMs"\s*:\s*\d+/g, '"durationMs":0')
    .replace(/\s+/g, " ")
    .trim();
}

export function evaluateAfterTool(
  state: GuardrailState,
  call: { name: string; arguments: unknown },
  result: { isError?: boolean; output?: readonly { type: string; text?: string }[] },
  config: GuardrailConfig = DEFAULT_GUARDRAIL_CONFIG,
): { appendWarning?: string; tripCircuit?: boolean } {
  const bailoutHint =
    config.bailoutHint ??
    "conclude cleanly by writing your verified deliverables (or explicit insufficient-data gaps) as specified in /workspace/CONTRACT.md.";
  if (!isToolResultFailure(call.name, result)) {
    state.consecutiveErrors = 0;
    if (MUTATING_TOOLS.has(call.name)) {
      state.recentCalls = [];
      state.mutatedSinceCheck = true;
    } else if (READ_TOOLS.has(call.name) || call.name === "exec") {
      const rawText = result.output?.map(p => p.text ?? "").join("").trim() ?? "";
      if (rawText) {
        const fp = canonicalToolFingerprint(call.name, call.arguments);
        const normalized = call.name === "exec" ? `${fp}:${normalizeVolatileOutput(rawText)}` : rawText;
        const digest = fnv1aHex(normalized);
        if (!state.readPaths.includes(digest)) {
          state.readPaths = [...state.readPaths.slice(1 - MAX_TRACKED_READS), digest];
          state.newInfoSinceCheck = true;
        }
      }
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
      appendWarning: `\n\n[System Circuit Breaker: ${state.consecutiveErrors} consecutive tool/exec failures reached. Stopping run to prevent unproductive retries.]`,
    };
  }

  if (state.consecutiveErrors >= config.consecutiveErrorWarn) {
    state.stats.errorCircuitWarnings += 1;
    return {
      appendWarning: `\n\n[System Circuit Breaker: ${state.consecutiveErrors} consecutive tool/exec failures. Stop repeating the failing approach — inspect the exact file/schema once, simplify your code, or ${bailoutHint}]`,
    };
  }

  return {};
}

export function evaluateTurnProgress(
  state: GuardrailState,
  outDigest: string,
  turnCount: number,
  config: GuardrailConfig = DEFAULT_GUARDRAIL_CONFIG,
): { steerMessage?: string; earlyExit?: boolean } {
  const prevTurn = state.lastCheckedTurn ?? 0;
  if (turnCount <= prevTurn) {
    return {};
  }
  state.lastCheckedTurn = turnCount;

  if (turnCount <= 1) {
    state.lastOutDigest = outDigest;
    state.mutatedSinceCheck = false;
    state.newInfoSinceCheck = false;
    return {};
  }

  const outChanged = outDigest !== state.lastOutDigest;
  const progressed = state.mutatedSinceCheck || state.newInfoSinceCheck || outChanged;
  state.lastOutDigest = outDigest;
  state.mutatedSinceCheck = false;
  state.newInfoSinceCheck = false;

  if (progressed) {
    state.zeroDeltaTurns = 0;
    if (outChanged) {
      state.recentCalls = [];
    }
    return {};
  }

  state.zeroDeltaTurns += 1;
  if (state.zeroDeltaTurns > state.stats.maxZeroDeltaTurns) {
    state.stats.maxZeroDeltaTurns = state.zeroDeltaTurns;
  }

  if (state.zeroDeltaTurns >= config.stagnationStopTurns) {
    state.stats.stopReason = "stagnation";
    return { earlyExit: true };
  }

  if (state.zeroDeltaTurns >= config.stagnationWarnTurns) {
    state.stats.stagnationWarnings += 1;
    const bailoutHint =
      config.bailoutHint ??
      "write your final deliverables (or conclude honestly with explicit insufficient-data gaps per /workspace/CONTRACT.md).";
    return {
      steerMessage: `System Warning [stagnation]: No new workspace files or outputs detected across the last ${state.zeroDeltaTurns} turns. Stop exploratory probes and ${bailoutHint}`,
    };
  }

  return {};
}

export function recordModelRequest(state: GuardrailState): number {
  state.totalRequests = (state.totalRequests ?? 0) + 1;
  state.resumeRequests = (state.resumeRequests ?? 0) + 1;
  return state.totalRequests;
}

/** Resets run-local loop/error counters before resuming a checkpoint while preserving cumulative stats. */
export function resetGuardrailsForResume(state: GuardrailState): void {
  state.recentCalls = [];
  state.lastOutDigest = "";
  state.mutatedSinceCheck = false;
  state.newInfoSinceCheck = false;
  state.zeroDeltaTurns = 0;
  state.consecutiveErrors = 0;
  state.lastCheckedTurn = 0;
  state.resumeRequests = 0;
  state.stats.stopReason = null;
}

export async function computeWorkspaceOutDigest(fs: ComputerFsLike, outDir = "/workspace/out"): Promise<string> {
  try {
    const found = await fs.find(outDir);
    const files = found
      .filter((entry) => entry.type === "file")
      .map((entry) => entry.path)
      .sort();
    const lines = await Promise.all(
      files.map(async (path) => {
        const st = (await fs.stat(path).catch(() => null)) as { size?: number; mtimeMs?: number; mtime?: number | string } | null;
        const size = typeof st?.size === "number" ? st.size : -1;
        const mtime = typeof st?.mtimeMs === "number" ? st.mtimeMs : st?.mtime ?? "";
        return `${path}:${size}:${mtime}`;
      }),
    );
    return fnv1aHex(lines.join("\n"));
  } catch {
    return "empty";
  }
}
