import type { Model } from "@earendil-works/pi-ai";
import type { ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { AI_EFFORTS, type AiEffort } from "../models.ts";

export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

export type ProviderProtocol = "deepseek" | "openrouter" | "openai";
export type ThinkingProtocol = ProviderProtocol;
export type LlmProviderId = string;
export type ResolvedProviderId = string;
export type EffortSource = "api" | "catalog" | "inferred" | "none";
export type ProviderKeySource = "admin" | "env" | "none";

/** DeepSeek's OpenAI-compatible Chat Completions endpoint. */
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
/** OpenRouter's OpenAI-compatible Chat Completions endpoint. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** OpenAI's official Chat Completions API endpoint. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

export const DEEPSEEK_SUGGESTED_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export const DEEPSEEK_VISION_MODEL = "deepseek-flash";
export const OPENROUTER_DEFAULT_MODEL = "inclusionai/ling-3.2-flash";
export const OPENROUTER_GUARD_DEFAULT_MODEL = "meta/muse-ember-1.1:free";
export const OPENROUTER_SUGGESTED_MODELS = [
  "meta/muse-ember-1.1:free",
  "meta/muse-ember",
  "meta/muse-spark-1.1",
  "inclusionai/ling-3.2-flash",
  "inclusionai/ling-3.2-flash:free",
] as const;

export function isValidModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    MODEL_ID_PATTERN.test(value) &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("..")
  );
}

export function isValidProviderId(value: unknown): value is string {
  return typeof value === "string" && PROVIDER_ID_PATTERN.test(value);
}

export function normalizeEfforts(values: readonly unknown[]): AiEffort[] {
  const valid = new Set<AiEffort>();
  for (const item of values) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().toLowerCase();
    const mapped = normalized === "none" ? "off" : normalized;
    if ((AI_EFFORTS as readonly string[]).includes(mapped)) {
      valid.add(mapped as AiEffort);
    }
  }
  return AI_EFFORTS.filter((effort) => valid.has(effort));
}

export function clampEffortToSupported(requested: AiEffort, supported: readonly AiEffort[]): AiEffort | null {
  if (!supported.length) return null;
  if (supported.includes(requested)) return requested;
  const idx = AI_EFFORTS.indexOf(requested);
  for (let i = idx + 1; i < AI_EFFORTS.length; i++) {
    if (supported.includes(AI_EFFORTS[i]!)) return AI_EFFORTS[i]!;
  }
  for (let i = idx - 1; i >= 0; i--) {
    if (supported.includes(AI_EFFORTS[i]!)) return AI_EFFORTS[i]!;
  }
  return supported[0] ?? null;
}

export type ModelReasoningCapabilities = {
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource: EffortSource;
};

export type OpenRouterProviderRouting = {
  only?: string[];
  order?: string[];
  ignore?: string[];
  allow_fallbacks?: boolean;
  require_parameters?: boolean;
  data_collection?: "allow" | "deny";
  zdr?: boolean;
  quantizations?: string[];
  sort?: "price" | "throughput" | "latency";
};

function stringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter((v): v is string => typeof v === "string").map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 64))];
  return out.length > 0 ? out : undefined;
}

export function normalizeProviderRouting(raw: unknown): OpenRouterProviderRouting | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try { obj = JSON.parse(trimmed); } catch { return null; }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const out: OpenRouterProviderRouting = {};
  const only = stringList(rec.only);
  const order = stringList(rec.order);
  const ignore = stringList(rec.ignore);
  const quantizations = stringList(rec.quantizations);
  if (only) out.only = only;
  if (order) out.order = order;
  if (ignore) out.ignore = ignore;
  if (quantizations) out.quantizations = quantizations;
  if (typeof rec.allow_fallbacks === "boolean") out.allow_fallbacks = rec.allow_fallbacks;
  if (typeof rec.require_parameters === "boolean") out.require_parameters = rec.require_parameters;
  if (typeof rec.zdr === "boolean") out.zdr = rec.zdr;
  if (rec.data_collection === "allow" || rec.data_collection === "deny") out.data_collection = rec.data_collection;
  if (rec.sort === "price" || rec.sort === "throughput" || rec.sort === "latency") out.sort = rec.sort;
  return Object.keys(out).length > 0 ? out : null;
}

export type StoredProvider = {
  providerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource: EffortSource;
  providerRouting?: OpenRouterProviderRouting | null;
  isActive: boolean;
  enabled?: boolean;
  sortOrder: number;
  updatedAt: string;
};

export type ResolvedProviderConfig = {
  id: string;
  name: string;
  label: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey: string;
  keyHint: string;
  keySource: ProviderKeySource;
  hasKey: boolean;
  modelName: string;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource: EffortSource;
  providerRouting?: OpenRouterProviderRouting | null;
  isActive: boolean;
  isBuiltInDefault: boolean;
  sortOrder: number;
  updatedAt: string | null;
};

export type ProviderEnv = {
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_REVIEW_MODEL?: string;
  PI_MODEL_BASE_URL?: string;
  PI_ACTIVE_MODEL?: string;
  SEC_ANALYSIS_MODEL?: string;
  SEC_REASONING_MODEL?: string;
  AI_PROVIDERS?: string;
  AI_ENDPOINTS?: string;
  SPONTRA_PUBLIC_ORIGIN?: string;
};

export type ProviderVerifyResult = {
  ok: boolean;
  provider: string;
  protocol: ProviderProtocol;
  status?: number;
  message: string;
  keyLabel?: string | null;
  limitRemaining?: number | null;
  limit?: number | null;
  isFreeTier?: boolean | null;
  modelChecked?: string | null;
  modelAvailable?: boolean | null;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource: EffortSource;
  warning?: string | null;
};

export type ChatRequestInput = {
  model: string;
  messages: ChatCompletionMessageParam[];
  effort: string | null;
  maxTokens: number;
  continuation?: boolean;
};

export type ChatCompletionStreamBody = ChatCompletionCreateParamsStreaming & {
  thinking?: { type: "enabled" | "disabled" };
  reasoning?: { effort: string };
  provider?: OpenRouterProviderRouting;
};

export type ResolvedModelTarget = {
  providerId: string;
  providerName: string;
  piProviderId: string;
  thinkingProtocol: ThinkingProtocol;
  supportsJsonObjectResponseFormat: boolean;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  providerRouting?: OpenRouterProviderRouting | null;
  headers?: Record<string, string>;
  fixedThinkingLevel?: string;
};

export interface LlmProviderAdapter {
  readonly id: "deepseek" | "openrouter";
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly envKeyName: "DEEPSEEK_API_KEY" | "OPENROUTER_API_KEY";
  readonly thinkingProtocol: ThinkingProtocol;
  readonly supportsJsonObjectResponseFormat: boolean;
  readonly suggestedModels: readonly string[];
  headers?(env: ProviderEnv): Record<string, string> | undefined;
  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody;
  buildPiModel(
    modelId: string,
    config: Pick<ResolvedProviderConfig, "baseUrl" | "supportedEfforts" | "providerRouting">,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions">;
}
