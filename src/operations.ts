import OpenAI from "openai";
import type { ChatCompletionChunk, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { Stream } from "openai/core/streaming";
import { type ReasoningEffort } from "./ai/config.ts";
import { activeProvider, buildChatCompletionRequest, clampEffortToSupported, resolveModelTarget } from "./ai/providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "./ai/runs/usage.ts";
import { readModelContent, parseModelJson, SecModelOutputError } from "./ai/model-stream.ts";
import { SecModelHttpError } from "./ai/model-recovery.ts";
export { SecModelHttpError } from "./ai/model-recovery.ts";
import type { SecCronEnv } from "./core.ts";
import type { FeatureDefaultsEnv } from "./foundation/policy/feature-settings.ts";
import type { EventMessage, TaskMessage } from "./pipeline/messages.ts";
import { reasoningEffort } from "./ai/pi/reasoning.ts";
import { SEC_MODEL_EXECUTION_BUDGET_MS, SEC_MODEL_FIRST_RESPONSE_MS, SEC_MODEL_OUTPUT_TOKENS } from "./lib/retry-policy.ts";
import type { MarkdownConverter } from "./ai/web-search/page.ts";

export type AnalysisReadEnv = FeatureDefaultsEnv & Pick<SecCronEnv, "DB">;

type R2ObjectLike = { etag?: string; body?: ReadableStream<Uint8Array>; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> };
type R2BucketLike = {
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectLike | null>;
  head?(key: string): Promise<unknown>;
  put(key: string, value: string | Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>, options?: { httpMetadata?: { contentType?: string }; onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }): Promise<unknown>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{ objects: Array<{ key: string; uploaded: Date }>; truncated: boolean; cursor?: string }>;
  delete(keys: string[]): Promise<unknown>;
};

export type MacroPushEnv = {
  APNS_TEAM_ID?: string;
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_SANDBOX_KEY_ID?: string;
  APNS_SANDBOX_PRIVATE_KEY?: string;
};

export type AnalysisEnv = SecCronEnv & AnalysisReadEnv & MacroPushEnv & {
  ASSETS?: { fetch(request: Request): Promise<Response> };
  PUBLIC_READ_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  AUTH_SESSION_SECRET?: string;
  AUTH_ALLOWED_EMAILS?: string;
  ADMIN_ALLOWED_EMAILS?: string;
  AUTH_ALLOW_OPEN_SIGNUP?: string;
  SEC_BRIEF_BACKFILL?: string;
  PRESENTATION_DAILY_CALLS?: string;
  READ_NOTE_DAILY_CALLS?: string;
  BROWSER?: import("@cloudflare/puppeteer").BrowserWorker;
  STORAGE_SWEEP_ENABLED?: string;
  AI?: Partial<MarkdownConverter>;
  AI_REASONING?: string;
  AI_TOOL_SETTINGS?: string;
  AI_PROVIDERS?: string;
  FEATURE_RESOLVED?: string;
  EVENTS_ENABLED?: string;
  ALPHA_VANTAGE_API_KEY?: string;
  FRED_API_KEY?: string;
  CFTC_APP_TOKEN?: string;
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
  PORTFOLIO_OWNER_EMAIL?: string;
  TRANSCRIPTS_ENABLED?: string;
  TRANSCRIPT_DAILY_CALLS?: string;
  SEC_FILINGS: R2BucketLike;
  SEC_USER_AGENT: string;
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  SPONTRA_PUBLIC_ORIGIN?: string;
  SEC_ANALYSIS_MODEL?: string;
  SEC_REASONING_MODEL?: string;
  PIPELINE_EVENTS?: Queue<EventMessage>;
  PIPELINE_TASKS?: Queue<TaskMessage>;
  USER_AGENTS?: import("./agents/user/chat/index.ts").UserAgentNamespace;
  RESEARCH_AGENTS?: import("./agents/research/binding.ts").ResearchAgentNamespace;
  PI_ACTIVE_MODEL?: string;
  LOADER?: import("@cloudflare/computer").WorkspaceRuntimeLoader;
  OTLP?: import("agents/observability/pi").OTLPSink;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
};

export async function callWorkerSecModel(
  env: AnalysisEnv, fetcher: typeof fetch, stage: string, system: string, payload: unknown,
  modelOverride?: string, executionBudgetMs = SEC_MODEL_EXECUTION_BUDGET_MS,
  tuning?: ModelCallTuning,
): Promise<Record<string, unknown>> {
  return parseModelJson(await requestWorkerSecModelContent(env, fetcher, stage, system, payload, modelOverride, executionBudgetMs, tuning));
}

export type ModelCallTuning = {
  providerId?: string;
  maxTokens?: number;
  reasoning?: ReasoningEffort | "off";
  onMetrics?: (metrics: Readonly<Record<string, unknown>>) => void;
  ticker?: string;
  runId?: string;
  kind?: string;
  userHash?: string;
  conversationId?: string;
};

async function requestWorkerSecModelContent(
  env: AnalysisEnv,
  fetcher: typeof fetch,
  stage: string,
  system: string,
  payload: unknown,
  modelOverride?: string,
  executionBudgetMs = SEC_MODEL_EXECUTION_BUDGET_MS,
  options?: ModelCallTuning,
): Promise<string> {
  const started = Date.now();
  const controller = new AbortController();
  let timeoutKind = "execution-budget";
  const budgetTimer = setTimeout(() => { timeoutKind = "execution-budget"; controller.abort(); }, executionBudgetMs);
  const firstTimer = setTimeout(() => { timeoutKind = "first-response"; controller.abort(); }, SEC_MODEL_FIRST_RESPONSE_MS);
  const model = modelOverride || activeProvider(env).defaultAnalysisModel;
  const target = resolveModelTarget(env, model, { providerId: options?.providerId });
  const apiKey = target.apiKey;
  if (!apiKey) throw new Error(`SEC pipeline provider ${target.providerId} API key is not configured`);
  const userPrompt = JSON.stringify(payload);
  const metrics: Record<string, unknown> = { stage, model, provider: target.providerId, inputCharacters: userPrompt.length };
  let liveAt = Date.now();
  const client = modelClient(apiKey, target.baseUrl, executionBudgetMs, fetcher, metrics, () => { liveAt = Date.now(); }, target.headers);
  try {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: `${system}\nReturn one valid JSON object only.` },
    { role: "user", content: userPrompt },
  ];
  const effort = !target.supportedEfforts.length
    ? null
    : options?.reasoning === "off"
      ? (target.supportedEfforts.includes("off") ? "off" : null)
      : clampEffortToSupported(options?.reasoning ?? "high", target.supportedEfforts) ?? reasoningEffort(model, options?.reasoning ?? "high");
  metrics.maxTokens = options?.maxTokens ?? SEC_MODEL_OUTPUT_TOKENS;
  metrics.reasoning = effort ?? "off";
  metrics.mode = "initial";
  let stream: Stream<ChatCompletionChunk>;
  try {
    const request = buildChatCompletionRequest(target, {
      model,
      messages,
      effort,
      maxTokens: options?.maxTokens ?? SEC_MODEL_OUTPUT_TOKENS,
    });
    stream = await client.chat.completions.create(request, { signal: controller.signal });
  } catch (error) {
    if (!(error instanceof OpenAI.APIError) || error instanceof OpenAI.APIUserAbortError) throw error;
    if (error instanceof OpenAI.APIConnectionError || error.status === undefined) throw new TypeError(`Model ${model} ${stage} transport: ${error.message}`);
    const failure = httpFailure(error, model, stage, apiKey);
    metrics.providerCode = failure.providerCode;
    throw failure;
  }
  clearTimeout(firstTimer);
  metrics.headersMs = Date.now() - started;
  return await readModelContent(stream, stage, () => {
    metrics.firstTokenMs ??= Date.now() - started;
    metrics.lastTokenMs = Date.now() - started;
  }, metrics, undefined, {
    signal: controller.signal, liveAt: () => liveAt, cancel: () => stream.controller.abort(),
  });
  } catch (error) {
    metrics.error = controller.signal.aborted ? `model-timeout:${timeoutKind}` : error instanceof SecModelHttpError ? `http:${error.status}` : error instanceof SecModelOutputError ? error.code : error instanceof Error ? error.name : "unknown";
    if (controller.signal.aborted) throw new Error(`model-timeout:${timeoutKind} stage=${stage} elapsedMs=${Date.now() - started}`);
    throw error;
  } finally {
    clearTimeout(firstTimer);
    clearTimeout(budgetTimer);
    await recordModelCall(env, metrics, started, options ?? {});
  }
}

