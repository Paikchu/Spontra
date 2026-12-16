import type { Model, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { antLingProvider } from "@earendil-works/pi-ai/providers/ant-ling";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { AI_EFFORTS, type AiEffort } from "../models.ts";
import {
  clampEffortToSupported,
  DEEPSEEK_VISION_MODEL,
  normalizeEfforts,
  type ModelReasoningCapabilities,
  type ProviderProtocol,
  type ProviderVerifyResult,
} from "./types.ts";

const VERIFY_TIMEOUT_MS = 15_000;
const FALLBACK_EFFORTS: readonly AiEffort[] = ["low", "medium", "high"];
const OPENROUTER_HYBRID_EFFORTS: readonly AiEffort[] = ["off", "low", "medium", "high"];
const OPENROUTER_MANDATORY_EFFORTS: readonly AiEffort[] = ["low", "medium", "high"];

type CatalogEntry = {
  id: string;
  reasoning: boolean;
  supportsImage: boolean;
  contextWindow?: number;
  map?: ThinkingLevelMap;
};

let catalogCache: CatalogEntry[] | undefined;

function catalogEntries(): CatalogEntry[] {
  if (catalogCache) return catalogCache;
  const openrouterModels = openrouterProvider()
    .getModels()
    .filter((model): model is Model<"openai-completions"> => model.api === "openai-completions");
  const all = [
    ...deepseekProvider().getModels(),
    ...openaiProvider().getModels(),
    ...antLingProvider().getModels(),
    ...anthropicProvider().getModels(),
    ...googleProvider().getModels(),
    ...openrouterModels,
  ];
  catalogCache = all.map((model) => ({
    id: model.id,
    reasoning: Boolean(model.reasoning),
    supportsImage: Array.isArray(model.input) && model.input.includes("image"),
    ...(typeof model.contextWindow === "number" && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
    ...(model.thinkingLevelMap ? { map: model.thinkingLevelMap } : {}),
  }));
  return catalogCache;
}

export function inferProtocolFromUrl(url: string): ProviderProtocol {
  const lower = url.toLowerCase();
  if (lower.includes("openrouter.ai")) return "openrouter";
  if (lower.includes("deepseek.com")) return "deepseek";
  return "openai";
}

function findCatalogEntry(modelId: string, exactOnly = false): CatalogEntry | undefined {
  const rows = catalogEntries();
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return undefined;

  const exact = rows.find((row) => row.id.toLowerCase() === normalized);
  if (exact) return exact;

  const stripped = normalized.includes("/") ? normalized.slice(normalized.indexOf("/") + 1) : normalized;
  const byBareName = rows.find((row) => {
    const rowLower = row.id.toLowerCase();
    const rowBare = rowLower.includes("/") ? rowLower.slice(rowLower.indexOf("/") + 1) : rowLower;
    return rowBare === stripped || rowLower.endsWith(`/${stripped}`);
  });
  if (byBareName) return byBareName;
  if (exactOnly) return undefined;

  const dashIdx = stripped.indexOf("-");
  const family = dashIdx > 0 ? stripped.slice(0, dashIdx) : "";
  if (!family) return undefined;

  let best: CatalogEntry | undefined;
  let bestLen = family.length;
  for (const row of rows) {
    const rowLower = row.id.toLowerCase();
    const rowBare = rowLower.includes("/") ? rowLower.slice(rowLower.indexOf("/") + 1) : rowLower;
    if (!rowBare.startsWith(`${family}-`)) continue;
    let common = 0;
    const end = Math.min(rowBare.length, stripped.length);
    while (common < end && rowBare[common] === stripped[common]) common++;
    if (common > bestLen && row.map) {
      best = row;
      bestLen = common;
    }
  }
  return best ?? rows.find((row) => row.id.toLowerCase().includes(family) && Boolean(row.map));
}

function effortsFromThinkingMap(map: ThinkingLevelMap): AiEffort[] {
  return AI_EFFORTS.filter((level) => {
    const wire = map[level];
    return typeof wire === "string" && wire.length > 0;
  });
}

function pickDefaultEffort(supported: readonly AiEffort[], preferred?: AiEffort | null): AiEffort | null {
  if (!supported.length) return null;
  if (preferred && supported.includes(preferred)) return preferred;
  return clampEffortToSupported("high", supported) ?? supported[0] ?? null;
}

/** Returns the bundled Pi SDK thinking-level map for a model id (exact or closest family match). */
export function catalogThinkingMap(modelId: string): ThinkingLevelMap | undefined {
  return findCatalogEntry(modelId, false)?.map;
}

/** Returns the bundled Pi SDK context window size for an exact model id when known. */
export function catalogContextWindow(modelId: string): number | undefined {
  return findCatalogEntry(modelId, true)?.contextWindow;
}

/** Returns whether a model supports image/vision inputs based on bundled Pi catalogs and provider rules. */
export function catalogSupportsVision(modelId: string, protocol?: ProviderProtocol): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  const exact = findCatalogEntry(modelId, true);
  if (exact) return exact.supportsImage;
  if (normalized.includes("v4.1-flash") || normalized === DEEPSEEK_VISION_MODEL || normalized.includes("deepseek-flash") || normalized.includes("vision")) {
    return true;
  }
  if (protocol === "deepseek" || (protocol !== "openrouter" && normalized.startsWith("deepseek"))) {
    return false;
  }
  const fuzzy = findCatalogEntry(modelId, false);
  if (fuzzy) return fuzzy.supportsImage;
  return true;
}

/** Looks up a model's reasoning efforts in the bundled Pi catalogs, falling back safely if unknown. */
export function catalogReasoningProfile(modelId: string, protocol: ProviderProtocol = "openai"): ModelReasoningCapabilities {
  const entry = findCatalogEntry(modelId);
  if (entry) {
    if (!entry.reasoning) {
      return { supportedEfforts: [], defaultEffort: null, effortSource: "catalog" };
    }
    if (entry.map) {
      const supported = effortsFromThinkingMap(entry.map);
      if (supported.length > 0) {
        return {
          supportedEfforts: supported,
          defaultEffort: pickDefaultEffort(supported, "high"),
          effortSource: "catalog",
        };
      }
      return { supportedEfforts: [], defaultEffort: null, effortSource: "catalog" };
    }
    const base: AiEffort[] = protocol === "openrouter" ? [...OPENROUTER_HYBRID_EFFORTS] : [...FALLBACK_EFFORTS];
    return { supportedEfforts: base, defaultEffort: pickDefaultEffort(base, "medium"), effortSource: "inferred" };
  }

  const lower = modelId.trim().toLowerCase();
  if (protocol === "deepseek") {
    const ds = [...findCatalogEntry("deepseek-flash")?.map ? effortsFromThinkingMap(findCatalogEntry("deepseek-flash")!.map!) : ["low", "high", "max"]] as AiEffort[];
    return { supportedEfforts: ds, defaultEffort: pickDefaultEffort(ds, "high"), effortSource: "catalog" };
  }
  if (lower.includes("deepseek-chat") && !lower.includes("v3.1") && !lower.includes("v3.2")) {
    return { supportedEfforts: [], defaultEffort: null, effortSource: "inferred" };
  }
  const base: AiEffort[] = protocol === "openrouter" ? [...OPENROUTER_HYBRID_EFFORTS] : [...FALLBACK_EFFORTS];
  return {
    supportedEfforts: base,
    defaultEffort: pickDefaultEffort(base, protocol === "openrouter" ? "medium" : "high"),
    effortSource: "inferred",
  };
}

/** Builds a Pi `ThinkingLevelMap` strictly restricted to the model's supported efforts. */
export function thinkingLevelMapFromEfforts(supportedEfforts: readonly AiEffort[]): ThinkingLevelMap {
  const supported = new Set(supportedEfforts);
  return {
    off: supported.has("off") ? "none" : null,
    minimal: supported.has("minimal") ? "minimal" : null,
    low: supported.has("low") ? "low" : null,
    medium: supported.has("medium") ? "medium" : null,
    high: supported.has("high") ? "high" : null,
    xhigh: supported.has("xhigh") ? "xhigh" : null,
    max: supported.has("max") ? "max" : null,
  };
}

type RemoteModelEntry = {
  id?: string;
  supported_parameters?: unknown;
  reasoning?: {
    mandatory?: unknown;
    default_enabled?: unknown;
    supported_efforts?: unknown;
    default_effort?: unknown;
  } | null;
};

function capabilitiesFromRemoteModel(entry: RemoteModelEntry, modelName: string, protocol: ProviderProtocol): ModelReasoningCapabilities {
  const rawSupported = Array.isArray(entry.reasoning?.supported_efforts)
    ? normalizeEfforts(entry.reasoning.supported_efforts)
    : [];
  const preferredDefault = normalizeEfforts([entry.reasoning?.default_effort])[0] ?? null;

  if (rawSupported.length > 0) {
    return {
      supportedEfforts: rawSupported,
      defaultEffort: pickDefaultEffort(rawSupported, preferredDefault ?? "high"),
      effortSource: "api",
    };
  }

  if (Array.isArray(entry.supported_parameters)) {
    const params = new Set(entry.supported_parameters.filter((p): p is string => typeof p === "string"));
    const supportsReasoning =
      params.has("reasoning") ||
      params.has("reasoning_effort") ||
      params.has("include_reasoning") ||
      Boolean(entry.reasoning);

    if (!supportsReasoning) {
      return { supportedEfforts: [], defaultEffort: null, effortSource: "api" };
    }

    const catalogExact = findCatalogEntry(modelName, true);
    if (catalogExact?.map) {
      const fromMap = effortsFromThinkingMap(catalogExact.map);
      if (fromMap.length > 0) {
        return {
          supportedEfforts: fromMap,
          defaultEffort: pickDefaultEffort(fromMap, preferredDefault ?? "high"),
          effortSource: "api",
        };
      }
    }

    const mandatory = entry.reasoning?.mandatory === true;
    const supported: AiEffort[] = mandatory ? [...OPENROUTER_MANDATORY_EFFORTS] : [...OPENROUTER_HYBRID_EFFORTS];
    return {
      supportedEfforts: supported,
      defaultEffort: pickDefaultEffort(supported, preferredDefault ?? "medium"),
      effortSource: "api",
    };
  }

  return catalogReasoningProfile(modelName, protocol);
}

function formatEffortsSummary(caps: ModelReasoningCapabilities): string {
  if (!caps.supportedEfforts.length) return "该模型不支持调整推理强度";
  return `推理等级：${caps.supportedEfforts.join(" / ")}`;
}

/** Verifies API credentials against the target endpoint and fetches supported reasoning levels for `modelName`. */
export async function discoverModelCapabilities(
  input: { baseUrl: string; apiKey: string; modelName: string; providerId?: string },
  fetcher: typeof fetch = fetch,
): Promise<ProviderVerifyResult> {
  const base = input.baseUrl.replace(/\/+$/, "");
  const modelName = input.modelName.trim();
  const protocol = inferProtocolFromUrl(base);
  const providerId = input.providerId || protocol;
  const fallback = modelName
    ? catalogReasoningProfile(modelName, protocol)
    : { supportedEfforts: [] as AiEffort[], defaultEffort: null, effortSource: "none" as const };

  try {
    let keyLabel: string | null = null;
    let limit: number | null = null;
    let limitRemaining: number | null = null;
    let isFreeTier: boolean | null = null;

    if (protocol === "openrouter") {
      const keyRes = await fetcher(`${base}/key`, {
        headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      if (!keyRes.ok) {
        return {
          ok: false,
          provider: providerId,
          protocol,
          status: keyRes.status,
          message: `OpenRouter API 密钥无效或被拒绝（HTTP ${keyRes.status}）。`,
          modelChecked: modelName || null,
          ...fallback,
        };
      }
      const keyBody = await keyRes.json().catch(() => null) as {
        data?: { label?: unknown; limit?: unknown; limit_remaining?: unknown; is_free_tier?: unknown };
      } | null;
      const keyData = keyBody?.data;
      keyLabel = typeof keyData?.label === "string" ? keyData.label : null;
      limit = typeof keyData?.limit === "number" ? keyData.limit : null;
      limitRemaining = typeof keyData?.limit_remaining === "number" ? keyData.limit_remaining : null;
      isFreeTier = typeof keyData?.is_free_tier === "boolean" ? keyData.is_free_tier : null;
    }

    const modelsRes = await fetcher(`${base}/models`, {
      headers: { accept: "application/json", authorization: `Bearer ${input.apiKey}` },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });

    if (!modelsRes.ok) {
      if (protocol !== "openrouter" || modelsRes.status === 401 || modelsRes.status === 403) {
        return {
          ok: false,
          provider: providerId,
          protocol,
          status: modelsRes.status,
          message: `API 连接或鉴权失败（HTTP ${modelsRes.status}）。`,
          keyLabel,
          limit,
          limitRemaining,
          isFreeTier,
          modelChecked: modelName || null,
          ...fallback,
        };
      }
    }

    let modelAvailable: boolean | null = null;
    let warning: string | null = null;
    let resolved = fallback;

    if (modelsRes.ok) {
      const body = await modelsRes.json().catch(() => null) as { data?: RemoteModelEntry[] } | null;
      const rows = Array.isArray(body?.data) ? body.data : [];
      if (modelName && rows.length > 0) {
        const byId = new Map(
          rows.flatMap((entry) => (typeof entry?.id === "string" ? [[entry.id, entry] as const] : [])),
        );
        const exact = byId.get(modelName);
        modelAvailable = Boolean(exact);
        if (exact) {
          resolved = capabilitiesFromRemoteModel(exact, modelName, protocol);
        } else if (modelName.endsWith(":free") && byId.has(modelName.slice(0, -5))) {
          const paidId = modelName.slice(0, -5);
          warning = `接口当前目录不含 ${modelName}（免费变体已下线），可用付费版本为 ${paidId}。`;
          resolved = capabilitiesFromRemoteModel(byId.get(paidId)!, paidId, protocol);
        } else {
          warning = `模型 ${modelName} 未出现在 ${base}/models 列表中（将沿用${resolved.effortSource === "catalog" ? "内置模型目录" : "默认"}推理等级）。`;
        }
      }
    }

    const quotaNote = limitRemaining !== null && limit !== null
      ? ` · 剩余额度 $${limitRemaining.toFixed(2)} / $${limit.toFixed(2)}`
      : isFreeTier
        ? " · Free Tier"
        : "";
    const modelNote = modelName
      ? modelAvailable === false
        ? ` · 未在远程列表中找到模型 ${modelName}`
        : ` · ${formatEffortsSummary(resolved)}`
      : "";

    return {
      ok: true,
      provider: providerId,
      protocol,
      status: modelsRes.ok ? modelsRes.status : 200,
      message: `API 连接验证通过${quotaNote}${modelNote}。`,
      keyLabel,
      limit,
      limitRemaining,
      isFreeTier,
      modelChecked: modelName || null,
      modelAvailable,
      ...resolved,
      warning,
    };
  } catch (error) {
    return {
      ok: false,
      provider: providerId,
      protocol,
      message: `无法连接供应商接口：${error instanceof Error ? error.message : "网络异常"}`,
      modelChecked: modelName || null,
      ...fallback,
    };
  }
}
