import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { SEC_FALLBACK_MODEL } from "../../lib/retry-policy.ts";
import { catalogReasoningProfile, inferProtocolFromUrl } from "./capabilities.ts";
import { readStoredProviders } from "./store.ts";
import {
  DEEPSEEK_BASE_URL,
  DEEPSEEK_SUGGESTED_MODELS,
  OPENAI_BASE_URL,
  OPENAI_USER_MODEL,
  type ChatCompletionStreamBody,
  type ChatRequestInput,
  type ProviderEnv,
  type ProviderProtocol,
  type ResolvedModelTarget,
  type ResolvedProviderConfig,
  type StoredProvider,
} from "./types.ts";

export * from "./types.ts";
export {
  catalogContextWindow,
  catalogReasoningProfile,
  catalogSupportsVision,
  discoverModelCapabilities,
  inferProtocolFromUrl,
  thinkingLevelMapFromEfforts,
} from "./capabilities.ts";
export {
  activateStoredProvider,
  deleteStoredProvider,
  dismissStoredProvider,
  LIST_STORED_PROVIDERS_SQL,
  listStoredProviders,
  parseStoredProviderRows,
  saveStoredProvider,
  updateProviderCapabilities,
} from "./store.ts";

export function openrouterHeaders(env: ProviderEnv): Record<string, string> {
  return {
    ...(env.SPONTRA_PUBLIC_ORIGIN ? { "HTTP-Referer": env.SPONTRA_PUBLIC_ORIGIN } : {}),
    "X-Title": "Spontra Analysis",
  };
}

export const PI_LEGACY_PROVIDER = "spontra";

export function isOfficialOpenAiUrl(url: string): boolean {
  return url.trim().replace(/\/+$/, "") === OPENAI_BASE_URL;
}

export function hasEnvOpenAiProvider(env: ProviderEnv): boolean {
  return Boolean(env.OPENAI_REVIEW_MODEL?.trim() || env.OPENAI_API_KEY?.trim());
}

export function envFallbackKey(env: ProviderEnv, protocol: ProviderProtocol, baseUrl = ""): string {
  if (protocol === "deepseek") return env.DEEPSEEK_API_KEY?.trim() || "";
  if (protocol === "openrouter") return env.OPENROUTER_API_KEY?.trim() || "";
  if (protocol === "openai" && isOfficialOpenAiUrl(baseUrl)) return env.OPENAI_API_KEY?.trim() || "";
  return "";
}

function builtInDeepseekProvider(env: ProviderEnv, isActive = true): ResolvedProviderConfig {
  const apiKey = env.DEEPSEEK_API_KEY?.trim() || "";
  const modelName = env.SEC_ANALYSIS_MODEL?.trim() || SEC_FALLBACK_MODEL;
  const reasoningModel = env.SEC_REASONING_MODEL?.trim() || modelName;
  const caps = catalogReasoningProfile(modelName, "deepseek");
  return {
    id: "deepseek",
    name: "DeepSeek",
    label: "DeepSeek",
    protocol: "deepseek",
    baseUrl: DEEPSEEK_BASE_URL,
    apiKey,
    keyHint: apiKey.length > 4 ? apiKey.slice(-4) : "",
    keySource: apiKey ? "env" : "none",
    hasKey: apiKey.length > 0,
    modelName,
    defaultAnalysisModel: modelName,
    defaultReasoningModel: reasoningModel,
    supportedEfforts: caps.supportedEfforts,
    defaultEffort: caps.defaultEffort,
    effortSource: caps.effortSource,
    isActive,
    isBuiltInDefault: true,
    sortOrder: 0,
    updatedAt: null,
  };
}

function builtInOpenAiProvider(env: ProviderEnv, isActive = false): ResolvedProviderConfig {
  const apiKey = env.OPENAI_API_KEY?.trim() || "";
  const modelName = env.OPENAI_REVIEW_MODEL?.trim() || "gpt-6.1-terra";
  const caps = catalogReasoningProfile(modelName, "openai");
  return {
    id: "openai",
    name: "OpenAI",
    label: "OpenAI",
    protocol: "openai",
    baseUrl: OPENAI_BASE_URL,
    apiKey,
    keyHint: apiKey.length > 4 ? apiKey.slice(-4) : "",
    keySource: apiKey ? "env" : "none",
    hasKey: apiKey.length > 0,
    modelName,
    defaultAnalysisModel: modelName,
    defaultReasoningModel: modelName,
    supportedEfforts: caps.supportedEfforts,
    defaultEffort: caps.defaultEffort,
    effortSource: caps.effortSource,
    isActive,
    isBuiltInDefault: true,
    sortOrder: 1,
    updatedAt: null,
  };
}