function modelClient(apiKey: string, baseURL: string, timeout: number, fetcher: typeof fetch, metrics: Record<string, unknown>, onBytes: () => void, defaultHeaders?: Record<string, string>): OpenAI {
  return new OpenAI({
    apiKey, baseURL, maxRetries: 0, timeout,
    ...(defaultHeaders ? { defaultHeaders } : {}),
    fetch: async (input, init) => {
      const response = await fetcher(input, init);
      if (!response.body) return response;
      const observed = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { onBytes(); metrics.wireBytes = Number(metrics.wireBytes ?? 0) + chunk.byteLength; controller.enqueue(chunk); },
      }));
      return new Response(observed, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
  });
}

function httpFailure(error: InstanceType<typeof OpenAI.APIError>, model: string, stage: string, apiKey: string): SecModelHttpError {
  const code = error.code ?? error.type;
  const providerCode = typeof code === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(code) ? code : undefined;
  return new SecModelHttpError(error.status!, `Model ${model} ${stage} HTTP ${error.status}: ${error.message.replaceAll(apiKey, "[redacted]").slice(0, 1000)}`, providerCode);
}

async function recordModelCall(env: AnalysisEnv, metrics: Record<string, unknown>, started: number, tuning: ModelCallTuning): Promise<void> {
  const elapsedMs = Date.now() - started;
  console.log(JSON.stringify({ event: "sec-model-request", ...metrics, elapsedMs }));
  try { tuning.onMetrics?.({ ...metrics, elapsedMs }); } catch { /* Keep the ledger independent of the local request meter. */ }
  await recordAiUsage(env, aiUsageFromMetrics(metrics, {
    at: new Date(started).toISOString(), durationMs: Date.now() - started, provider: typeof metrics.provider === "string" ? metrics.provider : "deepseek",
    ticker: tuning.ticker, kind: tuning.kind, runId: tuning.runId, userHash: tuning.userHash, conversationId: tuning.conversationId,
  }));
}
