import { AI_EFFORTS, AI_MODELS, type AiEffort, type AiModel } from "./models.ts";
import {
  activeProvider,
  catalogSupportsVision,
  clampEffortToSupported,
  DEEPSEEK_VISION_MODEL,
  isValidModelId,
  isValidProviderId,
  knownModelChoices,
  listStoredProviders,
  resolveModelTarget,
  resolveProviders,
  type ProviderEnv,
  type ResolvedProviderConfig,
} from "./providers/index.ts";
export type ReasoningEffort = AiEffort;

/**
 * Every AI tool, how hard it thinks by default, and which deployment role it defaults to: `analysis`
 * for extraction, `reasoning` for planning/research/writing, `review` for independent OpenAI judge
 * workflows. The admin's model settings (`ai_tool_settings`) override provider/model/effort per tool.
 */
export const AI_TOOLS = {
  /** SEC source image & PDF page OCR + structured table extraction (filing-material/formats.ts). */
  "filing-material-vision": { label: "原始文件图表视觉解析", reasoning: "low", model: "vision" },
  /** Which statement line is pretax income and which come after taxes; the harness checks the arithmetic. */
  presentation: { label: "报表结构", reasoning: "low", model: "reasoning" },
  /** Where each published line sits in a new filing's tables and which period it reports; the harness reads and reconciles the amounts. */
  "read-note": { label: "读表说明", reasoning: "low", model: "reasoning" },
  /** Per-user brokerage portfolio risk diagnosis (user/portfolio-risk). */
  "portfolio-risk": { label: "仓位风控诊断", reasoning: "high", model: "reasoning" },
  /** Per-user homepage Dots conversation agent (user/chat). */
  "user-chat": { label: "主页对话 Agent", reasoning: "medium", model: "reasoning" },
  /** Pre-flight financial-domain guard for user-chat. */
  "user-chat-guard": { label: "主页金融领域 Guard", reasoning: "minimal", model: "analysis" },
  /** Event-driven proactive portfolio & research briefing generator. */
  "user-briefing": { label: "主动仓位与研报简报", reasoning: "medium", model: "reasoning" },
} as const satisfies Record<string, { label: string; reasoning: ReasoningEffort; model: "analysis" | "reasoning" | "vision" }>;
export type AiTool = keyof typeof AI_TOOLS;
export const AI_TOOL_NAMES = Object.keys(AI_TOOLS) as AiTool[];

/** Whether a tool requires multimodal image/vision capabilities. */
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

/** The admin's stored choices, carried in the environment as `AI_TOOL_SETTINGS` (JSON) by `aiToolEnvironment`. */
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

/** Selects the default external vision-capable provider and model for `vision` tools. */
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

/** The default provider for a tool (`vision` picks a vision-capable provider;
 * `user-chat`/`user-chat-guard`/`user-briefing` prefer a configured OpenRouter Muse provider, else DeepSeek official). */
export function defaultProviderFor(env: ModelEnv, tool: AiTool): ResolvedProviderConfig {
  if (AI_TOOLS[tool].model === "vision") return defaultVisionTarget(env).provider;
  if (tool === "user-chat" || tool === "user-briefing" || tool === "user-chat-guard") {
    const { providers } = resolveProviders(env);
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

/** The deployment's or default provider's model for a tool, before the admin's per-tool choice. */
export function defaultModelFor(env: ModelEnv, tool: AiTool): string {
  if (AI_TOOLS[tool].model === "vision") return defaultVisionTarget(env).model;
  const defProvider = defaultProviderFor(env, tool);
  return AI_TOOLS[tool].model === "reasoning" ? defProvider.defaultReasoningModel : defProvider.defaultAnalysisModel;
}

/** The explicit provider id chosen for a tool, if any. */
function toolProviderFor(env: SettingsEnv, tool: AiTool): string | undefined {
  return aiToolSetting(env, tool).providerId;
}

/** The effective provider id a tool runs on: admin's explicit choice, else the tool's default provider. */
export function effectiveProviderFor(env: SettingsEnv, tool: AiTool): string {
  return toolProviderFor(env, tool) ?? defaultProviderFor(env, tool).id;
}

/** The model a tool runs on: the admin's choice, else the tool's default provider model. */
export function modelFor(env: ModelEnv & SettingsEnv, tool: AiTool): string {
  const setting = aiToolSetting(env, tool);
  if (setting.providerId) {
    const selected = resolveProviders(env).providers.find((p) => p.id === setting.providerId);
    if (selected) return setting.model ?? selected.modelName;
  }
  return setting.model ?? defaultModelFor(env, tool);
}

/** The deployment's effort for a tool: `AI_REASONING` (JSON such as {"business-classification":"high"}) over the built-in level. */
export function defaultReasoningFor(env: SettingsEnv, tool: AiTool): ReasoningEffort {
  if (env.AI_REASONING) {
    try {
      const value = (JSON.parse(env.AI_REASONING) as Record<string, unknown>)[tool];
      if (isEffort(value)) return value;
    } catch { /* A malformed override leaves the configured level in place. */ }
  }
  return AI_TOOLS[tool].reasoning;
}

/** A tool's effort: the admin's choice (if supported), else clamped built-in default for its target model. */
export function reasoningFor(env: SettingsEnv, tool: AiTool): ReasoningEffort {
  const setting = aiToolSetting(env, tool);
  const model = modelFor(env, tool);
  const target = resolveModelTarget(env, model, { providerId: effectiveProviderFor(env, tool) });
  const baseEffort = setting.effort ?? defaultReasoningFor(env, tool);
  if (!target.supportedEfforts.length) return "off";
  return clampEffortToSupported(baseEffort, target.supportedEfforts) ?? target.defaultEffort ?? baseEffort;
}

type Row = { tool: string; provider_id?: string | null; model: string | null; effort: string | null };

/**
 * Resolves the admin's model settings into `AI_TOOL_SETTINGS`, once per entry point beside the feature switches. A
 * table not yet migrated, or a value no longer offered, leaves the deployment default in force.
 */
export async function aiToolEnvironment<T extends SettingsEnv & { DB?: D1Database }>(env: T): Promise<T> {
  if (!env.DB) return env;
  const [providers, rows] = await Promise.all([
    listStoredProviders(env.DB),
    env.DB.prepare("SELECT tool, provider_id, model, effort FROM ai_tool_settings").bind().all<Row>().catch(() => null),
  ]);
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
    const provider = row.provider_id ? providerById.get(row.provider_id) : undefined;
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
  return { ...withProviders, AI_TOOL_SETTINGS: JSON.stringify(settings) };
}
