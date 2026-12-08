/**
 * The admin's model settings: active LLM provider, per-provider endpoints/keys, and which model and effort each AI tool
 * uses. A tool without a stored choice follows the active provider's default (`defaultAnalysisModel` /
 * `defaultReasoningModel`) and the tool's built-in effort.
 */
import { AI_MODELS, AI_EFFORTS, type AiModel, type AiEffort } from "../../../ai/models.ts";
import type { LlmProviderId, ProviderKeySource, ProviderVerifyResult } from "../../../ai/providers/types.ts";

export { AI_MODELS, AI_EFFORTS, type AiModel, type AiEffort };
export type { LlmProviderId, ProviderKeySource, ProviderVerifyResult };

export type AiProviderView = {
  id: LlmProviderId;
  label: string;
  baseUrl: string;
  hasKey: boolean;
  keyHint: string;
  keySource: ProviderKeySource;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  suggestedModels: readonly string[];
  isActive: boolean;
  updatedAt: string | null;
};

export type AiProviderUpdateInput = {
  provider: LlmProviderId;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
  activate?: boolean;
};

export type AiProviderVerifyInput = {
  provider: LlmProviderId;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

export type AiToolModelRow = {
  tool: string;
  label: string;
  /** What the tool runs on with no stored choice. */
  defaultModel: string;
  defaultEffort: AiEffort;
  /** The stored choice; null follows the default. A provider model or connected endpoint name is allowed. */
  model: string | null;
  effort: AiEffort | null;
  updatedAt: string | null;
};
export type AiModelSettings = {
  activeProvider: LlmProviderId;
  providers: AiProviderView[];
  tools: AiToolModelRow[];
  models: readonly string[];
  efforts: readonly AiEffort[];
  endpoints: AiEndpoint[];
};
export type AiToolModelUpdate = { model: string | null; effort: AiEffort | null };
/** A model connected from the admin. The key itself is never sent back. */
export type AiEndpoint = { name: string; url: string; thinkingLevel: AiEffort; keyHint: string; updatedAt: string };
export type AiEndpointInput = { name: string; url: string; apiKey: string; thinkingLevel: AiEffort };
