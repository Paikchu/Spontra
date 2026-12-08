import type { Model } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import { fixedThinkingMap } from "../pi/endpoints.ts";
import { catalogSupportsVision, thinkingLevelMapFromEfforts } from "./capabilities.ts";
import {
  OPENROUTER_BASE_URL,
  OPENROUTER_SUGGESTED_MODELS,
  type ChatCompletionStreamBody,
  type ChatRequestInput,
  type LlmProviderAdapter,
  type ProviderEnv,
  type ResolvedProviderConfig,
} from "./types.ts";

const CONTEXT_WINDOW = 256_000;

let openrouterCatalogCache: readonly Model<"openai-completions">[] | undefined;

function openrouterCatalog(): readonly Model<"openai-completions">[] {
  if (!openrouterCatalogCache) {
    openrouterCatalogCache = openrouterProvider()
      .getModels()
      .filter((model): model is Model<"openai-completions"> => model.api === "openai-completions");
  }
  return openrouterCatalogCache;
}

export const openrouterAdapter: LlmProviderAdapter = {
  id: "openrouter",
  label: "OpenRouter",
  defaultBaseUrl: OPENROUTER_BASE_URL,
  envKeyName: "OPENROUTER_API_KEY",
  thinkingProtocol: "openrouter",
  supportsJsonObjectResponseFormat: false,
  suggestedModels: OPENROUTER_SUGGESTED_MODELS,

  headers(env: ProviderEnv): Record<string, string> {
    return {
      ...(env.SPONTRA_PUBLIC_ORIGIN ? { "HTTP-Referer": env.SPONTRA_PUBLIC_ORIGIN } : {}),
      "X-Title": "Spontra Analysis",
    };
  },

  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody {
    return {
      model: input.model,
      messages: input.messages,
      ...(input.effort === null ? {} : { reasoning: { effort: input.effort === "off" ? "none" : input.effort } }),
      max_tokens: input.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
  },

  buildPiModel(
    modelId: string,
    config: Pick<ResolvedProviderConfig, "baseUrl" | "supportedEfforts" | "providerRouting">,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions"> {
    const catalog = openrouterCatalog().find((model) => model.id === modelId);
    const thinkingLevelMap = options?.fixedThinkingLevel
      ? fixedThinkingMap(options.fixedThinkingLevel)
      : thinkingLevelMapFromEfforts(config.supportedEfforts);
    return {
      type: "chat",
      id: modelId,
      name: catalog?.name ?? modelId,
      api: "openai-completions",
      provider: options?.piProviderId ?? "openrouter",
      baseUrl: config.baseUrl,
      ...(options?.headers ? { headers: options.headers } : {}),
      reasoning: config.supportedEfforts.length > 0,
      input: catalog?.input ?? (catalogSupportsVision(modelId, "openrouter") ? ["text", "image"] : ["text"]),
      contextWindow: CONTEXT_WINDOW,
      maxTokens: SEC_MODEL_OUTPUT_TOKENS,
      thinkingLevelMap,
      compat: {
        ...(catalog?.compat ?? {}),
        supportsStore: false,
        supportsDeveloperRole: false,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: false,
        thinkingFormat: "openrouter",
        supportsStrictMode: false,
        sendSessionAffinityHeaders: true,
        ...(config.providerRouting ? { openRouterRouting: config.providerRouting } : {}),
      },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  },
};
