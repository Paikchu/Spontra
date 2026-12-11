import { z } from "zod";
import type { AnalysisEnv } from "../../operations.ts";
import { defineTool, type AnyTool } from "../tools/registry.ts";
import type {
  SandboxBashToolState,
  SandboxExecutor,
  SandboxMeterSnapshot,
  SandboxWorkspaceSpec,
} from "./contract.ts";
import { ensureWorkspaceReady, listOutFiles, syncOutToR2, WORKSPACE_LOGS, WORKSPACE_ROOT } from "./workspace.ts";

export const DEFAULT_STDOUT_SPILL_CHARS = 20_000;
export const DEFAULT_STDERR_SPILL_CHARS = 4_096;
const HEAD_PREVIEW_CHARS = 10_000;
const TAIL_PREVIEW_CHARS = 6_000;
const DEFAULT_BASH_TIMEOUT_SEC = 60;
const MAX_BASH_TIMEOUT_SEC = 300;

/**
 * Minimal FreeHand-style runtime prompt (~230 words): describes only the execution loop,
 * the single `bash` tool, directory boundaries, meter semantics, and where `/workspace/CONTRACT.md` lives.
 */
export const FREEHAND_RUNTIME_PROMPT = `You are an autonomous analytical agent running inside an isolated Linux sandbox.
Every reply either calls the \`bash\` tool or ends your turn to submit your work for deterministic verification and review.

Tool: \`bash\`.
Call \`bash\` at most once per turn (chain shell steps with \`&&\` or one Python script).
Use \`bash\` to inspect inputs, run Python scripts, compute metrics, write deliverables, and validate outputs. You can pass \`timeoutSec\` (5–300, default 60) for longer scripts.

Workspace layout (\`/workspace\`):
- \`/workspace/in/\` (read-only): all prepared primary materials, tables, facts, prior reports, and ledgers.
- \`/workspace/out/\` (writable): all deliverables you produce.
- \`/workspace/review/\`: automated gate issues (and screenshots, when available) from any failed submission.
- \`/workspace/.logs/\`: full logs for large command outputs automatically spilled here to preserve your context window.

Read \`/workspace/CONTRACT.md\` first to see the exact deliverable schemas, data-provenance rules, and quality requirements for this task.
Efficiency: batch multi-file exploration (manifest, \`facts.jsonl\` queries, CSV tables, multiple sections) into one Python script per \`bash\` call instead of many small \`head\`/\`sed\`/\`grep\` turns, and batch writing deliverables in 1–3 heredoc/Python turns.
Before finishing, you may run \`python3 /workspace/check.py\` to catch structural, JSON, HTML, or provenance binding mistakes locally.
To write multi-line scripts reliably, prefer heredocs (\`cat <<'EOF' > /workspace/out/calc.py\`).

After each tool call, a single \`[meter]\` line reports your turn count, context usage, prompt cache hit rate, cumulative tokens, and elapsed time.`;

export function formatSandboxMeter(m: SandboxMeterSnapshot): string {
  const ctxK = (m.contextChars / 1000).toFixed(1);
  const winK = (m.contextWindowChars / 1000).toFixed(0);
  const ctxPct = m.contextWindowChars > 0 ? ((m.contextChars / m.contextWindowChars) * 100).toFixed(1) : "0.0";
  const totalIn = m.inputTokens + m.cachedTokens;
  const cachePct = totalIn > 0 ? Math.round((m.cachedTokens / totalIn) * 100) : 0;
  const inK = (totalIn / 1000).toFixed(1);
  const outK = (m.outputTokens / 1000).toFixed(1);
  const elapsedS = Math.round(m.elapsedMs / 1000);
  const wallS = Math.round(m.wallMs / 1000);
  return `[meter] turn=${m.turn}/${m.maxTurns} | ctx=${ctxK}k/${winK}k (${ctxPct}%) | cache=${cachePct}% | tokens=${inK}k_in/${outK}k_out | elapsed=${elapsedS}s/${wallS}s`;
}

export async function spillOversizedOutput(
  exec: SandboxExecutor,
  text: string,
  turn: number,
  stream: "stdout" | "stderr",
  threshold: number,
): Promise<{ content: string; logPath: string | null; spilled: boolean }> {
  if (text.length <= threshold) {
    return { content: text, logPath: null, spilled: false };
  }
  const logPath = `${WORKSPACE_LOGS}/turn_${turn}.${stream}.log`;
  await exec.mkdir(WORKSPACE_LOGS, { recursive: true });
  await exec.writeFile(logPath, text);
  const lines = text.split("\n").length;
  const head = text.slice(0, HEAD_PREVIEW_CHARS);
  const tail = text.slice(-TAIL_PREVIEW_CHARS);
  const omitted = text.length - head.length - tail.length;
  return {
    spilled: true,
    logPath,
    content: `${head}\n\n... [${omitted} chars / ${lines} total lines spilled to ${logPath}; inspect with grep, python3, head, or tail] ...\n\n${tail}`,
  };
}

