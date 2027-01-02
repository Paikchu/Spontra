import { AI_EFFORTS, AI_MODELS, type AiEffort, type AiModel } from "./models.ts";
import {
  activeProvider,
  catalogSupportsVision,
  clampEffortToSupported,
  DEEPSEEK_VISION_MODEL,
  OPENAI_USER_MODEL,
  isOfficialOpenAiUrl,
  isValidModelId,
  isValidProviderId,
  knownModelChoices,
  LIST_STORED_PROVIDERS_SQL,
  listStoredProviders,
  parseStoredProviderRows,
  resolveModelTarget,
  resolveProviders,
  type ProviderEnv,
  type ResolvedProviderConfig,
  type StoredProvider,
} from "./providers/index.ts";
export type ReasoningEffort = AiEffort;

export const AI_TOOLS = {
  "filing-material-vision": { label: "原始文件图表视觉解析", reasoning: "low", model: "vision" },
  presentation: { label: "报表结构", reasoning: "low", model: "reasoning" },
  "read-note": { label: "读表说明", reasoning: "low", model: "reasoning" },
  "portfolio-risk": { label: "仓位风控诊断", reasoning: "high", model: "reasoning" },
  "user-chat": { label: "主页对话 Agent", reasoning: "high", model: "reasoning" },
  "user-chat-guard": { label: "主页金融领域 Guard", reasoning: "low", model: "analysis" },
  "user-briefing": { label: "主动仓位与研报简报", reasoning: "medium", model: "reasoning" },
} as const satisfies Record<string, { label: string; reasoning: ReasoningEffort; model: "analysis" | "reasoning" | "vision" }>;
export type AiTool = keyof typeof AI_TOOLS;
export const AI_TOOL_NAMES = Object.keys(AI_TOOLS) as AiTool[];

export const toolRequiresVision = (tool: AiTool): boolean => AI_TOOLS[tool].model === "vision";

type ModelEnv = ProviderEnv;
type SettingsEnv = ProviderEnv & { AI_TOOL_SETTINGS?: string; AI_REASONING?: string };
type AiToolSetting = { providerId?: string; model?: string; effort?: ReasoningEffort };

const isBuiltIn = (value: unknown): value is AiModel => typeof value === "string" && (AI_MODELS as readonly string[]).includes(value);
const isEffort = (value: unknown): value is ReasoningEffort => typeof value === "string" && (AI_EFFORTS as readonly string[]).includes(value);
const knownModel = (env: SettingsEnv, value: unknown): value is string =>
  typeof value === "string" && (
    isBuiltIn(value) ||
    knownModelChoices(env).includes(value) ||
    (value.includes("/") && isValidModelId(value))
  );

export function aiToolSetting(env: SettingsEnv, tool: AiTool): AiToolSetting {
  if (!env.AI_TOOL_SETTINGS) return {};
  try {
    const value = (JSON.parse(env.AI_TOOL_SETTINGS) as Record<string, { providerId?: unknown; model?: unknown; effort?: unknown }>)[tool];
    return {
      ...(isValidProviderId(value?.providerId) ? { providerId: value.providerId } : {}),
      ...(knownModel(env, value?.model) ? { model: value.model } : {}),
      ...(isEffort(value?.effort) ? { effort: value.effort } : {}),
    };
  } catch { return {}; }
}

function defaultVisionTarget(env: ModelEnv): { provider: ResolvedProviderConfig; model: string } {
  const { providers } = resolveProviders(env);
  const active = activeProvider(env);
  if (active.hasKey && catalogSupportsVision(active.modelName, active.protocol)) {
    return { provider: active, model: active.modelName };
  }
  const ds = providers.find((p) => p.protocol === "deepseek" && p.hasKey);
  if (ds) return { provider: ds, model: DEEPSEEK_VISION_MODEL };
  const anyVision = providers.find((p) => p.hasKey && catalogSupportsVision(p.modelName, p.protocol));
  if (anyVision) return { provider: anyVision, model: anyVision.modelName };
  if (catalogSupportsVision(active.modelName, active.protocol)) {
    return { provider: active, model: active.modelName };
  }
  const dsAny = providers.find((p) => p.protocol === "deepseek");
  if (dsAny) return { provider: dsAny, model: DEEPSEEK_VISION_MODEL };
  return {
    provider: active,
    model: active.protocol === "deepseek" ? DEEPSEEK_VISION_MODEL : active.modelName,
  };
}

