/**
 * The admin's model settings: unlimited user-defined custom LLM providers (name, baseUrl, key, modelName,
 * pre-fetched supported reasoning efforts), active default provider, and per-tool model + effort overrides.
 */
import { AI_MODELS, AI_EFFORTS, type AiModel, type AiEffort } from "../../../ai/models.ts";
import type {
  EffortSource,
  LlmProviderId,
  OpenRouterProviderRouting,
  ProviderKeySource,
  ProviderProtocol,
  ProviderVerifyResult,
} from "../../../ai/providers/types.ts";

export { AI_MODELS, AI_EFFORTS, type AiModel, type AiEffort };
export type { EffortSource, LlmProviderId, OpenRouterProviderRouting, ProviderKeySource, ProviderProtocol, ProviderVerifyResult };

export type AiProviderView = {
  id: string;
  name: string;
  label: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  hasKey: boolean;
  keyHint: string;
  keySource: ProviderKeySource;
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

export type AiModelOption = {
  key: string;
  providerId: string;
  providerName: string;
  modelName: string;
  protocol: ProviderProtocol;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource: EffortSource;
  isActiveProvider: boolean;
  supportsVision: boolean;
};

export type AiProviderUpdateInput = {
  provider?: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  modelName: string;
  providerRouting?: OpenRouterProviderRouting | null;
  activate?: boolean;
};

export type AiProviderVerifyInput = {
  provider?: string;
  baseUrl: string;
  apiKey?: string;
  modelName: string;
};

export type AiToolModelRow = {
  tool: string;
  label: string;
  defaultProviderId: string;
  defaultProviderName: string;
  defaultModel: string;
  defaultEffort: AiEffort;
  effectiveDefaultEffort: AiEffort | null;
  providerId: string | null;
  providerName: string | null;
  model: string | null;
  effort: AiEffort | null;
  supportedEfforts: AiEffort[];
  requiresVision: boolean;
  allowedModelOptions?: AiModelOption[];
  updatedAt: string | null;
};

export type AiToolModelUpdate = {
  providerId?: string | null;
  model: string | null;
  effort: AiEffort | null;
};

export type AiEndpoint = { name: string; url: string; thinkingLevel: AiEffort; keyHint: string; updatedAt: string };
export type AiEndpointInput = { name: string; url: string; apiKey: string; thinkingLevel: AiEffort };

export type AiPlatformModel = {
  id: string;
  label: string;
  provider: string;
  modelName: string;
  purpose: string;
  available: boolean;
};

export type AiModelSettings = {
  maxProviders: number | null;
  activeProvider: string;
  providers: AiProviderView[];
  modelOptions: AiModelOption[];
  tools: AiToolModelRow[];
  models: string[];
  efforts: readonly AiEffort[];
  endpoints: AiEndpoint[];
  platformModels: AiPlatformModel[];
};
