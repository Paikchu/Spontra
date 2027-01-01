import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { activeProvider, clampEffortToSupported, resolveModelTarget } from "../providers/index.ts";
import { aiUsageFromMetrics, recordAiUsage } from "../runs/usage.ts";
import { parseModelJson, SecModelOutputError } from "../model-stream.ts";
import { SecModelHttpError } from "../model-recovery.ts";
import {
  SEC_MODEL_EXECUTION_BUDGET_MS,
  SEC_MODEL_FIRST_RESPONSE_MS,
  SEC_MODEL_MAX_CONTENT_BYTES,
  SEC_MODEL_OUTPUT_TOKENS,
  SEC_MODEL_STALL_MS,
} from "../../lib/retry-policy.ts";
import type { AnalysisEnv, ModelCallTuning } from "../../operations.ts";
import { PI_PROVIDER, piModels, piThinkingLevel } from "./model.ts";

const encoder = new TextEncoder();

function extractProviderCode(message: string): string | undefined {
  const jsonCode = /"code"\s*:\s*"([a-zA-Z0-9_.-]{1,100})"/.exec(message)?.[1];
  if (jsonCode) return jsonCode;
  const jsonType = /"type"\s*:\s*"([a-zA-Z0-9_.-]{1,100})"/.exec(message)?.[1];
  return jsonType;
}

function redactErrorText(raw: string, apiKey: string): string {
  return (apiKey ? raw.replaceAll(apiKey, "[redacted]") : raw).slice(0, 1000);
}

function resolvePiModel(
  env: AnalysisEnv,
  modelId: string,
  target: ReturnType<typeof resolveModelTarget>,
): { registry: ReturnType<typeof piModels>; model: Model<"openai-completions"> } {
  const registry = piModels(env, [modelId]);
  const direct = registry.getModel(target.piProviderId, modelId);
  const base = direct ?? registry.getModel(PI_PROVIDER, modelId);
  if (!base) {
    throw new Error(`Model ${target.providerId}/${modelId} is not registered in pi-ai`);
  }
  const model = {
    ...base,
    baseUrl: target.baseUrl,
    ...(target.headers ? { headers: { ...(base.headers ?? {}), ...target.headers } } : {}),
  } as Model<"openai-completions">;
  return { registry, model };
}

export async function callPiJsonModel(
  env: AnalysisEnv,
  fetcher: typeof fetch,
  stage: string,
  system: string,
  payload: unknown,
  modelOverride?: string,
  executionBudgetMs = SEC_MODEL_EXECUTION_BUDGET_MS,
  tuning?: ModelCallTuning,
): Promise<Record<string, unknown>> {
  const content = await requestPiJsonContent(
    env,
    fetcher,
    stage,
    system,
    payload,
    modelOverride,
    executionBudgetMs,
    tuning,
  );
  return parseModelJson(content);
}

