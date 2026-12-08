import type { Model } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { SEC_MODEL_OUTPUT_TOKENS } from "../../lib/retry-policy.ts";
import { fixedThinkingMap } from "../pi/endpoints.ts";
import { reasoningMap } from "../pi/reasoning.ts";
import {
  OPENROUTER_BASE_URL,
  OPENROUTER_DEFAULT_MODEL,
  OPENROUTER_SUGGESTED_MODELS,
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

let openrouterCatalogCache: readonly Model<"openai-completions">[] | undefined;

function openrouterCatalog(): readonly Model<"openai-completions">[] {
  if (!openrouterCatalogCache) {
    openrouterCatalogCache = openrouterProvider()
      .getModels()
      .filter((model): model is Model<"openai-completions"> => model.api === "openai-completions");
  }
  return openrouterCatalogCache;
}

export const openrouterAdapter: LlmProviderAdapter = {
  id: "openrouter",
  label: "OpenRouter",
  defaultBaseUrl: OPENROUTER_BASE_URL,
  envKeyName: "OPENROUTER_API_KEY",
  thinkingProtocol: "openrouter",
  supportsJsonObjectResponseFormat: false,
  suggestedModels: OPENROUTER_SUGGESTED_MODELS,

  resolveConfig(env: ProviderEnv, stored?: StoredProvider, isActive = false): ResolvedProviderConfig {
    const adminKey = stored?.apiKey.trim() || "";
    const envKey = env.OPENROUTER_API_KEY?.trim() || "";
    const apiKey = adminKey || envKey;
    const defaultAnalysisModel = stored?.defaultAnalysisModel || OPENROUTER_DEFAULT_MODEL;
    const defaultReasoningModel = stored?.defaultReasoningModel || defaultAnalysisModel;
    return {
      id: "openrouter",
      label: "OpenRouter",
      baseUrl: stored?.baseUrl || OPENROUTER_BASE_URL,
      apiKey,
      keyHint: apiKey.length > 4 ? apiKey.slice(-4) : "",
      keySource: adminKey ? "admin" : envKey ? "env" : "none",
      hasKey: apiKey.length > 0,
      defaultAnalysisModel,
      defaultReasoningModel,
      suggestedModels: OPENROUTER_SUGGESTED_MODELS,
      isActive,
      updatedAt: stored?.updatedAt ?? null,
    };
  },

  headers(env: ProviderEnv): Record<string, string> {
    return {
      ...(env.SPONTRA_PUBLIC_ORIGIN ? { "HTTP-Referer": env.SPONTRA_PUBLIC_ORIGIN } : {}),
      "X-Title": "Spontra Analysis",
    };
  },

  buildChatRequest(input: ChatRequestInput): ChatCompletionStreamBody {
    return {
      model: input.model,
      messages: input.messages,
      reasoning: { effort: input.effort ?? "none" },
      max_tokens: input.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
  },

  buildPiModel(
    modelId: string,
    config: ResolvedProviderConfig,
    options?: { piProviderId?: string; fixedThinkingLevel?: string; headers?: Record<string, string> },
  ): Model<"openai-completions"> {
    const catalog = openrouterCatalog().find((model) => model.id === modelId);
    const thinkingLevelMap = options?.fixedThinkingLevel
      ? fixedThinkingMap(options.fixedThinkingLevel)
      : (catalog?.thinkingLevelMap ?? reasoningMap(modelId));
    return {
      type: "chat",
      id: modelId,
      name: catalog?.name ?? modelId,
      api: "openai-completions",
      provider: options?.piProviderId ?? "openrouter",
      baseUrl: config.baseUrl,
      ...(options?.headers ? { headers: options.headers } : {}),
      reasoning: true,
      input: catalog?.input ?? ["text"],
      contextWindow: CONTEXT_WINDOW,
      maxTokens: SEC_MODEL_OUTPUT_TOKENS,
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
      },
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
      const keyRes = await fetcher(`${base}/key`, {
        headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      if (!keyRes.ok) {
        return {
          ok: false,
          provider: "openrouter",
          status: keyRes.status,
          message: `OpenRouter API 密钥无效或被拒绝（HTTP ${keyRes.status}）。`,
          modelChecked: model,
        };
      }
      const keyBody = await keyRes.json().catch(() => null) as {
        data?: { label?: unknown; limit?: unknown; limit_remaining?: unknown; is_free_tier?: unknown };
      } | null;
      const keyData = keyBody?.data;
      const keyLabel = typeof keyData?.label === "string" ? keyData.label : null;
      const limit = typeof keyData?.limit === "number" ? keyData.limit : null;
      const limitRemaining = typeof keyData?.limit_remaining === "number" ? keyData.limit_remaining : null;
      const isFreeTier = typeof keyData?.is_free_tier === "boolean" ? keyData.is_free_tier : null;

      let modelAvailable: boolean | null = null;
      let warning: string | null = null;
      if (model) {
        const modelsRes = await fetcher(`${base}/models`, {
          headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
          signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
        }).catch(() => null);
        if (modelsRes?.ok) {
          const modelsBody = await modelsRes.json().catch(() => null) as { data?: Array<{ id?: string }> } | null;
          const ids = new Set((modelsBody?.data ?? []).map((entry) => entry?.id).filter((id): id is string => typeof id === "string"));
          if (ids.size > 0) {
            modelAvailable = ids.has(model);
            if (!modelAvailable) {
              if (model.endsWith(":free") && ids.has(model.slice(0, -5))) {
                const paidSlug = model.slice(0, -5);
                warning = `OpenRouter 当前目录不含 ${model}（免费变体已下线），可用付费版本为 ${paidSlug}。`;
              } else {
                warning = `OpenRouter 当前目录中未找到模型 ${model}。`;
              }
            }
          }
        }
      }

      const quotaText = limitRemaining !== null && limit !== null
        ? `剩余额度 $${limitRemaining.toFixed(2)} / $${limit.toFixed(2)}`
        : limitRemaining !== null
          ? `剩余额度 $${limitRemaining.toFixed(2)}`
          : null;
      const message = [
        "OpenRouter API 密钥校验通过",
        quotaText,
        model && modelAvailable === true ? `模型 ${model} 可用` : null,
      ].filter(Boolean).join(" · ") + "。";

      return {
        ok: true,
        provider: "openrouter",
        status: keyRes.status,
        message,
        keyLabel,
        limit,
        limitRemaining,
        isFreeTier,
        modelChecked: model,
        modelAvailable,
        warning,
      };
    } catch (error) {
      return {
        ok: false,
        provider: "openrouter",
        message: `无法连接 OpenRouter：${error instanceof Error ? error.message.slice(0, 160) : "网络错误"}`,
        modelChecked: model,
      };
    }
  },
};