export function isConfiguredDeepSeekChatProvider(provider: ResolvedProviderConfig): boolean {
  return provider.hasKey && /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(provider.baseUrl);
}

export function isUserAgentTool(tool: AiTool): boolean {
  return tool === "user-chat" || tool === "user-chat-guard" || tool === "user-briefing";
}

export function defaultProviderFor(env: ModelEnv, tool: AiTool): ResolvedProviderConfig {
  if (AI_TOOLS[tool].model === "vision") return defaultVisionTarget(env).provider;
  if (isUserAgentTool(tool)) {
    const { providers } = resolveProviders(env);
    const openai = providers.find(p => p.hasKey && isOfficialOpenAiUrl(p.baseUrl));
    if (openai) return openai;
    if (tool !== "user-briefing") {
      const official = providers.find(isConfiguredDeepSeekChatProvider);
      if (official) return official;
    }
    const openrouterMuse =
      providers.find((p) => p.protocol === "openrouter" && p.hasKey && (/muse/i.test(p.modelName) || /muse/i.test(p.name))) ??
      providers.find((p) => p.protocol === "openrouter" && (/muse/i.test(p.modelName) || /muse/i.test(p.name)));
    if (openrouterMuse) return openrouterMuse;
    if (tool === "user-chat-guard") {
      const openrouterAny =
        providers.find((p) => p.protocol === "openrouter" && p.hasKey) ??
        providers.find((p) => p.protocol === "openrouter");
      if (openrouterAny) return openrouterAny;
    }
    const deepseek =
      providers.find((p) => p.protocol === "deepseek" && p.hasKey) ??
      providers.find((p) => p.protocol === "deepseek");
    if (deepseek) return deepseek;
  }
  return activeProvider(env);
}

export function defaultModelFor(env: ModelEnv, tool: AiTool): string {
  if (AI_TOOLS[tool].model === "vision") return defaultVisionTarget(env).model;
  const defProvider = defaultProviderFor(env, tool);
  if (isUserAgentTool(tool) && defProvider.hasKey && isOfficialOpenAiUrl(defProvider.baseUrl)) return OPENAI_USER_MODEL;
  return AI_TOOLS[tool].model === "reasoning" ? defProvider.defaultReasoningModel : defProvider.defaultAnalysisModel;
}

// Older tool settings can identify an admin-selected model without a provider ID.
function legacyChatProvider(providers: ResolvedProviderConfig[], tool: AiTool, model?: string | null) {
  if (!model || !isUserAgentTool(tool)) return undefined;
  if (model === OPENAI_USER_MODEL) return providers.find(p => p.hasKey && isOfficialOpenAiUrl(p.baseUrl));
  return providers.find(p => p.modelName === model && p.isActive) ?? providers.find(p => p.modelName === model);
}

export function effectiveProviderFor(env: SettingsEnv, tool: AiTool): string {
  const setting = aiToolSetting(env, tool);
  if (setting.providerId) return setting.providerId;
  const legacy = setting.model && legacyChatProvider(resolveProviders(env).providers, tool, setting.model);
  return legacy ? legacy.id : defaultProviderFor(env, tool).id;
}

export function modelFor(env: ModelEnv & SettingsEnv, tool: AiTool): string {
  const setting = aiToolSetting(env, tool);
  if (setting.providerId) {
    const selected = resolveProviders(env).providers.find((p) => p.id === setting.providerId);
    if (selected) return setting.model ?? selected.modelName;
  }
  return setting.model ?? defaultModelFor(env, tool);
}

export function defaultReasoningFor(env: SettingsEnv, tool: AiTool, model = defaultModelFor(env, tool)): ReasoningEffort {
  const fallback = isUserAgentTool(tool) && model === OPENAI_USER_MODEL
    ? (tool === "user-chat-guard" ? "off" : "low")
    : AI_TOOLS[tool].reasoning;
  if (!env.AI_REASONING) return fallback;
  try {
    const override = (JSON.parse(env.AI_REASONING) as Record<string, unknown>)[tool];
    return isEffort(override) ? override : fallback;
  } catch {
    return fallback;
  }
}

