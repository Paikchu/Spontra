import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { SEC_FALLBACK_MODEL, SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import {
  DEEPSEEK_SUGGESTED_MODELS,
  PI_LEGACY_PROVIDER,
  catalogContextWindow,
  catalogReasoningProfile,
  catalogSupportsVision,
  knownModelChoices,
  openrouterHeaders,
  resolveModelTarget,
  resolveProviders,
  thinkingLevelMapFromEfforts,
  type ProviderEnv,
  type ResolvedProviderConfig,
  type StoredProvider,
} from "../providers/index.ts";

/** Legacy provider id kept for in-flight DO sessions. */
export const PI_PROVIDER = PI_LEGACY_PROVIDER;
const CONTEXT_WINDOW = 128_000;
const OPENROUTER_CONTEXT_WINDOW = 256_000;
const TURN_TOKENS = SEC_MODEL_OUTPUT_TOKENS;

type ModelEnv = ProviderEnv;

let deepseekCatalogCache: readonly Model<"openai-completions">[] | undefined;
let openrouterCatalogCache: readonly Model<"openai-completions">[] | undefined;

function deepseekCatalog(): readonly Model<"openai-completions">[] {
  if (!deepseekCatalogCache) {
    deepseekCatalogCache = deepseekProvider().getModels();
  }
  return deepseekCatalogCache;
}

function openrouterCatalog(): readonly Model<"openai-completions">[] {
  if (!openrouterCatalogCache) {
    openrouterCatalogCache = openrouterProvider()
      .getModels()
      .filter((model): model is Model<"openai-completions"> => model.api === "openai-completions");
  }
  return openrouterCatalogCache;
}

/** The models a session may run on across configured providers. */
export function piModels(
  env: ModelEnv,
  ids: readonly string[],
  storedProviders?: readonly StoredProvider[],
) {
  const registry = createModels();
  installPiModels(registry, env, ids, storedProviders);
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
  const thinkingLevelMap = thinkingLevelMapFromEfforts(caps.supportedEfforts);

  if (provider.protocol === "openrouter") {
    const catalog = openrouterCatalog().find((model) => model.id === modelId);
    const headers = openrouterHeaders(env);
    return {
      type: "chat",
      id: modelId,
      name: catalog?.name ?? modelId,
      api: "openai-completions",
      provider: piProviderId,
      baseUrl: provider.baseUrl,
      headers,
      reasoning: caps.supportedEfforts.length > 0,
      input: catalog?.input ?? (catalogSupportsVision(modelId, "openrouter") ? ["text", "image"] : ["text"]),
      contextWindow: catalog?.contextWindow && catalog.contextWindow > 0 ? catalog.contextWindow : OPENROUTER_CONTEXT_WINDOW,
      maxTokens: TURN_TOKENS,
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
        ...(provider.providerRouting ? { openRouterRouting: provider.providerRouting } : {}),
      },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  }

  if (provider.protocol === "deepseek") {
    const catalog = deepseekCatalog();
    const fallback = catalog.find((model) => model.id === SEC_FALLBACK_MODEL) ?? catalog[0]!;
    const template = catalog.find((model) => model.id === modelId) ?? fallback;
    return {
      ...template,
      id: modelId,
      name: modelId,
      provider: piProviderId,
      baseUrl: provider.baseUrl,
      reasoning: caps.supportedEfforts.length > 0,
      contextWindow: template.contextWindow && template.contextWindow > 0 ? template.contextWindow : CONTEXT_WINDOW,
      maxTokens: TURN_TOKENS,
      thinkingLevelMap,
      compat: { ...template.compat, supportsReasoningEffort: caps.supportedEfforts.length > 0 },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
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
    thinkingLevelMap,
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: caps.supportedEfforts.length > 0,
    },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** Replaces every configured provider on the open registry so admin edits take effect live. */
export function installPiModels(
  registry: ReturnType<typeof createModels>,
  env: ModelEnv,
  ids: readonly string[],
  storedProviders?: readonly StoredProvider[],
) {
  const { activeProviderId, providers } = resolveProviders(env, storedProviders);
  const allIds = [...new Set([...ids, ...knownModelChoices(env, storedProviders), SEC_FALLBACK_MODEL])];

  for (const provider of providers) {
    const extraIds = allIds.filter((id) => {
      if (id === provider.modelName) return true;
      if (provider.protocol === "deepseek" && (DEEPSEEK_SUGGESTED_MODELS as readonly string[]).includes(id)) return true;
      return provider.id === activeProviderId;
    });
    const modelIds = [...new Set([provider.modelName, ...extraIds])];
    const headers = provider.protocol === "openrouter" ? openrouterHeaders(env) : undefined;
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

  const legacyModels: Model<"openai-completions">[] = allIds.map((id) => {
    const target = resolveModelTarget(env, id, { storedProviders });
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
          const target = resolveModelTarget(env, activeId, { storedProviders });
          return target.apiKey
            ? { auth: { apiKey: target.apiKey, baseUrl: target.baseUrl, ...(target.headers ? { headers: target.headers } : {}) } }
            : undefined;
        },
      },
    },
    models: legacyModels,
    api: openAICompletionsApi(),
  }));
}

export { piThinkingLevel } from "./reasoning.ts";

/** Every model the admin may pick for a tool, and the deployment's own; a session can switch to any of them. */
export function piModelIds(env: ProviderEnv): string[] {
  return knownModelChoices(env);
}
