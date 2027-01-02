import type { AiEffort } from "../models.ts";
import {
  isValidProviderId,
  normalizeEfforts,
  normalizeProviderRouting,
  type EffortSource,
  type OpenRouterProviderRouting,
  type StoredProvider,
} from "./types.ts";

type ProviderRowNext = {
  provider_id: string;
  display_name?: string | null;
  base_url: string;
  api_key: string;
  default_analysis_model: string;
  default_reasoning_model: string;
  supported_efforts?: string | null;
  default_effort?: string | null;
  effort_source?: string | null;
  provider_routing?: string | null;
  is_active: number;
  enabled?: number | null;
  sort_order?: number | null;
  updated_at: string;
};

const VALID_SOURCES = new Set<EffortSource>(["api", "catalog", "inferred", "none"]);

function parseEffortsJson(raw?: string | null): AiEffort[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? normalizeEfforts(parsed) : [];
  } catch {
    return [];
  }
}

function normalizeEffortSource(raw?: string | null): EffortSource {
  return raw && VALID_SOURCES.has(raw as EffortSource) ? (raw as EffortSource) : "catalog";
}

function normalizeStoredProvider(input: {
  providerId: string;
  name?: string | null;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  defaultReasoningModel?: string | null;
  supportedEfforts: AiEffort[];
  defaultEffort: AiEffort | null;
  effortSource?: string | null;
  providerRouting?: OpenRouterProviderRouting | null;
  isActive: boolean;
  enabled: boolean;
  sortOrder: number;
  updatedAt?: string | null;
}): StoredProvider {
  const defaultName = input.providerId === "deepseek" ? "DeepSeek" : input.providerId === "openrouter" ? "OpenRouter" : input.providerId;
  return {
    providerId: input.providerId,
    name: input.name?.trim() || defaultName,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    modelName: input.modelName,
    defaultAnalysisModel: input.modelName,
    defaultReasoningModel: input.defaultReasoningModel || input.modelName,
    supportedEfforts: input.supportedEfforts,
    defaultEffort: input.defaultEffort,
    effortSource: normalizeEffortSource(input.effortSource),
    ...(input.providerRouting ? { providerRouting: input.providerRouting } : {}),
    isActive: input.isActive,
    enabled: input.enabled,
    sortOrder: input.sortOrder,
    updatedAt: input.updatedAt || "",
  };
}

function rowToStoredProvider(row: ProviderRowNext, index: number): StoredProvider | null {
  if (!isValidProviderId(row.provider_id)) return null;
  return normalizeStoredProvider({
    providerId: row.provider_id,
    name: row.display_name,
    baseUrl: row.base_url,
    apiKey: row.api_key,
    modelName: row.default_analysis_model || row.default_reasoning_model,
    defaultReasoningModel: row.default_reasoning_model,
    supportedEfforts: parseEffortsJson(row.supported_efforts),
    defaultEffort: normalizeEfforts([row.default_effort])[0] ?? null,
    effortSource: row.effort_source,
    providerRouting: normalizeProviderRouting(row.provider_routing),
    isActive: Boolean(row.is_active),
    enabled: row.enabled === undefined || row.enabled === null ? true : row.enabled !== 0,
    sortOrder: typeof row.sort_order === "number" ? row.sort_order : index,
    updatedAt: row.updated_at,
  });
}

export const LIST_STORED_PROVIDERS_SQL = `SELECT provider_id, display_name, base_url, api_key, default_analysis_model, default_reasoning_model,
              supported_efforts, default_effort, effort_source, provider_routing, is_active, enabled, sort_order, updated_at
       FROM ai_providers
       ORDER BY sort_order ASC, updated_at ASC, provider_id ASC`;

export function parseStoredProviderRows(rows: readonly Record<string, unknown>[] | null | undefined): StoredProvider[] {
  return (rows ?? []).flatMap((row, idx) => {
    const parsed = rowToStoredProvider(row as ProviderRowNext, idx);
    return parsed ? [parsed] : [];
  });
}

export async function listStoredProviders(db: D1Database): Promise<StoredProvider[]> {
  const rows = await db
    .prepare(LIST_STORED_PROVIDERS_SQL)
    .all<ProviderRowNext>()
    .catch(() => null);

  return parseStoredProviderRows(rows?.results);
}

export function readStoredProviders(env: { AI_PROVIDERS?: string }): StoredProvider[] {
  if (!env.AI_PROVIDERS) return [];
  try {
    const rows = JSON.parse(env.AI_PROVIDERS) as StoredProvider[];
    return Array.isArray(rows)
      ? rows.filter(
          (row) =>
            row &&
            isValidProviderId(row.providerId) &&
            typeof row.baseUrl === "string" &&
            typeof row.apiKey === "string" &&
            typeof (row.modelName ?? row.defaultAnalysisModel) === "string",
        ).map((row, idx) =>
          normalizeStoredProvider({
            providerId: row.providerId,
            name: row.name,
            baseUrl: row.baseUrl,
            apiKey: row.apiKey,
            modelName: row.modelName || row.defaultAnalysisModel || row.defaultReasoningModel,
            defaultReasoningModel: row.defaultReasoningModel,
            supportedEfforts: Array.isArray(row.supportedEfforts) ? normalizeEfforts(row.supportedEfforts) : [],
            defaultEffort: row.defaultEffort ? (normalizeEfforts([row.defaultEffort])[0] ?? null) : null,
            effortSource: row.effortSource,
            providerRouting: normalizeProviderRouting(row.providerRouting),
            isActive: Boolean(row.isActive),
            enabled: row.enabled !== false,
            sortOrder: typeof row.sortOrder === "number" ? row.sortOrder : idx,
            updatedAt: row.updatedAt,
          }),
        )
      : [];
  } catch {
    return [];
  }
}