export function reasoningFor(env: SettingsEnv, tool: AiTool): ReasoningEffort {
  const setting = aiToolSetting(env, tool);
  const model = modelFor(env, tool);
  const target = resolveModelTarget(env, model, { providerId: effectiveProviderFor(env, tool) });
  const baseEffort = setting.effort ?? defaultReasoningFor(env, tool, model);
  if (!target.supportedEfforts.length) return "off";
  return clampEffortToSupported(baseEffort, target.supportedEfforts) ?? target.defaultEffort ?? baseEffort;
}

type Row = { tool: string; provider_id?: string | null; model: string | null; effort: string | null };

export type AiToolSnapshot<T extends SettingsEnv> = {
  env: T;
  providers: StoredProvider[];
};

export async function loadAiToolSnapshot<T extends SettingsEnv & { DB?: D1Database }>(env: T): Promise<AiToolSnapshot<T>> {
  if (!env.DB) return { env, providers: [] };
  let providers: StoredProvider[];
  let rows: { results?: Row[] } | null = null;
  if (typeof env.DB.batch === "function") {
    try {
      const [provRes, settingsRes] = await env.DB.batch([
        env.DB.prepare(LIST_STORED_PROVIDERS_SQL),
        env.DB.prepare("SELECT tool, provider_id, model, effort FROM ai_tool_settings"),
      ]);
      providers = parseStoredProviderRows((provRes as D1Result<Record<string, unknown>>)?.results);
      rows = (settingsRes as D1Result<Row>) ?? null;
    } catch {
      const [fallbackProviders, fallbackRows] = await Promise.all([
        listStoredProviders(env.DB),
        env.DB.prepare("SELECT tool, provider_id, model, effort FROM ai_tool_settings").bind().all<Row>().catch(() => null),
      ]);
      providers = fallbackProviders;
      rows = fallbackRows;
    }
  } else {
    const [fallbackProviders, fallbackRows] = await Promise.all([
      listStoredProviders(env.DB),
      env.DB.prepare("SELECT tool, provider_id, model, effort FROM ai_tool_settings").bind().all<Row>().catch(() => null),
    ]);
    providers = fallbackProviders;
    rows = fallbackRows;
  }
  const withProviders = {
    ...env,
    AI_PROVIDERS: JSON.stringify(providers),
  };
  const resolved = resolveProviders(withProviders, providers).providers;
  const providerById = new Map(resolved.map((p) => [p.id, p]));
  const names = new Set<string>(knownModelChoices(withProviders, providers));
  const settings: Record<string, AiToolSetting> = {};

  for (const row of rows?.results ?? []) {
    if (!(row.tool in AI_TOOLS)) continue;
    const tool = row.tool as AiTool;
    const requiresVision = toolRequiresVision(tool);
    const provider = row.provider_id ? providerById.get(row.provider_id) : legacyChatProvider(resolved, tool, row.model);
    let resolvedModel: string | undefined;
    if (provider) {
      const explicitValid = row.model && (names.has(row.model) || (row.model.includes("/") && isValidModelId(row.model)));
      if (explicitValid && row.model) {
        resolvedModel = requiresVision && !catalogSupportsVision(row.model, provider.protocol)
          ? provider.modelName
          : row.model;
      } else {
        resolvedModel = provider.modelName;
      }
      if (requiresVision && !catalogSupportsVision(resolvedModel, provider.protocol)) continue;
    } else if (
      row.model &&
      (names.has(row.model) || (row.model.includes("/") && isValidModelId(row.model)))
    ) {
      if (requiresVision && !catalogSupportsVision(row.model)) continue;
      resolvedModel = row.model;
    }
    const target = resolveModelTarget(withProviders, resolvedModel ?? defaultModelFor(withProviders, tool), {
      providerId: provider?.id ?? defaultProviderFor(withProviders, tool).id,
      storedProviders: providers,
    });
    const effortAllowed = Boolean(
      isEffort(row.effort) &&
      target.supportedEfforts.includes(row.effort),
    );
    const setting: AiToolSetting = {
      ...(provider ? { providerId: provider.id } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(effortAllowed && row.effort ? { effort: row.effort as ReasoningEffort } : {}),
    };
    if (setting.providerId || setting.model || setting.effort) settings[row.tool] = setting;
  }
  return {
    env: { ...withProviders, AI_TOOL_SETTINGS: JSON.stringify(settings) },
    providers,
  };
}

export async function aiToolEnvironment<T extends SettingsEnv & { DB?: D1Database }>(env: T): Promise<T> {
  return (await loadAiToolSnapshot(env)).env;
}
