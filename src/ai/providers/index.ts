import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { readEndpoints, type StoredEndpoint } from "../pi/endpoints.ts";
import { deepseekAdapter } from "./deepseek.ts";
import { openrouterAdapter } from "./openrouter.ts";
import { readStoredProviders } from "./store.ts";
import {
  DEEPSEEK_SUGGESTED_MODELS,
  LLM_PROVIDER_IDS,
  type ChatCompletionStreamBody,
  type ChatRequestInput,
  type LlmProviderAdapter,
  type LlmProviderId,
  type ProviderEnv,
  type ResolvedModelTarget,
  type ResolvedProviderConfig,
  type StoredProvider,
  type ThinkingProtocol,
} from "./types.ts";

export * from "./types.ts";
export { deepseekAdapter } from "./deepseek.ts";
export { openrouterAdapter } from "./openrouter.ts";
export { activateStoredProvider, listStoredProviders, readStoredProviders, saveStoredProvider } from "./store.ts";

export const LLM_PROVIDERS: Record<LlmProviderId, LlmProviderAdapter> = {
  deepseek: deepseekAdapter,
  openrouter: openrouterAdapter,
};

/** Pi provider id reserved for legacy in-flight sessions and custom `ai_endpoints` models. */
export const PI_LEGACY_PROVIDER = "spontra";

export function inferCustomThinkingProtocol(url: string): ThinkingProtocol {
  const lower = url.toLowerCase();
  if (lower.includes("openrouter.ai")) return "openrouter";
  if (lower.includes("deepseek.com")) return "deepseek";
  return "openai";
}

export function resolveProviders(
  env: ProviderEnv,
  storedInput?: readonly StoredProvider[],
): { activeProviderId: LlmProviderId; providers: Record<LlmProviderId, ResolvedProviderConfig> } {
  const storedList = storedInput ?? readStoredProviders(env);
  const byId = new Map(storedList.map((row) => [row.providerId, row]));
  const activeProviderId: LlmProviderId = storedList.find((row) => row.isActive)?.providerId ?? "deepseek";
  const providers = {
    deepseek: LLM_PROVIDERS.deepseek.resolveConfig(env, byId.get("deepseek"), activeProviderId === "deepseek"),
    openrouter: LLM_PROVIDERS.openrouter.resolveConfig(env, byId.get("openrouter"), activeProviderId === "openrouter"),
  };
  return { activeProviderId, providers };
}

export function activeProvider(env: ProviderEnv, storedInput?: readonly StoredProvider[]): ResolvedProviderConfig {
  const { activeProviderId, providers } = resolveProviders(env, storedInput);
  return providers[activeProviderId];
}

export function knownModelChoices(env: ProviderEnv, endpointsInput?: readonly StoredEndpoint[], storedInput?: readonly StoredProvider[]): string[] {
  const { providers } = resolveProviders(env, storedInput);
  const endpoints = endpointsInput ?? readEndpoints(env);
  return [
    ...new Set([
      ...DEEPSEEK_SUGGESTED_MODELS,
      providers.deepseek.defaultAnalysisModel,
      providers.deepseek.defaultReasoningModel,
      ...LLM_PROVIDERS.openrouter.suggestedModels,
      providers.openrouter.defaultAnalysisModel,
      providers.openrouter.defaultReasoningModel,
      ...endpoints.map((endpoint) => endpoint.name),
    ].filter(Boolean)),
  ];
}

function ownerProviderId(
  env: ProviderEnv,
  modelId: string,
  resolved: { activeProviderId: LlmProviderId; providers: Record<LlmProviderId, ResolvedProviderConfig> },
): LlmProviderId {
  const active = resolved.providers[resolved.activeProviderId];
  if (modelId === active.defaultAnalysisModel || modelId === active.defaultReasoningModel) {
    return active.id;
  }
  const { deepseek, openrouter } = resolved.providers;
  if ((DEEPSEEK_SUGGESTED_MODELS as readonly string[]).includes(modelId)) return "deepseek";
  if (modelId.includes("/") || modelId === openrouter.defaultAnalysisModel || modelId === openrouter.defaultReasoningModel) {
    return "openrouter";
  }
  if (modelId === deepseek.defaultAnalysisModel || modelId === deepseek.defaultReasoningModel) {
    return "deepseek";
  }
  return active.id;
}

export function resolveModelTarget(
  env: ProviderEnv,
  modelId: string,
  options?: { endpoints?: readonly StoredEndpoint[]; storedProviders?: readonly StoredProvider[] },
): ResolvedModelTarget {
  const endpoints = options?.endpoints ?? readEndpoints(env);
  const custom = endpoints.find((endpoint) => endpoint.name === modelId);
  if (custom) {
    const protocol = inferCustomThinkingProtocol(custom.url);
    return {
      providerId: "custom",
      piProviderId: PI_LEGACY_PROVIDER,
      thinkingProtocol: protocol,
      supportsJsonObjectResponseFormat: protocol !== "openrouter",
      modelId,
      baseUrl: custom.url,
      apiKey: custom.apiKey,
      ...(protocol === "openrouter" ? { headers: LLM_PROVIDERS.openrouter.headers?.(env) } : {}),
      fixedThinkingLevel: custom.thinkingLevel,
    };
  }
  const resolved = resolveProviders(env, options?.storedProviders);
  const ownerId = ownerProviderId(env, modelId, resolved);
  const adapter = LLM_PROVIDERS[ownerId];
  const config = resolved.providers[ownerId];
  return {
    providerId: ownerId,
    piProviderId: ownerId,
    thinkingProtocol: adapter.thinkingProtocol,
    supportsJsonObjectResponseFormat: adapter.supportsJsonObjectResponseFormat,
    modelId,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    headers: adapter.headers?.(env),
  };
}

export function hasConfiguredLlmProvider(env: ProviderEnv, modelId?: string): boolean {
  if (modelId) {
    return resolveModelTarget(env, modelId).apiKey.length > 0;
  }
  const { providers } = resolveProviders(env);
  return LLM_PROVIDER_IDS.some((id) => providers[id].hasKey);
}

export function buildChatCompletionRequest(
  target: ResolvedModelTarget,
  input: ChatRequestInput,
): ChatCompletionStreamBody {
  if (target.providerId === "deepseek" || target.providerId === "openrouter") {
    return LLM_PROVIDERS[target.providerId].buildChatRequest(input);
  }
  if (target.thinkingProtocol === "openrouter") {
    return LLM_PROVIDERS.openrouter.buildChatRequest(input);
  }
  if (target.thinkingProtocol === "deepseek") {
    return LLM_PROVIDERS.deepseek.buildChatRequest(input);
  }
  return {
    model: input.model,
    messages: input.messages,
    ...(input.effort === null ? {} : { reasoning_effort: input.effort as ChatCompletionCreateParamsStreaming["reasoning_effort"] }),
    max_tokens: input.maxTokens,
    ...(input.continuation ? {} : { response_format: { type: "json_object" } }),
    stream: true,
    stream_options: { include_usage: true },
  };
}
