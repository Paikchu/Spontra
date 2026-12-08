import { AI_EFFORTS, AI_MODELS, type AiEffort, type AiModel } from "./models.ts";
import { listEndpoints, readEndpoints } from "./pi/endpoints.ts";
import {
  activeProvider,
  isValidModelId,
  knownModelChoices,
  listStoredProviders,
  type ProviderEnv,
} from "./providers/index.ts";
export type ReasoningEffort = AiEffort;

/**
 * Every AI tool, how hard it thinks by default, and which deployment model it defaults to: `analysis`
 * (`SEC_ANALYSIS_MODEL`) for extraction, `reasoning` (`SEC_REASONING_MODEL`, else the analysis model) for planning,
 * review and writing. The admin's model settings (`ai_tool_settings`) override both per tool. A tool not listed here
 * is not an AI tool.
 */
export const AI_TOOLS = {
  /** Business-map proposals for the cross-company category of each disclosed business. */
  "business-classification": { label: "业务归类", reasoning: "high", model: "reasoning" },
  /** The independent second judgment that settles a proposal's category and sections instead of a person. */
  "business-classification-review": { label: "业务归类复核", reasoning: "high", model: "reasoning" },
  /** Level-two business tags for each comparable unit, each citing the passages that support it. */
  "business-tags": { label: "业务标签", reasoning: "high", model: "reasoning" },
  /** The independent check that each business tag is supported by the passages it cites. */
  "business-tags-review": { label: "业务标签复核", reasoning: "high", model: "reasoning" },
  "sec-analysis": { label: "财报摘要", reasoning: "high", model: "analysis" },
  memory: { label: "公司记忆", reasoning: "high", model: "analysis" },
  explainer: { label: "业务解读", reasoning: "high", model: "reasoning" },
  tree: { label: "业务脑图", reasoning: "high", model: "reasoning" },
  /** The valuation research loop: reads filings and registers evidence; the harness scores nothing it cannot cite. */
  "valuation-research": { label: "估值研究", reasoning: "medium", model: "reasoning" },
  /** The valuation's assumptions and composition: three coherent scenarios and the written case, over calculated figures. */
  valuation: { label: "估值评估", reasoning: "high", model: "reasoning" },
  /** Every SEC filing's analysis on the one path (filing-analysis/). */
  filing: { label: "文件分析", reasoning: "high", model: "reasoning" },
  /** Classifying incoming disclosures/news/events into living topics (attach_earnings / attach_event / create_event / ignore). */
  "topic-router": { label: "主题路由", reasoning: "low", model: "analysis" },
  /** The reading pass of a periodic report: every passage read once against the checklist, for notes and leads (filing-analysis/pack.ts). */
  "filing-read": { label: "文件精读", reasoning: "medium", model: "reasoning" },
  /** Which statement line is pretax income and which come after taxes; the harness checks the arithmetic. */
  presentation: { label: "报表结构", reasoning: "low", model: "reasoning" },
  /** Where each published line sits in a new filing's tables and which period it reports; the harness reads and reconciles the amounts. */
  "read-note": { label: "读表说明", reasoning: "low", model: "reasoning" },
  /** Translating published English into Chinese; every translation is checked against its source. */
  translate: { label: "中文翻译", reasoning: "low", model: "analysis" },
  /** Analysis artifacts: each block checked against the sources it cites (artifact/review.ts). */
  "artifact-review": { label: "产物证据复核", reasoning: "medium", model: "reasoning" },
  /** The stage: one reader's turn, reading stored data and laying out a scene. */
  stage: { label: "舞台对话", reasoning: "low", model: "analysis" },
} as const satisfies Record<string, { label: string; reasoning: ReasoningEffort; model: "analysis" | "reasoning" }>;
export type AiTool = keyof typeof AI_TOOLS;
export const AI_TOOL_NAMES = Object.keys(AI_TOOLS) as AiTool[];

type ModelEnv = ProviderEnv;
type SettingsEnv = ProviderEnv & { AI_TOOL_SETTINGS?: string; AI_REASONING?: string };
export type AiToolSetting = { model?: string; effort?: ReasoningEffort };

const isBuiltIn = (value: unknown): value is AiModel => typeof value === "string" && (AI_MODELS as readonly string[]).includes(value);
const isEffort = (value: unknown): value is ReasoningEffort => typeof value === "string" && (AI_EFFORTS as readonly string[]).includes(value);
const knownModel = (env: SettingsEnv, value: unknown): value is string =>
  typeof value === "string" && (
    isBuiltIn(value) ||
    knownModelChoices(env, readEndpoints(env)).includes(value) ||
    (value.includes("/") && isValidModelId(value))
  );

/** The admin's stored choices, carried in the environment as `AI_TOOL_SETTINGS` (JSON) by `aiToolEnvironment`. */
export function aiToolSetting(env: SettingsEnv, tool: AiTool): AiToolSetting {
  if (!env.AI_TOOL_SETTINGS) return {};
  try {
    const value = (JSON.parse(env.AI_TOOL_SETTINGS) as Record<string, { model?: unknown; effort?: unknown }>)[tool];
    return { ...(knownModel(env, value?.model) ? { model: value.model } : {}), ...(isEffort(value?.effort) ? { effort: value.effort } : {}) };
  } catch { return {}; }
}

/** The deployment's or active provider's default model for a tool, before the admin's per-tool choice. */
export function defaultModelFor(env: ModelEnv, tool: AiTool): string {
  const active = activeProvider(env);
  return AI_TOOLS[tool].model === "reasoning" ? active.defaultReasoningModel : active.defaultAnalysisModel;
}

/** The model a tool runs on: the admin's choice, else the deployment default. */
export function modelFor(env: ModelEnv & SettingsEnv, tool: AiTool): string {
  return aiToolSetting(env, tool).model ?? defaultModelFor(env, tool);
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

/** A tool's effort: the admin's choice, else the deployment default. */
export function reasoningFor(env: SettingsEnv, tool: AiTool): ReasoningEffort {
  return aiToolSetting(env, tool).effort ?? defaultReasoningFor(env, tool);
}

type Row = { tool: string; model: string | null; effort: string | null };

/**
 * Resolves the admin's model settings into `AI_TOOL_SETTINGS`, once per entry point beside the feature switches. A
 * table not yet migrated, or a value no longer offered, leaves the deployment default in force.
 */
export async function aiToolEnvironment<T extends SettingsEnv & { DB?: D1Database }>(env: T): Promise<T> {
  if (!env.DB) return env;
  const [endpoints, providers, rows] = await Promise.all([
    listEndpoints(env.DB),
    listStoredProviders(env.DB),
    env.DB.prepare("SELECT tool, model, effort FROM ai_tool_settings").bind().all<Row>().catch(() => null),
  ]);
  const withProviders = {
    ...env,
    AI_ENDPOINTS: JSON.stringify(endpoints),
    AI_PROVIDERS: JSON.stringify(providers),
  };
  const names = new Set<string>(knownModelChoices(withProviders, endpoints, providers));
  const settings: Record<string, AiToolSetting> = {};
  for (const row of rows?.results ?? []) {
    if (!(row.tool in AI_TOOLS)) continue;
    const okModel = Boolean(row.model && (names.has(row.model) || (row.model.includes("/") && isValidModelId(row.model))));
    const setting = { ...(okModel && row.model ? { model: row.model } : {}), ...(isEffort(row.effort) ? { effort: row.effort } : {}) };
    if (setting.model || setting.effort) settings[row.tool] = setting;
  }
  return { ...withProviders, AI_TOOL_SETTINGS: JSON.stringify(settings) };
}
