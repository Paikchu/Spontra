import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { SEC_FALLBACK_MODEL, SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import {
  DEEPSEEK_SUGGESTED_MODELS,
  LLM_PROVIDERS,
  OPENROUTER_SUGGESTED_MODELS,
  PI_LEGACY_PROVIDER,
  inferCustomThinkingProtocol,
  knownModelChoices,
  resolveModelTarget,
  resolveProviders,
  type ProviderEnv,
  type StoredProvider,
} from "../providers/index.ts";
import { fixedThinkingMap, type StoredEndpoint } from "./endpoints.ts";

/** Legacy provider id kept for in-flight DO sessions and custom `ai_endpoints`. */
export const PI_PROVIDER = PI_LEGACY_PROVIDER;
const CONTEXT_WINDOW = 128_000;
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

function buildCustomEndpointModel(endpoint: StoredEndpoint, env: ModelEnv, piProviderId: string): Model<"openai-completions"> {
  const protocol = inferCustomThinkingProtocol(endpoint.url);
  if (protocol === "openrouter") {
    const config = resolveProviders(env).providers.openrouter;
    return LLM_PROVIDERS.openrouter.buildPiModel(endpoint.name, { ...config, baseUrl: endpoint.url }, {
      piProviderId,
      fixedThinkingLevel: endpoint.thinkingLevel,
      headers: LLM_PROVIDERS.openrouter.headers?.(env),
    });
  }
  if (protocol === "deepseek") {
    const config = resolveProviders(env).providers.deepseek;
    return LLM_PROVIDERS.deepseek.buildPiModel(endpoint.name, { ...config, baseUrl: endpoint.url }, {
      piProviderId,
      fixedThinkingLevel: endpoint.thinkingLevel,
    });
  }
  return {
    type: "chat",
    id: endpoint.name,
    name: endpoint.name,
    api: "openai-completions",
    provider: piProviderId,
    baseUrl: endpoint.url,
    reasoning: true,
    input: ["text"],
    contextWindow: CONTEXT_WINDOW,
    maxTokens: TURN_TOKENS,
    thinkingLevelMap: fixedThinkingMap(endpoint.thinkingLevel),
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: true,
    },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** Replaces the providers on an open registry so a provider or model saved in the admin is usable without restarting the object. */
export function installPiModels(
  registry: ReturnType<typeof createModels>,
  env: ModelEnv,
  ids: readonly string[],
  endpoints: readonly StoredEndpoint[] = [],
  storedProviders?: readonly StoredProvider[],
) {
  const { providers } = resolveProviders(env, storedProviders);
  const allIds = [...new Set([...ids, ...knownModelChoices(env, endpoints, storedProviders), SEC_FALLBACK_MODEL])];
  const connected = new Map(endpoints.map((endpoint) => [endpoint.name, endpoint]));

  const deepseekIds = [...new Set([
    ...DEEPSEEK_SUGGESTED_MODELS,
    providers.deepseek.defaultAnalysisModel,
    providers.deepseek.defaultReasoningModel,
    ...allIds.filter((id) => !connected.has(id) && resolveModelTarget(env, id, { endpoints, storedProviders }).providerId === "deepseek"),
  ])];
  const deepseekModels = deepseekIds.map((id) =>
    LLM_PROVIDERS.deepseek.buildPiModel(id, providers.deepseek, { piProviderId: "deepseek" }),
  );
  registry.setProvider(createProvider({
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: providers.deepseek.baseUrl,
    auth: {
      apiKey: {
        name: "DeepSeek API key",
        resolve: async () => providers.deepseek.apiKey
          ? { auth: { apiKey: providers.deepseek.apiKey, baseUrl: providers.deepseek.baseUrl } }
          : undefined,
      },
    },
    models: deepseekModels,
    api: openAICompletionsApi(),
  }));

  const openrouterIds = [...new Set([
    ...OPENROUTER_SUGGESTED_MODELS,
    providers.openrouter.defaultAnalysisModel,
    providers.openrouter.defaultReasoningModel,
    ...allIds.filter((id) => !connected.has(id) && resolveModelTarget(env, id, { endpoints, storedProviders }).providerId === "openrouter"),
  ])];
  const openrouterHeaders = LLM_PROVIDERS.openrouter.headers?.(env);
  const openrouterModels = openrouterIds.map((id) =>
    LLM_PROVIDERS.openrouter.buildPiModel(id, providers.openrouter, { piProviderId: "openrouter", headers: openrouterHeaders }),
  );
  registry.setProvider(createProvider({
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: providers.openrouter.baseUrl,
    headers: openrouterHeaders,
    auth: {
      apiKey: {
        name: "OpenRouter API key",
        resolve: async () => providers.openrouter.apiKey
          ? { auth: { apiKey: providers.openrouter.apiKey, baseUrl: providers.openrouter.baseUrl, ...(openrouterHeaders ? { headers: openrouterHeaders } : {}) } }
          : undefined,
      },
    },
    models: openrouterModels,
    api: openAICompletionsApi(),
  }));

  const legacyAndCustomModels: Model<"openai-completions">[] = [...new Set([...allIds, ...endpoints.map((endpoint) => endpoint.name)])].map((id) => {
    const endpoint = connected.get(id);
    if (endpoint) return buildCustomEndpointModel(endpoint, env, PI_PROVIDER);
    const target = resolveModelTarget(env, id, { endpoints, storedProviders });
    if (target.providerId === "openrouter") {
      return LLM_PROVIDERS.openrouter.buildPiModel(id, providers.openrouter, { piProviderId: PI_PROVIDER, headers: openrouterHeaders });
    }
    return LLM_PROVIDERS.deepseek.buildPiModel(id, providers.deepseek, { piProviderId: PI_PROVIDER });
  });
  registry.setProvider(createProvider({
    id: PI_PROVIDER,
    name: "Spontra",
    baseUrl: providers.deepseek.baseUrl,
    auth: {
      apiKey: {
        name: "Spontra LLM API key",
        resolve: async () => {
          const activeId = env.PI_ACTIVE_MODEL || providers.deepseek.defaultAnalysisModel;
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
