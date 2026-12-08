import {
  AI_EFFORTS,
  type AiEffort,
  type AiEndpoint,
  type AiModelSettings,
  type AiProviderView,
  type AiToolModelRow,
  type LlmProviderId,
  type ProviderVerifyResult,
} from "./types/ai-models-admin.ts";
import { AI_TOOL_NAMES, AI_TOOLS, defaultModelFor, defaultReasoningFor } from "../../ai/config.ts";
import { listEndpoints } from "../../ai/pi/endpoints.ts";
import {
  LLM_PROVIDERS,
  LLM_PROVIDER_IDS,
  activateStoredProvider,
  isValidModelId,
  knownModelChoices,
  listStoredProviders,
  resolveProviders,
  saveStoredProvider,
} from "../../ai/providers/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

type Row = { tool: string; model: string | null; effort: string | null; updated_at: string };
const isEffort = (value: unknown): value is AiEffort => typeof value === "string" && (AI_EFFORTS as readonly string[]).includes(value);
const isProviderId = (value: unknown): value is LlmProviderId =>
  typeof value === "string" && (LLM_PROVIDER_IDS as readonly string[]).includes(value);

function publicEndpoint(row: { name: string; url: string; apiKey: string; thinkingLevel: AiEffort }, updatedAt: string): AiEndpoint {
  const hint = row.apiKey.length > 4 ? row.apiKey.slice(-4) : "";
  return { name: row.name, url: row.url, thinkingLevel: row.thinkingLevel, keyHint: hint, updatedAt };
}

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

/** Every AI tool, provider configuration, and custom endpoint read from D1 + env. */
export async function aiModelSettings(db: D1Database, env: AnalysisEnv): Promise<AiModelSettings> {
  const [rows, endpoints, storedProviders, stamps] = await Promise.all([
    db.prepare("SELECT tool, model, effort, updated_at FROM ai_tool_settings").bind().all<Row>().catch(() => null),
    listEndpoints(db),
    listStoredProviders(db),
    db.prepare("SELECT name, updated_at FROM ai_endpoints").all<{ name: string; updated_at: string }>().catch(() => null),
  ]);
  const envWithProviders: AnalysisEnv = {
    ...env,
    AI_ENDPOINTS: JSON.stringify(endpoints),
    AI_PROVIDERS: JSON.stringify(storedProviders),
  };
  const { activeProviderId, providers: resolvedMap } = resolveProviders(envWithProviders, storedProviders);
  const models = knownModelChoices(envWithProviders, endpoints, storedProviders);
  const names = new Set<string>(models);
  const stored = new Map((rows?.results ?? []).map((row) => [row.tool, row]));
  const tools: AiToolModelRow[] = AI_TOOL_NAMES.map((tool) => {
    const row = stored.get(tool);
    const validStored = Boolean(row?.model && (names.has(row.model) || (row.model.includes("/") && isValidModelId(row.model))));
    return {
      tool,
      label: AI_TOOLS[tool].label,
      defaultModel: defaultModelFor(envWithProviders, tool),
      defaultEffort: defaultReasoningFor(envWithProviders, tool),
      model: validStored ? row!.model! : null,
      effort: isEffort(row?.effort) ? row.effort : null,
      updatedAt: row?.updated_at ?? null,
    };
  });
  const updated = new Map((stamps?.results ?? []).map((row) => [row.name, row.updated_at]));
  const providers: AiProviderView[] = LLM_PROVIDER_IDS.map((id) => {
    const p = resolvedMap[id];
    return {
      id: p.id,
      label: p.label,
      baseUrl: p.baseUrl,
      hasKey: p.hasKey,
      keyHint: p.keyHint,
      keySource: p.keySource,
      defaultAnalysisModel: p.defaultAnalysisModel,
      defaultReasoningModel: p.defaultReasoningModel,
      suggestedModels: p.suggestedModels,
      isActive: p.isActive,
      updatedAt: p.updatedAt,
    };
  });
  return {
    activeProvider: activeProviderId,
    providers,
    tools,
    models,
    efforts: AI_EFFORTS,
    endpoints: endpoints.map((endpoint) => publicEndpoint(endpoint, updated.get(endpoint.name) ?? "")),
  };
}

