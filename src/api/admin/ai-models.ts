import {
  AI_EFFORTS,
  type AiEffort,
  type AiModelOption,
  type AiModelSettings,
  type AiPlatformModel,
  type AiProviderView,
  type AiToolModelRow,
  type ProviderVerifyResult,
} from "./types/ai-models-admin.ts";
import { AI_TOOL_NAMES, AI_TOOLS, defaultModelFor, defaultProviderFor, defaultReasoningFor, isUserAgentTool, toolRequiresVision, type AiTool } from "../../ai/config.ts";
import {
  DEEPSEEK_VISION_MODEL,
  OPENAI_USER_MODEL,
  activateStoredProvider,
  catalogReasoningProfile,
  catalogSupportsVision,
  clampEffortToSupported,
  deleteStoredProvider,
  discoverModelCapabilities,
  dismissStoredProvider,
  envFallbackKey,
  hasEnvOpenAiProvider,
  inferProtocolFromUrl,
  isOfficialOpenAiUrl,
  isValidModelId,
  isValidProviderId,
  knownModelChoices,
  listStoredProviders,
  normalizeProviderRouting,
  resolveProviders,
  saveStoredProvider,
  updateProviderCapabilities,
  type ResolvedProviderConfig,
} from "../../ai/providers/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

type Row = { tool: string; provider_id?: string | null; model: string | null; effort: string | null; updated_at: string };
const isEffort = (value: unknown): value is AiEffort => typeof value === "string" && (AI_EFFORTS as readonly string[]).includes(value);