function clampTimeoutSec(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_BASH_TIMEOUT_SEC;
  return Math.min(MAX_BASH_TIMEOUT_SEC, Math.max(5, Math.floor(raw)));
}

/**
 * Wraps the user command so timeouts terminate the entire process group via `timeout -k 5 -s KILL`
 * when available, avoiding orphaned background child processes inside the container.
 */
export function buildProcessGroupCommand(command: string, timeoutSec: number): string[] {
  const encoded = btoa(
    Array.from(new TextEncoder().encode(command), (b) => String.fromCharCode(b)).join(""),
  );
  const runner = [
    `SCRIPT=$(printf '%s' '${encoded}' | base64 -d)`,
    `if command -v timeout >/dev/null 2>&1; then`,
    `  timeout -k 5 ${timeoutSec} /bin/bash -lc "$SCRIPT"`,
    `else`,
    `  /bin/bash -lc "$SCRIPT"`,
    `fi`,
  ].join("\n");
  return ["/bin/bash", "-lc", runner];
}

export type BashToolDeps<S extends SandboxBashToolState> = {
  env: Pick<AnalysisEnv, "SEC_FILINGS">;
  getExecutor(state: S): SandboxExecutor;
  workspaceSpec(state: S): SandboxWorkspaceSpec;
  stdoutSpillChars?: number;
  stderrSpillChars?: number;
};

const bashParams = z.object({
  command: z.string().min(1).describe("Bash command or script to execute inside /workspace."),
  timeoutSec: z.number().int().min(5).max(MAX_BASH_TIMEOUT_SEC).optional().describe("Optional command timeout in seconds (5–300, default 60)."),
});

export function createBashTool<S extends SandboxBashToolState>(deps: BashToolDeps<S>): AnyTool<S> {
  const tool = defineTool<S>();
  const stdoutLimit = deps.stdoutSpillChars ?? DEFAULT_STDOUT_SPILL_CHARS;
  const stderrLimit = deps.stderrSpillChars ?? DEFAULT_STDERR_SPILL_CHARS;

  return tool({
    name: "bash",
    description:
      "Execute a bash command inside the isolated /workspace sandbox. Read inputs from /workspace/in/, write scripts and deliverables to /workspace/out/.",
    parameters: bashParams,
    timeoutMs: (MAX_BASH_TIMEOUT_SEC + 30) * 1000,
    async execute(args, ctx) {
      const state = ctx.state;
      const exec = deps.getExecutor(state);
      const spec = deps.workspaceSpec(state);
      await ensureWorkspaceReady(exec, deps.env, spec);
      state.workspaceReady = true;

      const timeoutSec = clampTimeoutSec(args.timeoutSec);
      const turn = state.turn ?? 1;
      const argv = buildProcessGroupCommand(args.command, timeoutSec);
      const res = await exec.exec(argv, {
        cwd: WORKSPACE_ROOT,
        timeoutMs: (timeoutSec + 10) * 1000,
      });

      const [stdoutSpill, stderrSpill, outFiles] = await Promise.all([
        spillOversizedOutput(exec, res.stdout, turn, "stdout", stdoutLimit),
        spillOversizedOutput(exec, res.stderr, turn, "stderr", stderrLimit),
        listOutFiles(exec),
      ]);

      state.changedOutFiles = outFiles;
      state.lastLogs = [stdoutSpill.logPath, stderrSpill.logPath].filter((x): x is string => Boolean(x));

      await syncOutToR2(exec, deps.env, spec.operationId).catch(() => false);

      return {
        exitCode: res.exitCode,
        timedOut: Boolean(res.timedOut || res.exitCode === 124 || res.exitCode === 137),
        durationMs: res.durationMs,
        stdout: stdoutSpill.content,
        stderr: stderrSpill.content,
        outFiles,
        spilledLogs: state.lastLogs,
      };
    },
    observe(_args, result) {
      const parts = [
        `exitCode=${result.exitCode}${result.timedOut ? " (TIMED OUT)" : ""} durationMs=${result.durationMs}`,
      ];
      if (result.stdout) parts.push(`--- stdout ---\n${result.stdout}`);
      if (result.stderr) parts.push(`--- stderr ---\n${result.stderr}`);
      parts.push(`--- out/ (${result.outFiles.length} files) ---\n${result.outFiles.join("\n") || "(empty)"}`);
      if (result.spilledLogs.length) {
        parts.push(`Spilled full output logs: ${result.spilledLogs.join(", ")}`);
      }
      return parts.join("\n\n");
    },
  });
}