/** Handles `/admin/ai/models*`, `/admin/ai/endpoints*`, and `/admin/ai/providers*`. */
export async function handleAiModelsAdminRequest(request: Request, env: AnalysisEnv, now = Date.now()): Promise<Response> {
  if (!(await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD, now))) return json({ error: "请登录管理后台。" }, 401);
  if (!env.DB) return json({ error: "数据服务尚未连接。" }, 503);
  const path = new URL(request.url).pathname;

  if (path === "/admin/ai/models" && request.method === "GET") return json(await aiModelSettings(env.DB, env));
  if (path === "/admin/ai/providers" && request.method === "POST") return saveProvider(request, env, now);
  if (path === "/admin/ai/providers/activate" && request.method === "POST") return activateProviderHandler(request, env, now);
  if (path === "/admin/ai/providers/verify" && request.method === "POST") return verifyProviderHandler(request, env);
  if (path === "/admin/ai/endpoints" && request.method === "POST") return saveEndpoint(request, env, now);

  const removed = /^\/admin\/ai\/endpoints\/(.+)$/.exec(path);
  if (removed && request.method === "DELETE") {
    const name = decodeURIComponent(removed[1]!);
    if (!isValidModelId(name)) return json({ error: "模型名称无效。" }, 400);
    await env.DB.prepare("DELETE FROM ai_endpoints WHERE name = ?").bind(name).run();
    return json(await aiModelSettings(env.DB, env));
  }

  const match = /^\/admin\/ai\/models\/([a-z-]{2,40})$/.exec(path);
  if (!match || request.method !== "POST") return json({ error: "Not found" }, 404);
  const tool = match[1]!;
  if (!(tool in AI_TOOLS)) return json({ error: "未知的功能。" }, 404);
  let body: { model?: unknown; effort?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  const [endpoints, providers] = await Promise.all([listEndpoints(env.DB), listStoredProviders(env.DB)]);
  const known = new Set<string>(knownModelChoices(env, endpoints, providers));
  const modelValid =
    body.model === null ||
    (typeof body.model === "string" && (known.has(body.model) || (body.model.includes("/") && isValidModelId(body.model))));
  if (!modelValid) return json({ error: "不支持的模型。" }, 400);
  if (body.effort !== null && !isEffort(body.effort)) return json({ error: "不支持的推理强度。" }, 400);
  if (body.model === null && body.effort === null) {
    await env.DB.prepare("DELETE FROM ai_tool_settings WHERE tool = ?").bind(tool).run();
  } else {
    await env.DB
      .prepare(
        `INSERT INTO ai_tool_settings (tool, model, effort, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (tool) DO UPDATE SET model = excluded.model, effort = excluded.effort, updated_at = excluded.updated_at`,
      )
      .bind(tool, body.model, body.effort, new Date(now).toISOString())
      .run();
  }
  return json(await aiModelSettings(env.DB, env));
}

async function saveProvider(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: {
    provider?: unknown;
    baseUrl?: unknown;
    apiKey?: unknown;
    clearApiKey?: unknown;
    defaultAnalysisModel?: unknown;
    defaultReasoningModel?: unknown;
    activate?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isProviderId(body.provider)) return json({ error: "不支持的模型供应商。" }, 400);
  const baseUrl = normalizeHttpUrl(body.baseUrl);
  if (!baseUrl) return json({ error: "API 地址需要是有效的 http 或 https URL。" }, 400);
  if (!isValidModelId(body.defaultAnalysisModel) || !isValidModelId(body.defaultReasoningModel)) {
    return json({ error: "默认模型名称格式无效。" }, 400);
  }
  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (rawKey && (rawKey.length < 8 || rawKey.length > 400)) {
    return json({ error: "API Key 长度不对（需 8–400 个字符）。" }, 400);
  }
  const storedList = await listStoredProviders(env.DB!);
  const existing = storedList.find((row) => row.providerId === body.provider);
  const clearKey = body.clearApiKey === true;
  const storedKey = clearKey ? "" : rawKey || existing?.apiKey || "";
  const adapter = LLM_PROVIDERS[body.provider];
  const envKey = env[adapter.envKeyName]?.trim() || "";
  const effectiveKey = storedKey || envKey;
  const activate = typeof body.activate === "boolean" ? body.activate : undefined;

  if (activate === true && !effectiveKey) {
    return json({ error: `激活 ${adapter.label} 前请先填写或配置 API Key。` }, 400);
  }

  await saveStoredProvider(env.DB!, {
    providerId: body.provider,
    baseUrl,
    apiKey: storedKey,
    defaultAnalysisModel: body.defaultAnalysisModel,
    defaultReasoningModel: body.defaultReasoningModel,
    ...(activate !== undefined ? { activate } : {}),
    updatedAt: new Date(now).toISOString(),
  });
  return json(await aiModelSettings(env.DB!, env));
}