function resolveStoredRow(env: ProviderEnv, row: StoredProvider, isActive: boolean): ResolvedProviderConfig {
  const protocol = inferProtocolFromUrl(row.baseUrl);
  const adminKey = row.apiKey.trim();
  const envKey = envFallbackKey(env, protocol, row.baseUrl);
  const apiKey = adminKey || envKey;
  const modelName = row.modelName || row.defaultAnalysisModel || SEC_FALLBACK_MODEL;
  const catalog = catalogReasoningProfile(modelName, protocol);
  const hasExplicitCaps = row.effortSource === "api" || row.effortSource === "none" || row.supportedEfforts.length > 0;
  const supportedEfforts = hasExplicitCaps ? row.supportedEfforts : catalog.supportedEfforts;
  const defaultEffort = hasExplicitCaps ? row.defaultEffort : catalog.defaultEffort;
  const effortSource = hasExplicitCaps ? row.effortSource : catalog.effortSource;

  return {
    id: row.providerId,
    name: row.name || row.providerId,
    label: row.name || row.providerId,
    protocol,
    baseUrl: row.baseUrl,
    apiKey,
    keyHint: apiKey.length > 4 ? apiKey.slice(-4) : "",
    keySource: adminKey ? "admin" : envKey ? "env" : "none",
    hasKey: apiKey.length > 0,
    modelName,
    defaultAnalysisModel: modelName,
    defaultReasoningModel: modelName,
    supportedEfforts,
    defaultEffort,
    effortSource,
    ...(row.providerRouting ? { providerRouting: row.providerRouting } : {}),
    isActive,
    isBuiltInDefault: false,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt || null,
  };
}

export function resolveProviders(
  env: ProviderEnv,
  storedInput?: readonly StoredProvider[],
): { activeProviderId: string; providers: ResolvedProviderConfig[] } {
  const storedList = storedInput ?? readStoredProviders(env);
  const disabledIds = new Set(storedList.filter((row) => row.enabled === false).map((row) => row.providerId));
  const enabledStored = storedList.filter((row) => row.enabled !== false);

  if (!enabledStored.length) {
    const providers: ResolvedProviderConfig[] = [builtInDeepseekProvider(env, true)];
    if (hasEnvOpenAiProvider(env) && !disabledIds.has("openai")) {
      providers.push(builtInOpenAiProvider(env, false));
    }
    return { activeProviderId: providers[0]!.id, providers };
  }

  const activeRow = enabledStored.find((row) => row.isActive) ?? enabledStored[0]!;
  const providers = enabledStored.map((row) => resolveStoredRow(env, row, row.providerId === activeRow.providerId));
  if (
    hasEnvOpenAiProvider(env) &&
    !disabledIds.has("openai") &&
    !providers.some((p) => p.id === "openai" || isOfficialOpenAiUrl(p.baseUrl))
  ) {
    providers.push(builtInOpenAiProvider(env, false));
  }
  return { activeProviderId: activeRow.providerId, providers };
}

export function activeProvider(env: ProviderEnv, storedInput?: readonly StoredProvider[]): ResolvedProviderConfig {
  const { activeProviderId, providers } = resolveProviders(env, storedInput);
  return providers.find((provider) => provider.id === activeProviderId) ?? providers[0]!;
}

export function knownModelChoices(
  env: ProviderEnv,
  storedInput?: readonly StoredProvider[],
): string[] {
  const { providers } = resolveProviders(env, storedInput);
  return [
    ...new Set([
      ...providers.map((provider) => provider.modelName),
      ...(providers.some(p => isOfficialOpenAiUrl(p.baseUrl)) ? [OPENAI_USER_MODEL] : []),
      ...DEEPSEEK_SUGGESTED_MODELS,
    ].filter(Boolean)),
  ];
}

