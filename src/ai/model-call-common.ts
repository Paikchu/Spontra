import type { AnalysisEnv, ModelCallTuning } from "../operations.ts";
import { SecModelHttpError } from "./model-recovery.ts";
import { SecModelOutputError } from "./model-stream.ts";
import { aiUsageFromMetrics, recordAiUsage } from "./runs/usage.ts";

export function extractProviderCode(message: string): string | undefined {
  const jsonCode = /"code"\s*:\s*"([a-zA-Z0-9_.-]{1,100})"/.exec(message)?.[1];
  if (jsonCode) return jsonCode;
  return /"type"\s*:\s*"([a-zA-Z0-9_.-]{1,100})"/.exec(message)?.[1];
}

export function redactErrorText(raw: string, apiKey: string): string {
  return (apiKey ? raw.replaceAll(apiKey, "[redacted]") : raw).slice(0, 1000);
}

export function classifyModelCallError(
  error: unknown,
  aborted: boolean,
  timeoutKind: string,
): string {
  if (aborted) return `model-timeout:${timeoutKind}`;
  if (error instanceof SecModelHttpError) return `http:${error.status}`;
  if (error instanceof SecModelOutputError) return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

export async function recordModelCallMetrics(
  env: AnalysisEnv,
  metrics: Record<string, unknown>,
  started: number,
  tuning?: ModelCallTuning,
): Promise<void> {
  const elapsedMs = Date.now() - started;
  console.log(JSON.stringify({ event: "sec-model-request", ...metrics, elapsedMs }));
  try {
    tuning?.onMetrics?.({ ...metrics, elapsedMs });
  } catch {
    /* Keep the ledger independent of the local request meter. */
  }
  await recordAiUsage(
    env,
    aiUsageFromMetrics(metrics, {
      at: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      provider: typeof metrics.provider === "string" ? metrics.provider : "deepseek",
      ticker: tuning?.ticker,
      kind: tuning?.kind,
      runId: tuning?.runId,
      userHash: tuning?.userHash,
      conversationId: tuning?.conversationId,
    }),
  );
}
