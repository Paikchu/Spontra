import type { Model } from "@earendil-works/pi-ai";
import type { ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam } from "openai/resources/chat/completions";

export const LLM_PROVIDER_IDS = ["deepseek", "openrouter"] as const;
export type LlmProviderId = (typeof LLM_PROVIDER_IDS)[number];
export type ResolvedProviderId = LlmProviderId | "custom";
export type ThinkingProtocol = "deepseek" | "openrouter" | "openai";

/** DeepSeek's OpenAI-compatible Chat Completions endpoint. */
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
/** OpenRouter's OpenAI-compatible Chat Completions endpoint. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const DEEPSEEK_SUGGESTED_MODELS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export const OPENROUTER_DEFAULT_MODEL = "inclusionai/ling-3.2-flash";
export const OPENROUTER_SUGGESTED_MODELS = [
  "inclusionai/ling-3.2-flash",
  "inclusionai/ling-3.2-flash:free",
] as const;

export const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

export function isValidModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    MODEL_ID_PATTERN.test(value) &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("..")
  );
}

export type StoredProvider = {
  providerId: LlmProviderId;
  baseUrl: string;
  apiKey: string;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  isActive: boolean;
  updatedAt: string;
};

export type ProviderKeySource = "admin" | "env" | "none";

export type ResolvedProviderConfig = {
  id: LlmProviderId;
  label: string;
  baseUrl: string;
  apiKey: string;
  keyHint: string;
  keySource: ProviderKeySource;
  hasKey: boolean;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  suggestedModels: readonly string[];
  isActive: boolean;
  updatedAt: string | null;
};

export type ProviderEnv = {
  DEEPSEEK_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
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
  provider: LlmProviderId;
  status?: number;
  message: string;
  keyLabel?: string | null;
  limitRemaining?: number | null;
  limit?: number | null;
  isFreeTier?: boolean | null;
  modelChecked?: string | null;
  modelAvailable?: boolean | null;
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
};

export type ResolvedModelTarget = {
  providerId: ResolvedProviderId;
  piProviderId: string;
  thinkingProtocol: ThinkingProtocol;
  supportsJsonObjectResponseFormat: boolean;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  fixedThinkingLevel?: string;
};

export interface LlmProviderAdapter {
  readonly id: LlmProviderId;
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly envKeyName: "DEEPSEEK_API_KEY" | "OPENROUTER_API_KEY";
  readonly thinkingProtocol: ThinkingProtocol;
  readonly supportsJsonObjectResponseFormat: boolean;
  readonly suggestedModels: readonly string[];
  resolveConfig(env: ProviderEnv, stored?: StoredProvider, isActive?: boolean): ResolvedProviderConfig;
  headers?(env: ProviderEnv): Record<string, string> | undefined;
  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody;
  buildPiModel(
    modelId: string,
    config: ResolvedProviderConfig,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions">;
  verifyCredentials(
    input: { baseUrl: string; apiKey: string; model?: string },
    fetcher?: typeof fetch,
  ): Promise<ProviderVerifyResult>;
}