export async function saveStoredProvider(
  db: D1Database,
  input: {
    providerId: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    modelName: string;
    supportedEfforts: readonly AiEffort[];
    defaultEffort: AiEffort | null;
    effortSource: EffortSource;
    providerRouting?: OpenRouterProviderRouting | null;
    sortOrder?: number;
    activate?: boolean;
    updatedAt: string;
  },
): Promise<void> {
  const sortOrder = input.sortOrder ?? 0;
  const effortsJson = JSON.stringify(normalizeEfforts(input.supportedEfforts));
  const routingJson = input.providerRouting ? JSON.stringify(input.providerRouting) : null;
  const upsert = db
    .prepare(
      `INSERT INTO ai_providers (
         provider_id, display_name, base_url, api_key,
         default_analysis_model, default_reasoning_model,
         supported_efforts, default_effort, effort_source,
         provider_routing, is_active, enabled, sort_order, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (provider_id) DO UPDATE SET
         display_name = excluded.display_name,
         base_url = excluded.base_url,
         api_key = excluded.api_key,
         default_analysis_model = excluded.default_analysis_model,
         default_reasoning_model = excluded.default_reasoning_model,
         supported_efforts = excluded.supported_efforts,
         default_effort = excluded.default_effort,
         effort_source = excluded.effort_source,
         provider_routing = excluded.provider_routing,
         is_active = ${input.activate === undefined ? "ai_providers.is_active" : "excluded.is_active"},
         enabled = 1,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.providerId,
      input.name,
      input.baseUrl,
      input.apiKey,
      input.modelName,
      input.modelName,
      effortsJson,
      input.defaultEffort,
      input.effortSource,
      routingJson,
      input.activate ? 1 : 0,
      sortOrder,
      input.updatedAt,
    );

  if (input.activate) {
    await db.batch([
      db.prepare("UPDATE ai_providers SET is_active = 0 WHERE is_active != 0"),
      upsert,
    ]);
  } else {
    await upsert.run();
  }
}

export async function dismissStoredProvider(
  db: D1Database,
  input: {
    providerId: string;
    name: string;
    baseUrl: string;
    modelName: string;
    supportedEfforts: readonly AiEffort[];
    defaultEffort: AiEffort | null;
    effortSource: EffortSource;
    sortOrder?: number;
    promoteId: string | null;
    updatedAt: string;
  },
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO ai_providers (
           provider_id, display_name, base_url, api_key,
           default_analysis_model, default_reasoning_model,
           supported_efforts, default_effort, effort_source,
           is_active, enabled, sort_order, updated_at
         ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 0, 0, ?, ?)
         ON CONFLICT (provider_id) DO UPDATE SET
           api_key = '',
           is_active = 0,
           enabled = 0,
           updated_at = excluded.updated_at`,
      )
      .bind(
        input.providerId,
        input.name,
        input.baseUrl,
        input.modelName,
        input.modelName,
        JSON.stringify(normalizeEfforts(input.supportedEfforts)),
        input.defaultEffort,
        input.effortSource,
        input.sortOrder ?? 1,
        input.updatedAt,
      ),
    db.prepare("DELETE FROM ai_tool_settings WHERE provider_id = ?").bind(input.providerId),
  ];
  if (input.promoteId) {
    statements.push(
      db.prepare("UPDATE ai_providers SET is_active = 1, updated_at = ? WHERE provider_id = ?").bind(input.updatedAt, input.promoteId),
    );
  }
  await db.batch(statements);
}

export async function activateStoredProvider(
  db: D1Database,
  providerId: string,
  updatedAt: string,
): Promise<void> {
  await db.batch([
    db.prepare("UPDATE ai_providers SET is_active = 0 WHERE is_active != 0"),
    db
      .prepare("UPDATE ai_providers SET is_active = 1, updated_at = ? WHERE provider_id = ?")
      .bind(updatedAt, providerId),
  ]);
}

export async function updateProviderCapabilities(
  db: D1Database,
  providerId: string,
  capabilities: { supportedEfforts: readonly AiEffort[]; defaultEffort: AiEffort | null; effortSource: EffortSource },
  updatedAt: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE ai_providers
       SET supported_efforts = ?, default_effort = ?, effort_source = ?, updated_at = ?
       WHERE provider_id = ?`,
    )
    .bind(
      JSON.stringify(normalizeEfforts(capabilities.supportedEfforts)),
      capabilities.defaultEffort,
      capabilities.effortSource,
      updatedAt,
      providerId,
    )
    .run();
}

export async function deleteStoredProvider(
  db: D1Database,
  providerId: string,
  promoteId: string | null,
  updatedAt: string,
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM ai_providers WHERE provider_id = ?").bind(providerId),
    db.prepare("DELETE FROM ai_tool_settings WHERE provider_id = ?").bind(providerId),
  ];
  if (promoteId) {
    statements.push(
      db.prepare("UPDATE ai_providers SET is_active = 1, updated_at = ? WHERE provider_id = ?").bind(updatedAt, promoteId),
    );
  }
  await db.batch(statements);
}
