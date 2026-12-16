import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { SEC_FALLBACK_MODEL, SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import {
  DEEPSEEK_SUGGESTED_MODELS,
  LLM_PROVIDERS,
  PI_LEGACY_PROVIDER,
  catalogContextWindow,
  catalogReasoningProfile,
  inferProtocolFromUrl,
  knownModelChoices,
  resolveModelTarget,
  resolveProviders,
  thinkingLevelMapFromEfforts,
  type ProviderEnv,
  type ResolvedProviderConfig,
  type StoredProvider,
} from "../providers/index.ts";
import { fixedThinkingMap, type StoredEndpoint } from "./endpoints.ts";

/** Legacy provider id kept for in-flight DO sessions and custom `ai_endpoints`. */
export const PI_PROVIDER = PI_LEGACY_PROVIDER;
const CONTEXT_WINDOW = 128_000;
export const PI_CONTEXT_WINDOW = CONTEXT_WINDOW;
const TURN_TOKENS = SEC_MODEL_OUTPUT_TOKENS;

type ModelEnv = ProviderEnv;

/** The models a session may run on across configured providers and custom endpoints. */
export function piModels(
  env: ModelEnv,
  ids: readonly string[],
  endpoints: readonly StoredEndpoint[] = [],
  storedProviders?: readonly StoredProvider[],
) {
  const registry = createModels();
  installPiModels(registry, env, ids, endpoints, storedProviders);
  return registry;
}

function buildProviderModel(
  modelId: string,
  provider: ResolvedProviderConfig,
  env: ModelEnv,
  piProviderId = provider.id,
): Model<"openai-completions"> {
  const caps = modelId === provider.modelName
    ? { supportedEfforts: provider.supportedEfforts }
    : catalogReasoningProfile(modelId, provider.protocol);
  const config = {
    baseUrl: provider.baseUrl,
    supportedEfforts: caps.supportedEfforts,
    ...(provider.providerRouting ? { providerRouting: provider.providerRouting } : {}),
  };

  if (provider.protocol === "openrouter") {
    return LLM_PROVIDERS.openrouter.buildPiModel(modelId, config, {
      piProviderId,
      headers: LLM_PROVIDERS.openrouter.headers?.(env),
    });
  }
  if (provider.protocol === "deepseek") {
    return LLM_PROVIDERS.deepseek.buildPiModel(modelId, config, { piProviderId });
  }
  return {
    type: "chat",
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: piProviderId,
    baseUrl: provider.baseUrl,
    reasoning: caps.supportedEfforts.length > 0,
    input: ["text"],
    contextWindow: catalogContextWindow(modelId) ?? CONTEXT_WINDOW,
    maxTokens: TURN_TOKENS,
    thinkingLevelMap: thinkingLevelMapFromEfforts(caps.supportedEfforts),
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: caps.supportedEfforts.length > 0,
    },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function buildCustomEndpointModel(
  endpoint: StoredEndpoint,
  env: ModelEnv,
  piProviderId: string,
): Model<"openai-completions"> {
  const protocol = inferProtocolFromUrl(endpoint.url);
  if (protocol === "openrouter") {
    return LLM_PROVIDERS.openrouter.buildPiModel(
      endpoint.name,
      { baseUrl: endpoint.url, supportedEfforts: [endpoint.thinkingLevel] },
      { piProviderId, fixedThinkingLevel: endpoint.thinkingLevel, headers: LLM_PROVIDERS.openrouter.headers?.(env) },
    );
  }
  if (protocol === "deepseek") {
    return LLM_PROVIDERS.deepseek.buildPiModel(
      endpoint.name,
      { baseUrl: endpoint.url, supportedEfforts: [endpoint.thinkingLevel] },
      { piProviderId, fixedThinkingLevel: endpoint.thinkingLevel },
    );
  }
  return {
    type: "chat",
    id: endpoint.name,
    name: endpoint.name,
    api: "openai-completions",
    provider: piProviderId,
    baseUrl: endpoint.url,
    reasoning: endpoint.thinkingLevel !== "off",
    input: ["text"],
    contextWindow: catalogContextWindow(endpoint.name) ?? CONTEXT_WINDOW,
    maxTokens: TURN_TOKENS,
    thinkingLevelMap: fixedThinkingMap(endpoint.thinkingLevel),
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: endpoint.thinkingLevel !== "off",
    },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** Replaces every configured provider on the open registry so admin edits take effect live. */
export function installPiModels(
  registry: ReturnType<typeof createModels>,
  env: ModelEnv,
  ids: readonly string[],
  endpoints: readonly StoredEndpoint[] = [],
  storedProviders?: readonly StoredProvider[],
) {
  const { activeProviderId, providers } = resolveProviders(env, storedProviders);
  const allIds = [...new Set([...ids, ...knownModelChoices(env, endpoints, storedProviders), SEC_FALLBACK_MODEL])];
  const connected = new Map(endpoints.map((endpoint) => [endpoint.name, endpoint]));

  for (const provider of providers) {
    const extraIds = allIds.filter((id) => {
      if (connected.has(id)) return false;
      if (id === provider.modelName) return true;
      if (provider.protocol === "deepseek" && (DEEPSEEK_SUGGESTED_MODELS as readonly string[]).includes(id)) return true;
      return provider.id === activeProviderId;
    });
    const modelIds = [...new Set([provider.modelName, ...extraIds])];
    const headers = provider.protocol === "openrouter" ? LLM_PROVIDERS.openrouter.headers?.(env) : undefined;
    registry.setProvider(createProvider({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      ...(headers ? { headers } : {}),
      auth: {
        apiKey: {
          name: `${provider.name} API key`,
          resolve: async () => provider.apiKey
            ? { auth: { apiKey: provider.apiKey, baseUrl: provider.baseUrl, ...(headers ? { headers } : {}) } }
            : undefined,
        },
      },
      models: modelIds.map((id) => buildProviderModel(id, provider, env, provider.id)),
      api: openAICompletionsApi(),
    }));
  }

  const legacyAndCustomModels: Model<"openai-completions">[] = [...new Set([...allIds, ...endpoints.map((endpoint) => endpoint.name)])].map((id) => {
    const endpoint = connected.get(id);
    if (endpoint) return buildCustomEndpointModel(endpoint, env, PI_PROVIDER);
    const target = resolveModelTarget(env, id, { endpoints, storedProviders });
    const owner = providers.find((provider) => provider.id === target.providerId) ?? providers[0]!;
    return buildProviderModel(id, owner, env, PI_PROVIDER);
  });
  const active = providers.find((p) => p.id === activeProviderId) ?? providers[0]!;
  registry.setProvider(createProvider({
    id: PI_PROVIDER,
    name: "Spontra",
    baseUrl: active.baseUrl,
    auth: {
      apiKey: {
        name: "Spontra LLM API key",
        resolve: async () => {
          const activeId = env.PI_ACTIVE_MODEL || active.modelName;
          const target = resolveModelTarget(env, activeId, { endpoints, storedProviders });
          return target.apiKey
            ? { auth: { apiKey: target.apiKey, baseUrl: target.baseUrl, ...(target.headers ? { headers: target.headers } : {}) } }
            : undefined;
        },
      },
    },
    models: legacyAndCustomModels,
    api: openAICompletionsApi(),
  }));
}

export { piThinkingLevel } from "./reasoning.ts";

/** Every model the admin may pick for a tool, and the deployment's own; a session can switch to any of them. */
export function piModelIds(env: ProviderEnv): string[] {
  return knownModelChoices(env);
}