export function resolveModelTarget(
  env: ProviderEnv,
  modelId: string,
  options?: {
    providerId?: string | null;
    storedProviders?: readonly StoredProvider[];
  },
): ResolvedModelTarget {
  const { activeProviderId, providers } = resolveProviders(env, options?.storedProviders);
  const active = providers.find((p) => p.id === activeProviderId) ?? providers[0]!;

  if (options?.providerId) {
    const explicit = providers.find((p) => p.id === options.providerId);
    if (explicit) {
      const targetModel = modelId || explicit.modelName;
      const caps = targetModel === explicit.modelName
        ? { supportedEfforts: explicit.supportedEfforts, defaultEffort: explicit.defaultEffort }
        : catalogReasoningProfile(targetModel, explicit.protocol);
      return {
        providerId: explicit.id,
        providerName: explicit.name,
        piProviderId: explicit.id,
        thinkingProtocol: explicit.protocol,
        supportsJsonObjectResponseFormat: explicit.protocol !== "openrouter",
        modelId: targetModel,
        baseUrl: explicit.baseUrl,
        apiKey: explicit.apiKey,
        supportedEfforts: caps.supportedEfforts,
        defaultEffort: caps.defaultEffort,
        ...(explicit.providerRouting ? { providerRouting: explicit.providerRouting } : {}),
        ...(explicit.protocol === "openrouter" ? { headers: openrouterHeaders(env) } : {}),
      };
    }
  }

  const matched =
    (active.modelName === modelId ? active : undefined) ??
    providers.find((provider) => provider.modelName === modelId) ??
    (modelId === OPENAI_USER_MODEL ? providers.find(p => isOfficialOpenAiUrl(p.baseUrl) && p.hasKey) : undefined) ??
    ((DEEPSEEK_SUGGESTED_MODELS as readonly string[]).includes(modelId)
      ? providers.find((provider) => provider.protocol === "deepseek") ?? builtInDeepseekProvider(env, false)
      : undefined) ??
    active;

  const caps = matched.modelName === modelId
    ? { supportedEfforts: matched.supportedEfforts, defaultEffort: matched.defaultEffort }
    : catalogReasoningProfile(modelId, matched.protocol);

  return {
    providerId: matched.id,
    providerName: matched.name,
    piProviderId: matched.isBuiltInDefault && matched.protocol === "deepseek" ? "deepseek" : matched.id,
    thinkingProtocol: matched.protocol,
    supportsJsonObjectResponseFormat: matched.protocol !== "openrouter",
    modelId,
    baseUrl: matched.baseUrl,
    apiKey: matched.apiKey,
    supportedEfforts: caps.supportedEfforts,
    defaultEffort: caps.defaultEffort,
    ...(matched.providerRouting ? { providerRouting: matched.providerRouting } : {}),
    ...(matched.protocol === "openrouter" ? { headers: openrouterHeaders(env) } : {}),
  };
}

export function hasConfiguredLlmProvider(
  env: ProviderEnv,
  modelId?: string,
  providerId?: string | null,
): boolean {
  if (modelId || providerId) {
    return resolveModelTarget(env, modelId ?? "", { providerId }).apiKey.length > 0;
  }
  const { providers } = resolveProviders(env);
  return providers.some((provider) => provider.hasKey);
}

export function buildChatCompletionRequest(
  target: ResolvedModelTarget,
  input: ChatRequestInput,
): ChatCompletionStreamBody {
  const supportsReasoning = target.supportedEfforts.length > 0;
  const effectiveEffort = supportsReasoning ? input.effort : null;

  if (target.thinkingProtocol === "openrouter") {
    const canDisable = target.supportedEfforts.includes("off");
    const wireEffort = !supportsReasoning
      ? null
      : effectiveEffort === null || effectiveEffort === "off"
        ? canDisable
          ? "none"
          : (target.supportedEfforts[0] ?? null)
        : effectiveEffort;
    return {
      model: input.model,
      messages: input.messages,
      ...(wireEffort ? { reasoning: { effort: wireEffort } } : {}),
      ...(target.providerRouting ? { provider: target.providerRouting } : {}),
      max_tokens: input.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
  }

  if (target.thinkingProtocol === "deepseek") {
    const disableThinking = effectiveEffort === null || effectiveEffort === "off";
    return {
      model: input.model,
      messages: input.messages,
      thinking: { type: disableThinking ? "disabled" : "enabled" },
      ...(disableThinking ? {} : { reasoning_effort: effectiveEffort as ChatCompletionCreateParamsStreaming["reasoning_effort"] }),
      max_tokens: input.maxTokens,
      response_format: { type: "json_object" },
      stream: true,
      stream_options: { include_usage: true },
    };
  }

  const official = isOfficialOpenAiUrl(target.baseUrl);
  const wireEffort = effectiveEffort === "off"
    ? (official && target.supportedEfforts.includes("off") ? "none" : null)
    : effectiveEffort;
  return {
    model: input.model,
    messages: input.messages,
    ...(wireEffort ? { reasoning_effort: wireEffort as ChatCompletionCreateParamsStreaming["reasoning_effort"] } : {}),
    ...(official ? { max_completion_tokens: input.maxTokens, store: false } : { max_tokens: input.maxTokens }),
    ...(!target.supportsJsonObjectResponseFormat ? {} : { response_format: { type: "json_object" } }),
    stream: true,
    stream_options: { include_usage: true },
  };
}
