import type { Model } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { SEC_FALLBACK_MODEL, SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import { fixedThinkingMap } from "../pi/endpoints.ts";
import { thinkingLevelMapFromEfforts } from "./capabilities.ts";
import {
  DEEPSEEK_BASE_URL,
  DEEPSEEK_SUGGESTED_MODELS,
  type ChatCompletionStreamBody,
  type ChatRequestInput,
  type LlmProviderAdapter,
  type ResolvedProviderConfig,
} from "./types.ts";

const CONTEXT_WINDOW = 128_000;

let deepseekCatalogCache: readonly Model<"openai-completions">[] | undefined;

function deepseekCatalog(): readonly Model<"openai-completions">[] {
  if (!deepseekCatalogCache) {
    deepseekCatalogCache = deepseekProvider().getModels();
  }
  return deepseekCatalogCache;
}

export const deepseekAdapter: LlmProviderAdapter = {
  id: "deepseek",
  label: "DeepSeek",
  defaultBaseUrl: DEEPSEEK_BASE_URL,
  envKeyName: "DEEPSEEK_API_KEY",
  thinkingProtocol: "deepseek",
  supportsJsonObjectResponseFormat: true,
  suggestedModels: DEEPSEEK_SUGGESTED_MODELS,

  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody {
    const disableThinking = input.effort === null || input.effort === "off";
    return {
      model: input.model,
      messages: input.messages,
      thinking: { type: disableThinking ? "disabled" : "enabled" },
      ...(disableThinking ? {} : { reasoning_effort: input.effort as ChatCompletionCreateParamsStreaming["reasoning_effort"] }),
      max_tokens: input.maxTokens,
      ...(input.continuation ? {} : { response_format: { type: "json_object" } }),
      stream: true,
      stream_options: { include_usage: true },
    };
  },

  buildPiModel(
    modelId: string,
    config: Pick<ResolvedProviderConfig, "baseUrl" | "supportedEfforts">,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions"> {
    const catalog = deepseekCatalog();
    const fallback = catalog.find((model) => model.id === SEC_FALLBACK_MODEL) ?? catalog[0]!;
    const template = catalog.find((model) => model.id === modelId) ?? fallback;
    const map = options?.fixedThinkingLevel
      ? fixedThinkingMap(options.fixedThinkingLevel)
      : thinkingLevelMapFromEfforts(config.supportedEfforts);
    return {
      ...template,
      id: modelId,
      name: modelId,
      provider: options?.piProviderId ?? "deepseek",
      baseUrl: config.baseUrl,
      ...(options?.headers ? { headers: options.headers } : {}),
      reasoning: config.supportedEfforts.length > 0,
      contextWindow: CONTEXT_WINDOW,
      maxTokens: SEC_MODEL_OUTPUT_TOKENS,
      thinkingLevelMap: map,
      compat: { ...template.compat, supportsReasoningEffort: config.supportedEfforts.length > 0 },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  },
};
