import type { Model } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { SEC_FALLBACK_MODEL, SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import { fixedThinkingMap } from "../pi/endpoints.ts";
import { reasoningMap } from "../pi/reasoning.ts";
import {
  DEEPSEEK_BASE_URL,
  DEEPSEEK_SUGGESTED_MODELS,
  type ChatCompletionStreamBody,
  type ChatRequestInput,
  type LlmProviderAdapter,
  type ProviderEnv,
  type ProviderVerifyResult,
  type ResolvedProviderConfig,
  type StoredProvider,
} from "./types.ts";

const CONTEXT_WINDOW = 128_000;
const VERIFY_TIMEOUT_MS = 15_000;

let deepseekCatalogCache: readonly Model<"openai-completions">[] | undefined;

function deepseekCatalog(): readonly Model<"openai-completions">[] {
  if (!deepseekCatalogCache) {
    deepseekCatalogCache = deepseekProvider().getModels();
  }
  return deepseekCatalogCache;
}

export const deepseekAdapter: LlmProviderAdapter = {
  id: "deepseek",
  label: "DeepSeek",
  defaultBaseUrl: DEEPSEEK_BASE_URL,
  envKeyName: "DEEPSEEK_API_KEY",
  thinkingProtocol: "deepseek",
  supportsJsonObjectResponseFormat: true,
  suggestedModels: DEEPSEEK_SUGGESTED_MODELS,

  resolveConfig(env: ProviderEnv, stored?: StoredProvider, isActive = false): ResolvedProviderConfig {
    const adminKey = stored?.apiKey.trim() || "";
    const envKey = env.DEEPSEEK_API_KEY?.trim() || "";
    const apiKey = adminKey || envKey;
    const defaultAnalysisModel = stored?.defaultAnalysisModel || env.SEC_ANALYSIS_MODEL || SEC_FALLBACK_MODEL;
    const defaultReasoningModel = stored?.defaultReasoningModel || env.SEC_REASONING_MODEL || env.SEC_ANALYSIS_MODEL || SEC_FALLBACK_MODEL;
    return {
      id: "deepseek",
      label: "DeepSeek",
      baseUrl: stored?.baseUrl || env.PI_MODEL_BASE_URL || DEEPSEEK_BASE_URL,
      apiKey,
      keyHint: apiKey.length > 4 ? apiKey.slice(-4) : "",
      keySource: adminKey ? "admin" : envKey ? "env" : "none",
      hasKey: apiKey.length > 0,
      defaultAnalysisModel,
      defaultReasoningModel,
      suggestedModels: DEEPSEEK_SUGGESTED_MODELS,
      isActive,
      updatedAt: stored?.updatedAt ?? null,
    };
  },

  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody {
    return {
      model: input.model,
      messages: input.messages,
      thinking: { type: input.effort === null ? "disabled" : "enabled" },
      ...(input.effort === null ? {} : { reasoning_effort: input.effort as ChatCompletionCreateParamsStreaming["reasoning_effort"] }),
      max_tokens: input.maxTokens,
      ...(input.continuation ? {} : { response_format: { type: "json_object" } }),
      stream: true,
      stream_options: { include_usage: true },
    };
  },

  buildPiModel(
    modelId: string,
    config: ResolvedProviderConfig,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions"> {
    const catalog = deepseekCatalog();
    const fallback = catalog.find((model) => model.id === SEC_FALLBACK_MODEL) ?? catalog[0]!;
    const template = catalog.find((model) => model.id === modelId) ?? fallback;
    return {
      ...template,
      id: modelId,
      name: modelId,
      provider: options?.piProviderId ?? "deepseek",
      baseUrl: config.baseUrl,
      ...(options?.headers ? { headers: options.headers } : {}),
      reasoning: true,
      contextWindow: CONTEXT_WINDOW,
      maxTokens: SEC_MODEL_OUTPUT_TOKENS,
      thinkingLevelMap: options?.fixedThinkingLevel ? fixedThinkingMap(options.fixedThinkingLevel) : reasoningMap(modelId),
      compat: { ...template.compat, supportsReasoningEffort: true },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  },

  async verifyCredentials(
    input: { baseUrl: string; apiKey: string; model?: string },
    fetcher: typeof fetch = fetch,
  ): Promise<ProviderVerifyResult> {
    const base = input.baseUrl.replace(/\/+$/, "");
    const model = input.model?.trim() || null;
    try {
      const response = await fetcher(`${base}/models`, {
        headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      if (!response.ok) {
        return {
          ok: false,
          provider: "deepseek",
          status: response.status,
          message: `DeepSeek API 密钥校验失败（HTTP ${response.status}）。`,
          modelChecked: model,
        };
      }
      let modelAvailable: boolean | null = null;
      let warning: string | null = null;
      if (model) {
        const body = await response.json().catch(() => null) as { data?: Array<{ id?: string }> } | null;
        const ids = new Set((body?.data ?? []).map((entry) => entry?.id).filter((id): id is string => typeof id === "string"));
        if (ids.size > 0) {
          modelAvailable = ids.has(model);
          if (!modelAvailable) {
            warning = `模型 ${model} 未出现在 DeepSeek /models 列表中（若为别名或预览模型请确认账户权限）。`;
          }
        }
      }
      return {
        ok: true,
        provider: "deepseek",
        status: response.status,
        message: "DeepSeek API 密钥校验通过。",
        modelChecked: model,
        modelAvailable,
        warning,
      };
    } catch (error) {
      return {
        ok: false,
        provider: "deepseek",
        message: `无法连接 DeepSeek：${error instanceof Error ? error.message.slice(0, 160) : "网络错误"}`,
        modelChecked: model,
      };
    }
  },
};
