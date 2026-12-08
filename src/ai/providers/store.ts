import { LLM_PROVIDER_IDS, type LlmProviderId, type ResolvedProviderConfig, type StoredProvider } from "./types.ts";

type ProviderRow = {
  provider_id: string;
  base_url: string;
  api_key: string;
  default_analysis_model: string;
  default_reasoning_model: string;
  is_active: number;
  updated_at: string;
};

const isProviderId = (value: unknown): value is LlmProviderId =>
  typeof value === "string" && (LLM_PROVIDER_IDS as readonly string[]).includes(value);

/** Rows saved from the admin. A missing table reads as none. */
export async function listStoredProviders(db: D1Database): Promise<StoredProvider[]> {
  const rows = await db
    .prepare("SELECT provider_id, base_url, api_key, default_analysis_model, default_reasoning_model, is_active, updated_at FROM ai_providers ORDER BY provider_id")
    .all<ProviderRow>()
    .catch(() => null);
  return (rows?.results ?? []).flatMap((row) =>
    isProviderId(row.provider_id)
      ? [{
          providerId: row.provider_id,
          baseUrl: row.base_url,
          apiKey: row.api_key,
          defaultAnalysisModel: row.default_analysis_model,
          defaultReasoningModel: row.default_reasoning_model,
          isActive: Boolean(row.is_active),
          updatedAt: row.updated_at,
        }]
      : [],
  );
}

/** Providers carried on the request environment as `AI_PROVIDERS`. */
export function readStoredProviders(env: { AI_PROVIDERS?: string }): StoredProvider[] {
  if (!env.AI_PROVIDERS) return [];
  try {
    const rows = JSON.parse(env.AI_PROVIDERS) as StoredProvider[];
    return Array.isArray(rows)
      ? rows.filter(
          (row) =>
            row &&
            isProviderId(row.providerId) &&
            typeof row.baseUrl === "string" &&
            typeof row.apiKey === "string" &&
            typeof row.defaultAnalysisModel === "string" &&
            typeof row.defaultReasoningModel === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export async function saveStoredProvider(
  db: D1Database,
  input: {
    providerId: LlmProviderId;
    baseUrl: string;
    apiKey: string;
    defaultAnalysisModel: string;
    defaultReasoningModel: string;
    activate?: boolean;
    updatedAt: string;
  },
): Promise<void> {
  const upsert = db
    .prepare(
      `INSERT INTO ai_providers (provider_id, base_url, api_key, default_analysis_model, default_reasoning_model, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider_id) DO UPDATE SET
         base_url = excluded.base_url,
         api_key = excluded.api_key,
         default_analysis_model = excluded.default_analysis_model,
         default_reasoning_model = excluded.default_reasoning_model,
         is_active = ${input.activate === undefined ? "ai_providers.is_active" : "excluded.is_active"},
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.providerId,
      input.baseUrl,
      input.apiKey,
      input.defaultAnalysisModel,
      input.defaultReasoningModel,
      input.activate ? 1 : 0,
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

export async function activateStoredProvider(
  db: D1Database,
  resolved: ResolvedProviderConfig,
  updatedAt: string,
): Promise<void> {
  const existing = await db
    .prepare("SELECT api_key FROM ai_providers WHERE provider_id = ?")
    .bind(resolved.id)
    .first<{ api_key: string }>()
    .catch(() => null);
  await db.batch([
    db.prepare("UPDATE ai_providers SET is_active = 0 WHERE is_active != 0"),
    db
      .prepare(
        `INSERT INTO ai_providers (provider_id, base_url, api_key, default_analysis_model, default_reasoning_model, is_active, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT (provider_id) DO UPDATE SET
           is_active = 1,
           updated_at = excluded.updated_at`,
      )
      .bind(
        resolved.id,
        resolved.baseUrl,
        existing?.api_key ?? "",
        resolved.defaultAnalysisModel,
        resolved.defaultReasoningModel,
        updatedAt,
      ),
  ]);
}