function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function generateProviderId(name: string, existingIds: ReadonlySet<string>): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const base = ascii || "provider";
  if (!existingIds.has(base) && isValidProviderId(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base.slice(0, 40)}-${i}`;
    if (!existingIds.has(candidate) && isValidProviderId(candidate)) return candidate;
  }
  return `p-${crypto.randomUUID().slice(0, 12)}`;
}

async function readToolRows(db: D1Database): Promise<Row[]> {
  const rows = await db
    .prepare("SELECT tool, provider_id, model, effort, updated_at FROM ai_tool_settings")
    .bind()
    .all<Row>()
    .catch(() => null);
  return rows?.results ?? [];
}

async function ensureStoredSeeded(
  db: D1Database,
  env: AnalysisEnv,
  nowIso: string,
): Promise<ReturnType<typeof listStoredProviders> extends Promise<infer T> ? T : never> {
  const storedList = await listStoredProviders(db);
  const byId = new Set(storedList.map((row) => row.providerId));
  const { providers } = resolveProviders(env, storedList);
  let seeded = false;
  for (const def of providers) {
    if (byId.has(def.id)) continue;
    await saveStoredProvider(db, {
      providerId: def.id,
      name: def.name,
      baseUrl: def.baseUrl,
      apiKey: "",
      modelName: def.modelName,
      supportedEfforts: def.supportedEfforts,
      defaultEffort: def.defaultEffort,
      effortSource: def.effortSource,
      sortOrder: def.sortOrder,
      activate: storedList.length === 0 && def.isActive,
      updatedAt: nowIso,
    });
    seeded = true;
  }
  return seeded ? listStoredProviders(db) : storedList;
}

function visionOptionsForTool(
  resolvedList: readonly ResolvedProviderConfig[],
  modelOptions: readonly AiModelOption[],
): AiModelOption[] {
  const options: AiModelOption[] = modelOptions.filter((opt) => opt.supportsVision);
  for (const p of resolvedList) {
    if (p.protocol === "deepseek" && p.hasKey && p.modelName !== DEEPSEEK_VISION_MODEL) {
      const caps = catalogReasoningProfile(DEEPSEEK_VISION_MODEL, "deepseek");
      options.push({
        key: `${p.id}::${DEEPSEEK_VISION_MODEL}`,
        providerId: p.id,
        providerName: p.name,
        modelName: DEEPSEEK_VISION_MODEL,
        protocol: "deepseek",
        supportedEfforts: caps.supportedEfforts,
        defaultEffort: caps.defaultEffort,
        effortSource: caps.effortSource,
        isActiveProvider: false,
        supportsVision: true,
      });
    }
  }
  return options;
}

export async function aiModelSettings(db: D1Database, env: AnalysisEnv): Promise<AiModelSettings> {
  const [rows, storedProviders] = await Promise.all([
    readToolRows(db),
    listStoredProviders(db),
  ]);
  const envWithProviders: AnalysisEnv = {
    ...env,
    AI_PROVIDERS: JSON.stringify(storedProviders),
  };
  const { activeProviderId, providers: resolvedList } = resolveProviders(envWithProviders, storedProviders);
  const providerById = new Map(resolvedList.map((p) => [p.id, p]));
  const models = knownModelChoices(envWithProviders, storedProviders);
  const stored = new Map(rows.map((row) => [row.tool, row]));

  const providers: AiProviderView[] = resolvedList.map((p) => ({
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    hasKey: p.hasKey,
    keyHint: p.keyHint,
    keySource: p.keySource,
    modelName: p.modelName,
    supportedEfforts: p.supportedEfforts,
    defaultEffort: p.defaultEffort,
    effortSource: p.effortSource,
    ...(p.providerRouting ? { providerRouting: p.providerRouting } : {}),
    isActive: p.isActive,
    isBuiltInDefault: p.isBuiltInDefault,
    sortOrder: p.sortOrder,
    updatedAt: p.updatedAt,
  }));

  const modelOptions: AiModelOption[] = resolvedList.map((p) => ({
    key: `${p.id}::${p.modelName}`,
    providerId: p.id,
    providerName: p.name,
    modelName: p.modelName,
    protocol: p.protocol,
    supportedEfforts: p.supportedEfforts,
    defaultEffort: p.defaultEffort,
    effortSource: p.effortSource,
    isActiveProvider: p.isActive,
    supportsVision: catalogSupportsVision(p.modelName, p.protocol),
  }));
  const visionModelOptions = visionOptionsForTool(resolvedList, modelOptions);

  const tools: AiToolModelRow[] = AI_TOOL_NAMES.map((tool) => {
    const row = stored.get(tool);
    const requiresVision = toolRequiresVision(tool);
    const toolDefaultProvider = defaultProviderFor(envWithProviders, tool);
    const defaultModel = defaultModelFor(envWithProviders, tool);
    let allowedModelOptions = requiresVision ? visionModelOptions : undefined;
    if (isUserAgentTool(tool) && defaultModel === OPENAI_USER_MODEL && defaultModel !== toolDefaultProvider.modelName) {
      const provider = modelOptions.find(opt => opt.providerId === toolDefaultProvider.id)!;
      allowedModelOptions = [...modelOptions, {
        ...provider,
        key: `${provider.providerId}::${defaultModel}`,
        modelName: defaultModel,
        ...catalogReasoningProfile(defaultModel, provider.protocol),
        supportsVision: catalogSupportsVision(defaultModel, provider.protocol),
      }];
    }
    const chosenProvider = row?.provider_id ? providerById.get(row.provider_id) : undefined;
    const legacyMatchedProvider = !chosenProvider && row?.model
      ? (resolvedList.find((p) => p.modelName === row.model && p.isActive && (!requiresVision || catalogSupportsVision(p.modelName, p.protocol))) ??
        resolvedList.find((p) => p.modelName === row.model && (!requiresVision || catalogSupportsVision(p.modelName, p.protocol))) ??
        (requiresVision && row.model === DEEPSEEK_VISION_MODEL
          ? resolvedList.find((p) => p.protocol === "deepseek" && p.hasKey)
          : undefined))
      : undefined;
    const candidateProvider = chosenProvider ?? legacyMatchedProvider;
    const candidateModel = row?.model && candidateProvider && (
      (requiresVision && catalogSupportsVision(row.model, candidateProvider.protocol)) ||
      (isUserAgentTool(tool) && row.model === defaultModel && candidateProvider.id === toolDefaultProvider.id)
    ) ? row.model : candidateProvider?.modelName ?? null;
    const providerSupportsTool = Boolean(
      candidateProvider &&
      candidateModel &&
      (!requiresVision || catalogSupportsVision(candidateModel, candidateProvider.protocol)),
    );
    const matchedProvider = providerSupportsTool ? candidateProvider : undefined;

    const effectiveProviderId = matchedProvider ? matchedProvider.id : null;
    const effectiveModel = matchedProvider ? candidateModel : null;

    const targetProvider = matchedProvider ?? toolDefaultProvider;
    const resolvedActiveModel = effectiveModel ?? defaultModel;
    const candidateCaps = resolvedActiveModel !== targetProvider.modelName
      ? catalogReasoningProfile(resolvedActiveModel, targetProvider.protocol)
      : null;
    const supportedEfforts: AiEffort[] = candidateCaps?.supportedEfforts ?? targetProvider.supportedEfforts;

    const defaultEffort = defaultReasoningFor(envWithProviders, tool, resolvedActiveModel);
    const effectiveDefaultEffort = supportedEfforts.length
      ? (clampEffortToSupported(defaultEffort, supportedEfforts) ?? candidateCaps?.defaultEffort ?? targetProvider.defaultEffort ?? supportedEfforts[0] ?? null)
      : null;

    const storedEffort = isEffort(row?.effort) && supportedEfforts.includes(row.effort) ? row.effort : null;

    return {
      tool,
      label: AI_TOOLS[tool].label,
      defaultProviderId: toolDefaultProvider.id,
      defaultProviderName: toolDefaultProvider.name,
      defaultModel,
      defaultEffort,
      effectiveDefaultEffort,
      providerId: effectiveProviderId,
      providerName: matchedProvider?.name ?? null,
      model: effectiveModel,
      effort: storedEffort,
      supportedEfforts,
      requiresVision,
      ...(allowedModelOptions ? { allowedModelOptions } : {}),
      updatedAt: row?.updated_at ?? null,
    };
  });

  const platformModels: AiPlatformModel[] = [];

  return {
    activeProvider: activeProviderId,
    providers,
    modelOptions,
    tools,
    models,
    efforts: AI_EFFORTS,
    platformModels,
  };
}

export async function handleAiModelsAdminRequest(request: Request, env: AnalysisEnv, now = Date.now()): Promise<Response> {
  if (!(await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, now))) return json({ error: "请登录管理后台。" }, 401);
  if (!env.DB) return json({ error: "数据服务尚未连接。" }, 503);
  const path = new URL(request.url).pathname;

  if (path === "/admin/ai/models" && request.method === "GET") return json(await aiModelSettings(env.DB, env));
  if (path === "/admin/ai/providers" && request.method === "POST") return saveProvider(request, env, now);
  if (path === "/admin/ai/providers/activate" && request.method === "POST") return activateProviderHandler(request, env, now);
  if (path === "/admin/ai/providers/verify" && request.method === "POST") return verifyProviderHandler(request, env);
  if (path === "/admin/ai/providers/refresh" && request.method === "POST") return refreshProviderHandler(request, env, now);
  if (path === "/admin/ai/providers/delete" && request.method === "POST") return deleteProviderHandler(request, env, now);

  const match = /^\/admin\/ai\/models\/([a-z-]{2,40})$/.exec(path);
  if (!match || request.method !== "POST") return json({ error: "Not found" }, 404);
  const tool = match[1]!;
  if (!(tool in AI_TOOLS)) return json({ error: "未知的功能。" }, 404);

  let body: { providerId?: unknown; model?: unknown; effort?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }

  const storedProviders = await listStoredProviders(env.DB);
  const { providers } = resolveProviders(env, storedProviders);
  const envWithProviders: AnalysisEnv = {
    ...env,
    AI_PROVIDERS: JSON.stringify(storedProviders),
  };
  const toolDefault = defaultProviderFor(envWithProviders, tool as AiTool);
  const defaultModel = defaultModelFor(envWithProviders, tool as AiTool);
  const requiresVision = toolRequiresVision(tool as AiTool);
  // The same OpenAI provider can serve Luna and a separate review model.
  // Store a selection of the UserAgent default just like the Admin selector does.
  if (isUserAgentTool(tool as AiTool) && defaultModel === OPENAI_USER_MODEL &&
      body.model === defaultModel && (body.providerId == null || body.providerId === toolDefault.id)) {
    body = { ...body, providerId: null, model: null };
  }

  let selectedProviderId: string | null = null;
  let selectedModel: string | null = null;
  let supportedEfforts: readonly AiEffort[] = defaultModel === toolDefault.modelName
    ? toolDefault.supportedEfforts
    : catalogReasoningProfile(defaultModel, toolDefault.protocol).supportedEfforts;

  if (typeof body.providerId === "string" && body.providerId.trim()) {
    const provider = providers.find((p) => p.id === body.providerId);
    if (!provider) return json({ error: "所选模型供应商不存在或已被删除。" }, 400);
    if (requiresVision) {
      const requestedModel = typeof body.model === "string" &&
        (body.model === provider.modelName || (provider.protocol === "deepseek" && body.model === DEEPSEEK_VISION_MODEL))
        ? body.model
        : provider.modelName;
      if (!catalogSupportsVision(requestedModel, provider.protocol)) {
        return json({ error: `模型 ${requestedModel} 不支持图片视觉解析（DeepSeek 需使用 ${DEEPSEEK_VISION_MODEL}）。` }, 400);
      }
      if (!provider.hasKey) {
        return json({ error: `请先为 ${provider.name} 配置 API Key。` }, 400);
      }
      selectedProviderId = provider.id;
      selectedModel = requestedModel;
      supportedEfforts = requestedModel === provider.modelName
        ? provider.supportedEfforts
        : catalogReasoningProfile(requestedModel, provider.protocol).supportedEfforts;
    } else {
      selectedProviderId = provider.id;
      selectedModel = provider.modelName;
      supportedEfforts = provider.supportedEfforts;
    }
  } else if (body.model !== null && body.model !== undefined) {
    if (typeof body.model !== "string" || !isValidModelId(body.model)) {
      return json({ error: "不支持的模型。" }, 400);
    }
    const provider = providers.find((p) => p.modelName === body.model) ??
      (requiresVision && body.model === DEEPSEEK_VISION_MODEL
        ? providers.find((p) => p.protocol === "deepseek" && p.hasKey)
        : undefined);
    if (provider) {
      if (requiresVision && !catalogSupportsVision(body.model, provider.protocol)) {
        return json({ error: `模型 ${body.model} 不支持图片视觉解析（DeepSeek 需使用 ${DEEPSEEK_VISION_MODEL}）。` }, 400);
      }
      if (requiresVision && !provider.hasKey) {
        return json({ error: `请先为 ${provider.name} 配置 API Key。` }, 400);
      }
      selectedProviderId = provider.id;
      selectedModel = body.model;
      supportedEfforts = body.model === provider.modelName
        ? provider.supportedEfforts
        : catalogReasoningProfile(body.model, provider.protocol).supportedEfforts;
    } else {
      if (requiresVision && body.model === DEEPSEEK_VISION_MODEL) {
        return json({ error: "请先在上方为 DeepSeek 供应商配置有效的 API Key。" }, 400);
      }
      return json({ error: "请先在上方添加该供应商与模型。" }, 400);
    }
  }

  if (body.effort !== null && body.effort !== undefined) {
    if (!isEffort(body.effort)) return json({ error: "不支持的推理强度。" }, 400);
    if (!supportedEfforts.length) {
      return json({ error: "当前所选模型不支持调整推理强度。" }, 400);
    }
    if (!supportedEfforts.includes(body.effort)) {
      return json({ error: `当前模型仅支持：${supportedEfforts.join(" / ")}。` }, 400);
    }
  }

  const savedEffort = body.effort && isEffort(body.effort) ? body.effort : null;
  if (selectedProviderId === null && selectedModel === null && savedEffort === null) {
    await env.DB.prepare("DELETE FROM ai_tool_settings WHERE tool = ?").bind(tool).run();
  } else {
    await env.DB
      .prepare(
        `INSERT INTO ai_tool_settings (tool, provider_id, model, effort, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tool) DO UPDATE SET
           provider_id = excluded.provider_id,
           model = excluded.model,
           effort = excluded.effort,
           updated_at = excluded.updated_at`,
      )
      .bind(tool, selectedProviderId, selectedModel, savedEffort, new Date(now).toISOString())
      .run();
  }
  return json(await aiModelSettings(env.DB, env));
}

async function saveProvider(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: {
    provider?: unknown;
    name?: unknown;
    baseUrl?: unknown;
    apiKey?: unknown;
    clearApiKey?: unknown;
    modelName?: unknown;
    providerRouting?: unknown;
    activate?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }

  const nowIso = new Date(now).toISOString();
  const storedList = await ensureStoredSeeded(env.DB!, env, nowIso);
  const existingIds = new Set(storedList.map((row) => row.providerId));

  const requestedId = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : null;
  if (requestedId && !isValidProviderId(requestedId)) {
    return json({ error: "供应商 ID 格式无效。" }, 400);
  }
  const existing = requestedId ? storedList.find((row) => row.providerId === requestedId) : undefined;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 48) {
    return json({ error: "供应商名称长度需为 1–48 个字符。" }, 400);
  }
  const baseUrl = normalizeHttpUrl(body.baseUrl);
  if (!baseUrl) {
    return json({ error: "Base URL 需要是有效的 http 或 https 地址。" }, 400);
  }
  if (!isValidModelId(body.modelName)) {
    return json({ error: "Model Name 格式无效。" }, 400);
  }
  const modelName = body.modelName.trim();

  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (rawKey && (rawKey.length < 8 || rawKey.length > 400)) {
    return json({ error: "API Key 长度不对（需 8–400 个字符）。" }, 400);
  }

  const clearKey = body.clearApiKey === true;
  const storedKey = clearKey ? "" : rawKey || existing?.apiKey || "";
  const protocol = inferProtocolFromUrl(baseUrl);
  const providerRouting = protocol === "openrouter"
    ? (body.providerRouting === undefined ? (existing?.providerRouting ?? null) : normalizeProviderRouting(body.providerRouting))
    : null;
  const envKey = envFallbackKey(env, protocol, baseUrl);
  const effectiveKey = storedKey || envKey;

  if (!existing && !effectiveKey) {
    return json({ error: "请填写该供应商的 API Key。" }, 400);
  }
  const activate = typeof body.activate === "boolean" ? body.activate : undefined;
  if (activate === true && !effectiveKey) {
    return json({ error: `激活 ${name} 前请先填写或配置 API Key。` }, 400);
  }

  const capabilities = effectiveKey
    ? await discoverModelCapabilities({ baseUrl, apiKey: effectiveKey, modelName, providerId: existing?.providerId })
    : (() => {
        const caps = catalogReasoningProfile(modelName, protocol);
        return { ...caps, ok: false };
      })();

  const providerId = existing?.providerId ?? requestedId ?? generateProviderId(name, existingIds);
  const sortOrder = existing?.sortOrder ?? storedList.reduce((max, item) => Math.max(max, item.sortOrder + 1), 0);

  await saveStoredProvider(env.DB!, {
    providerId,
    name,
    baseUrl,
    apiKey: storedKey,
    modelName,
    supportedEfforts: capabilities.supportedEfforts,
    defaultEffort: capabilities.defaultEffort,
    effortSource: capabilities.effortSource,
    providerRouting,
    sortOrder,
    ...(activate !== undefined ? { activate } : {}),
    updatedAt: nowIso,
  });

  if (existing) {
    const toolRows = await readToolRows(env.DB!);
    for (const row of toolRows) {
      if (row.provider_id !== providerId) continue;
      if (row.tool in AI_TOOLS && toolRequiresVision(row.tool as AiTool)) {
        if (catalogSupportsVision(modelName, protocol)) {
          const effortSql = row.effort && !capabilities.supportedEfforts.includes(row.effort as AiEffort) ? ", effort = NULL" : "";
          await env.DB!
            .prepare(`UPDATE ai_tool_settings SET model = ?${effortSql}, updated_at = ? WHERE tool = ?`)
            .bind(modelName, nowIso, row.tool)
            .run()
            .catch(() => null);
        } else if (protocol === "deepseek") {
          const flashEfforts = catalogReasoningProfile(DEEPSEEK_VISION_MODEL, "deepseek").supportedEfforts;
          const effortSql = row.effort && !flashEfforts.includes(row.effort as AiEffort) ? ", effort = NULL" : "";
          await env.DB!
            .prepare(`UPDATE ai_tool_settings SET model = ?${effortSql}, updated_at = ? WHERE tool = ?`)
            .bind(DEEPSEEK_VISION_MODEL, nowIso, row.tool)
            .run()
            .catch(() => null);
        } else {
          await env.DB!.prepare("DELETE FROM ai_tool_settings WHERE tool = ?").bind(row.tool).run().catch(() => null);
        }
        continue;
      }
      const effortSql = row.effort && !capabilities.supportedEfforts.includes(row.effort as AiEffort) ? ", effort = NULL" : "";
      await env.DB!
        .prepare(`UPDATE ai_tool_settings SET model = ?${effortSql}, updated_at = ? WHERE tool = ?`)
        .bind(modelName, nowIso, row.tool)
        .run()
        .catch(() => null);
    }
  }

  return json(await aiModelSettings(env.DB!, env));
}

async function activateProviderHandler(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: { provider?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isValidProviderId(body.provider)) return json({ error: "无效的供应商标识。" }, 400);
  const nowIso = new Date(now).toISOString();
  const storedList = await ensureStoredSeeded(env.DB!, env, nowIso);
  const resolved = resolveProviders(env, storedList).providers.find((p) => p.id === body.provider);
  if (!resolved) return json({ error: "未找到指定的模型供应商。" }, 404);
  if (!resolved.hasKey) {
    return json({ error: `请先为 ${resolved.name} 配置 API Key，再设为默认供应商。` }, 400);
  }
  await activateStoredProvider(env.DB!, resolved.id, nowIso);
  return json(await aiModelSettings(env.DB!, env));
}

async function verifyProviderHandler(request: Request, env: AnalysisEnv): Promise<Response> {
  let body: { provider?: unknown; baseUrl?: unknown; apiKey?: unknown; modelName?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  const storedList = await listStoredProviders(env.DB!);
  const resolved = typeof body.provider === "string"
    ? resolveProviders(env, storedList).providers.find((p) => p.id === body.provider)
    : undefined;

  const baseUrl = normalizeHttpUrl(body.baseUrl) ?? resolved?.baseUrl;
  if (!baseUrl) return json({ error: "请先填写有效的 Base URL。" }, 400);
  const protocol = inferProtocolFromUrl(baseUrl);
  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const apiKey = rawKey || resolved?.apiKey || envFallbackKey(env, protocol, baseUrl);
  const modelName = isValidModelId(body.modelName) ? body.modelName.trim() : (resolved?.modelName ?? "");
  const fallback = modelName
    ? catalogReasoningProfile(modelName, protocol)
    : { supportedEfforts: [] as AiEffort[], defaultEffort: null, effortSource: "none" as const };

  if (!apiKey) {
    return json({
      ok: false,
      provider: resolved?.id ?? protocol,
      protocol,
      message: "请先填写 API Key 再验证与拉取推理等级。",
      modelChecked: modelName || null,
      ...fallback,
    } satisfies ProviderVerifyResult);
  }

  return json(
    await discoverModelCapabilities({
      baseUrl,
      apiKey,
      modelName,
      providerId: resolved?.id,
    }),
  );
}

async function refreshProviderHandler(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: { provider?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isValidProviderId(body.provider)) return json({ error: "无效的供应商标识。" }, 400);
  const nowIso = new Date(now).toISOString();
  const storedList = await ensureStoredSeeded(env.DB!, env, nowIso);
  const resolved = resolveProviders(env, storedList).providers.find((p) => p.id === body.provider);
  if (!resolved) return json({ error: "未找到指定的模型供应商。" }, 404);
  if (!resolved.hasKey) {
    return json({ error: `请先为 ${resolved.name} 配置 API Key 再刷新推理等级。` }, 400);
  }

  const result = await discoverModelCapabilities({
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    modelName: resolved.modelName,
    providerId: resolved.id,
  });
  if (!result.ok) {
    return json({ error: result.message }, 400);
  }

  await updateProviderCapabilities(env.DB!, resolved.id, {
    supportedEfforts: result.supportedEfforts,
    defaultEffort: result.defaultEffort,
    effortSource: result.effortSource,
  }, nowIso);
  return json(await aiModelSettings(env.DB!, env));
}

async function deleteProviderHandler(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: { provider?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isValidProviderId(body.provider)) return json({ error: "无效的供应商标识。" }, 400);
  const nowIso = new Date(now).toISOString();
  const storedList = await ensureStoredSeeded(env.DB!, env, nowIso);
  const enabledList = storedList.filter((row) => row.enabled !== false);
  const target = enabledList.find((row) => row.providerId === body.provider);
  if (!target) return json({ error: "未找到要删除的供应商。" }, 404);
  if (enabledList.length <= 1) {
    return json({ error: "至少需要保留 1 个底层模型供应商。" }, 400);
  }
  const remaining = enabledList.filter((row) => row.providerId !== body.provider);
  const promoteId = target.isActive ? (remaining[0]?.providerId ?? null) : null;
  if ((target.providerId === "openai" || isOfficialOpenAiUrl(target.baseUrl)) && hasEnvOpenAiProvider(env)) {
    await dismissStoredProvider(env.DB!, {
      providerId: target.providerId,
      name: target.name,
      baseUrl: target.baseUrl,
      modelName: target.modelName,
      supportedEfforts: target.supportedEfforts,
      defaultEffort: target.defaultEffort,
      effortSource: target.effortSource,
      sortOrder: target.sortOrder,
      promoteId,
      updatedAt: nowIso,
    });
  } else {
    await deleteStoredProvider(env.DB!, body.provider, promoteId, nowIso);
  }
  return json(await aiModelSettings(env.DB!, env));
}