async function requestPiJsonContent(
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
  const timeout: { kind: "execution-budget" | "first-response" | "stream-stall" | "content-limit" } = {
    kind: "execution-budget",
  };
  const budgetTimer = setTimeout(() => {
    timeout.kind = "execution-budget";
    controller.abort();
  }, executionBudgetMs);
  const firstTimer = setTimeout(() => {
    timeout.kind = "first-response";
    controller.abort();
  }, SEC_MODEL_FIRST_RESPONSE_MS);
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const resetStallTimer = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      timeout.kind = "stream-stall";
      controller.abort();
    }, SEC_MODEL_STALL_MS);
  };

  const modelId = modelOverride || activeProvider(env).defaultAnalysisModel;
  const target = resolveModelTarget(env, modelId, { providerId: options?.providerId });
  const apiKey = target.apiKey;
  if (!apiKey) {
    clearTimeout(firstTimer);
    clearTimeout(budgetTimer);
    throw new Error(`SEC pipeline provider ${target.providerId} API key is not configured`);
  }

  const userPrompt = JSON.stringify(payload);
  const maxTokens = options?.maxTokens ?? SEC_MODEL_OUTPUT_TOKENS;
  const effort = !target.supportedEfforts.length
    ? null
    : options?.reasoning === "off"
      ? (target.supportedEfforts.includes("off") ? "off" : null)
      : clampEffortToSupported(options?.reasoning ?? "high", target.supportedEfforts) ?? options?.reasoning ?? "high";
  const thinkingLevel = !effort || effort === "off" ? "off" : piThinkingLevel(modelId, effort);

  const metrics: Record<string, unknown> = {
    stage,
    model: modelId,
    provider: target.providerId,
    inputCharacters: userPrompt.length,
    maxTokens,
    reasoning: effort ?? "off",
    mode: "pi-json",
  };

  let httpStatus: number | undefined;
  const observedFetch: typeof fetch = async (input, init) => {
    const response = await fetcher(input, init);
    clearTimeout(firstTimer);
    metrics.headersMs = Date.now() - started;
    if (response.status >= 400) {
      httpStatus = response.status;
      return response;
    }
    resetStallTimer();
    if (!response.body) return response;
    const observed = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, streamController) {
          resetStallTimer();
          metrics.wireBytes = Number(metrics.wireBytes ?? 0) + chunk.byteLength;
          streamController.enqueue(chunk);
        },
      }),
    );
    return new Response(observed, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  let contentBytes = 0;
  let reasoningChars = 0;

  try {
    const { registry, model } = resolvePiModel(env, modelId, target);
    const events = registry.streamSimple(
      model,
      {
        systemPrompt: `${system}\nReturn one valid JSON object only.`,
        messages: [{ role: "user", content: userPrompt, timestamp: started }],
      },
      {
        apiKey,
        maxTokens,
        ...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }),
        ...(target.headers ? { headers: target.headers } : {}),
        signal: controller.signal,
        fetch: observedFetch,
        maxRetries: 0,
        cacheRetention: "none",
        onPayload(body) {
          if (!body || typeof body !== "object") return undefined;
          const next = { ...(body as Record<string, unknown>) };
          if (target.supportsJsonObjectResponseFormat) {
            next.response_format = { type: "json_object" };
          }
          if (target.thinkingProtocol === "deepseek" && thinkingLevel === "off") {
            next.thinking = { type: "disabled" };
            delete next.reasoning_effort;
          }
          if (
            target.thinkingProtocol === "openrouter"
            && target.supportedEfforts.length > 0
            && thinkingLevel === "off"
            && target.supportedEfforts.includes("off")
          ) {
            next.reasoning = { effort: "none" };
          }
          return next;
        },
      },
    );

    let finalMessage: AssistantMessage | undefined;
    for await (const event of events) {
      if (event.type === "text_delta") {
        contentBytes += encoder.encode(event.delta).byteLength;
        if (contentBytes > SEC_MODEL_MAX_CONTENT_BYTES) {
          timeout.kind = "content-limit";
          controller.abort();
          throw new SecModelOutputError("content_limit", `Model ${stage} exceeds retained content budget`);
        }
        metrics.contentBytes = contentBytes;
        if (event.delta.trim().length > 0) {
          metrics.firstTokenMs ??= Date.now() - started;
          metrics.lastTokenMs = Date.now() - started;
        }
      } else if (event.type === "thinking_delta") {
        reasoningChars += event.delta.length;
        if (event.delta.trim().length > 0) {
          metrics.firstTokenMs ??= Date.now() - started;
          metrics.lastTokenMs = Date.now() - started;
        }
      } else if (event.type === "done") {
        finalMessage = event.message;
      } else if (event.type === "error") {
        finalMessage = event.error;
      }
    }
    const message = finalMessage ?? await events.result();
    if (message.responseModel) metrics.servedModel = message.responseModel;
    else if (message.model) metrics.servedModel = message.model;

    const u = message.usage;
    const promptTokens = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
    const completionTokens = u?.output ?? 0;
    if (u && (promptTokens > 0 || completionTokens > 0 || (u.cacheRead ?? 0) > 0)) {
      metrics.usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        prompt_tokens_details: { cached_tokens: u.cacheRead ?? 0 },
      };
    }
    metrics.finishReason = message.rawStopReason ?? message.stopReason;

    if (controller.signal.aborted) {
      if (timeout.kind === "stream-stall") {
        throw new SecModelOutputError("stream_stall", "model-timeout:stream-stall");
      }
      if (timeout.kind === "content-limit") {
        throw new SecModelOutputError("content_limit", `Model ${stage} exceeds retained content budget`);
      }
      throw new Error(`model-timeout:${timeout.kind} stage=${stage} elapsedMs=${Date.now() - started}`);
    }

    if (message.stopReason === "length") {
      throw new SecModelOutputError(
        "output_token_limit",
        `Model ${stage} stream hit the output token limit`,
      );
    }
    if (message.stopReason === "error") {
      const safeMsg = redactErrorText(message.errorMessage || "provider error", apiKey);
      if (httpStatus !== undefined && httpStatus >= 400) {
        const providerCode = extractProviderCode(message.errorMessage || "");
        if (providerCode) metrics.providerCode = providerCode;
        throw new SecModelHttpError(httpStatus, `Model ${modelId} ${stage} HTTP ${httpStatus}: ${safeMsg}`, providerCode);
      }
      throw new TypeError(`Model ${modelId} ${stage} transport: ${safeMsg}`);
    }
    if (message.stopReason !== "stop") {
      throw new SecModelOutputError("invalid_stream", `Model ${stage} ended with ${message.stopReason}`);
    }

    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
    metrics.outputCharacters = text.length;
    if (!text) {
      throw new SecModelOutputError("stream_incomplete", `Model ${stage} returned empty content`);
    }
    return text;
  } catch (error) {
    if (controller.signal.aborted && timeout.kind === "stream-stall") {
      metrics.error = "stream_stall";
      throw new SecModelOutputError("stream_stall", "model-timeout:stream-stall");
    }
    if (controller.signal.aborted && timeout.kind === "content-limit") {
      metrics.error = "content_limit";
      throw new SecModelOutputError("content_limit", `Model ${stage} exceeds retained content budget`);
    }
    metrics.error = controller.signal.aborted
      ? `model-timeout:${timeout.kind}`
      : error instanceof SecModelHttpError
        ? `http:${error.status}`
        : error instanceof SecModelOutputError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown";
    if (controller.signal.aborted) {
      throw new Error(`model-timeout:${timeout.kind} stage=${stage} elapsedMs=${Date.now() - started}`);
    }
    throw error;
  } finally {
    if (reasoningChars > 0) metrics.reasoningChars = reasoningChars;
    clearTimeout(stallTimer);
    clearTimeout(firstTimer);
    clearTimeout(budgetTimer);
    const elapsedMs = Date.now() - started;
    console.log(JSON.stringify({ event: "sec-model-request", ...metrics, elapsedMs }));
    try {
      options?.onMetrics?.({ ...metrics, elapsedMs });
    } catch {
      /* Keep the ledger independent of the local request meter. */
    }
    await recordAiUsage(
      env,
      aiUsageFromMetrics(metrics, {
        at: new Date(started).toISOString(),
        durationMs: elapsedMs,
        provider: typeof metrics.provider === "string" ? metrics.provider : "deepseek",
        ticker: options?.ticker,
        kind: options?.kind,
        runId: options?.runId,
        userHash: options?.userHash,
        conversationId: options?.conversationId,
      }),
    );
  }
}