async function activateProviderHandler(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: { provider?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isProviderId(body.provider)) return json({ error: "不支持的模型供应商。" }, 400);
  const storedList = await listStoredProviders(env.DB!);
  const resolved = resolveProviders(env, storedList).providers[body.provider];
  if (!resolved.hasKey) {
    return json({ error: `请先为 ${resolved.label} 配置 API Key，再切换为默认供应商。` }, 400);
  }
  await activateStoredProvider(env.DB!, resolved, new Date(now).toISOString());
  return json(await aiModelSettings(env.DB!, env));
}

async function verifyProviderHandler(request: Request, env: AnalysisEnv): Promise<Response> {
  let body: { provider?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isProviderId(body.provider)) return json({ error: "不支持的模型供应商。" }, 400);
  const storedList = await listStoredProviders(env.DB!);
  const resolved = resolveProviders(env, storedList).providers[body.provider];
  const baseUrl = normalizeHttpUrl(body.baseUrl) ?? resolved.baseUrl;
  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const apiKey = rawKey || resolved.apiKey;
  const model = isValidModelId(body.model) ? body.model : undefined;
  if (!apiKey) {
    return json({
      ok: false,
      provider: body.provider,
      message: `请先填写或保存 ${resolved.label} API Key。`,
      modelChecked: model ?? null,
    } satisfies ProviderVerifyResult);
  }
  const result = await LLM_PROVIDERS[body.provider].verifyCredentials({ baseUrl, apiKey, model });
  return json(result);
}

async function saveEndpoint(request: Request, env: AnalysisEnv, now: number): Promise<Response> {
  let body: { name?: unknown; url?: unknown; apiKey?: unknown; thinkingLevel?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "请求格式无效。" }, 400);
  }
  if (!isValidModelId(body.name)) return json({ error: "模型名称只能使用字母、数字、点、下划线、斜杠、冒号和短横线。" }, 400);
  if ((body as { remove?: unknown }).remove === true) {
    await env.DB!.prepare("DELETE FROM ai_endpoints WHERE name = ?").bind(body.name).run();
    return json(await aiModelSettings(env.DB!, env));
  }
  const base = normalizeHttpUrl(body.url);
  if (!base) return json({ error: "API 地址需要是有效的 http 或 https URL。" }, 400);
  if (!isEffort(body.thinkingLevel)) return json({ error: "不支持的推理强度。" }, 400);
  const existing = (await listEndpoints(env.DB!)).find((endpoint) => endpoint.name === body.name);
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey && !existing) return json({ error: "需要填写 API Key。" }, 400);
  if (apiKey && (apiKey.length < 8 || apiKey.length > 400)) return json({ error: "API Key 长度不对。" }, 400);
  await env.DB!
    .prepare(
      `INSERT INTO ai_endpoints (name, base_url, api_key, thinking_level, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET base_url = excluded.base_url, api_key = excluded.api_key, thinking_level = excluded.thinking_level, updated_at = excluded.updated_at`,
    )
    .bind(body.name, base, apiKey || existing!.apiKey, body.thinkingLevel, new Date(now).toISOString())
    .run();
  return json(await aiModelSettings(env.DB!, env));
}
