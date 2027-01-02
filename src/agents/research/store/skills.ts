import { activeProvider, resolveProviders } from "../../../ai/providers/index.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  NEWS_SKILL_LIMITS,
  RESEARCH_SKILL_IDS,
  type ResearchSkillConfig,
  type ResearchSkillId,
  type ResearchSkillPatch,
} from "../contract.ts";
import {
  DEFAULT_BUSINESS_OBJECTIVE,
  DEFAULT_EARNINGS_OBJECTIVE,
  DEFAULT_EXPECTATIONS_OBJECTIVE,
  SKILL_DEFAULTS,
  type SkillDefaults,
} from "../skills/specs.ts";

export {
  DEFAULT_BUSINESS_OBJECTIVE,
  DEFAULT_EARNINGS_OBJECTIVE,
  DEFAULT_EXPECTATIONS_OBJECTIVE,
  SKILL_DEFAULTS,
  type SkillDefaults,
};

const BUSINESS_DEFAULT_VERSION = 4;

type SkillRow = {
  skill_id: ResearchSkillId;
  version: number;
  is_active: number;
  display_name: string;
  provider_id: string | null;
  model_id: string;
  reasoning_effort: string;
  web_search_enabled: number;
  max_wall_ms: number;
  max_tokens: number;
  max_searches: number;
  max_followup_rounds: number;
  default_objective: string;
  instructions_md: string;
  updated_by: string;
  created_at: string;
};

function defaultModelAndProvider(env: AnalysisEnv, skillId: ResearchSkillId): { providerId: string | null; modelId: string } {
  const modelKey = skillId === "news" ? "defaultAnalysisModel" : "defaultReasoningModel";
  try {
    const active = activeProvider(env);
    return { providerId: active.id, modelId: active[modelKey] };
  } catch {
    const providers = resolveProviders(env).providers;
    const first = providers.find((p) => p.hasKey) ?? providers[0];
    return {
      providerId: first?.id ?? null,
      modelId: first?.[modelKey] ?? "deepseek-flash",
    };
  }
}

function limitSkill(config: ResearchSkillConfig): ResearchSkillConfig {
  if (config.skillId !== "news") {
    return {
      ...config,
      maxWallMs: clampInt(config.maxWallMs, 60_000, 60 * 60_000),
      maxTokens: clampInt(config.maxTokens, 50_000, 16_000_000),
      maxSearches: clampInt(config.maxSearches, 0, 100),
      maxFollowupRounds: clampInt(config.maxFollowupRounds, 0, 6),
    };
  }
  return {
    ...config,
    reasoningEffort: config.reasoningEffort === "low" ? "low" : "off",
    maxWallMs: clampInt(config.maxWallMs, 15_000, NEWS_SKILL_LIMITS.maxWallMs),
    maxTokens: clampInt(config.maxTokens, 8_000, NEWS_SKILL_LIMITS.maxTokens),
    maxSearches: clampInt(config.maxSearches, 0, NEWS_SKILL_LIMITS.maxSearches),
    maxFollowupRounds: 0,
  };
}

function rowToConfig(row: SkillRow): ResearchSkillConfig {
  const config: ResearchSkillConfig = {
    skillId: row.skill_id,
    version: row.version,
    isActive: row.is_active === 1,
    displayName: row.display_name,
    providerId: row.provider_id,
    modelId: row.model_id,
    reasoningEffort: row.reasoning_effort,
    webSearchEnabled: row.web_search_enabled === 1,
    maxWallMs: row.max_wall_ms,
    maxTokens: row.max_tokens,
    maxSearches: row.max_searches,
    maxFollowupRounds: row.max_followup_rounds,
    defaultObjective: row.default_objective,
    instructionsMd: row.instructions_md,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    isDefault: false,
  };
  return limitSkill(config);
}

export function buildDefaultSkillConfig(env: AnalysisEnv, skillId: ResearchSkillId): ResearchSkillConfig {
  const def = SKILL_DEFAULTS[skillId];
  const { providerId, modelId } = defaultModelAndProvider(env, skillId);
  return {
    skillId: def.skillId,
    version: skillId === "business" ? BUSINESS_DEFAULT_VERSION : 1,
    isActive: true,
    displayName: def.displayName,
    providerId,
    modelId,
    reasoningEffort: def.reasoningEffort,
    webSearchEnabled: def.webSearchEnabled,
    maxWallMs: def.maxWallMs,
    maxTokens: def.maxTokens,
    maxSearches: def.maxSearches,
    maxFollowupRounds: def.maxFollowupRounds,
    defaultObjective: def.defaultObjective,
    instructionsMd: def.instructionsMd,
    updatedBy: "system",
    createdAt: "2026-01-01T00:00:00.000Z",
    isDefault: true,
  };
}

export async function getActiveResearchSkill(
  db: D1Database | undefined,
  env: AnalysisEnv,
  skillId: ResearchSkillId,
): Promise<ResearchSkillConfig> {
  if (!db) return buildDefaultSkillConfig(env, skillId);
  const row = await db
    .prepare("SELECT * FROM research_skills WHERE skill_id = ? AND is_active = 1 LIMIT 1")
    .bind(skillId)
    .first<SkillRow>();
  return row ? rowToConfig(row) : buildDefaultSkillConfig(env, skillId);
}

export async function getResearchSkillVersion(
  db: D1Database | undefined,
  env: AnalysisEnv,
  skillId: ResearchSkillId,
  version: number,
): Promise<ResearchSkillConfig> {
  if (!db) return buildDefaultSkillConfig(env, skillId);
  const row = await db
    .prepare("SELECT * FROM research_skills WHERE skill_id = ? AND version = ? LIMIT 1")
    .bind(skillId, version)
    .first<SkillRow>();
  // Migrations 0096 and 0109 archived implicit v1/v2/v3 prompts for runs that selected
  // them before deployment. Their provider and model were resolved at launch.
  if (row?.skill_id === "business" && row.updated_by === `system:default-v${row.version}` && !row.model_id) {
    return { ...rowToConfig(row), ...defaultModelAndProvider(env, skillId), isDefault: true };
  }
  if (row) return rowToConfig(row);
  if ((skillId === "business" && version === BUSINESS_DEFAULT_VERSION)
    || ((skillId === "valuation" || skillId === "news") && version === 1)) {
    return buildDefaultSkillConfig(env, skillId);
  }
  return getActiveResearchSkill(db, env, skillId);
}

export async function listResearchSkills(
  db: D1Database | undefined,
  env: AnalysisEnv,
): Promise<ResearchSkillConfig[]> {
  return Promise.all(RESEARCH_SKILL_IDS.map((id) => getActiveResearchSkill(db, env, id)));
}

export async function saveResearchSkill(
  db: D1Database,
  env: AnalysisEnv,
  skillId: ResearchSkillId,
  patch: ResearchSkillPatch,
  updatedBy = "admin",
  now = new Date().toISOString(),
): Promise<ResearchSkillConfig> {
  const def = SKILL_DEFAULTS[skillId];
  const current = await getActiveResearchSkill(db, env, skillId);
  const maxRow = await db
    .prepare("SELECT COALESCE(MAX(version), 0) AS max_ver FROM research_skills WHERE skill_id = ?")
    .bind(skillId)
    .first<{ max_ver: number }>();
  // A save must not shadow an implicit version selected by a run still starting.
  const reserved = skillId === "business" ? BUSINESS_DEFAULT_VERSION : skillId === "valuation" || skillId === "news" ? 1 : 0;
  const nextVersion = Math.max(Number(maxRow?.max_ver ?? 0), reserved) + 1;
  const defaults = buildDefaultSkillConfig(env, skillId);

  const next = limitSkill(patch.resetToDefault
    ? { ...defaults, version: nextVersion, updatedBy, createdAt: now, isDefault: false }
    : {
        skillId,
        version: nextVersion,
        isActive: true,
        displayName: def.displayName,
        providerId: patch.providerId !== undefined ? (patch.providerId || null) : current.providerId,
        modelId: patch.modelId?.trim() || current.modelId,
        reasoningEffort: patch.reasoningEffort?.trim() || current.reasoningEffort,
        webSearchEnabled: patch.webSearchEnabled ?? current.webSearchEnabled,
        maxWallMs: patch.maxWallMs ?? current.maxWallMs,
        maxTokens: patch.maxTokens ?? current.maxTokens,
        maxSearches: patch.maxSearches ?? current.maxSearches,
        maxFollowupRounds: patch.maxFollowupRounds ?? current.maxFollowupRounds,
        defaultObjective: patch.defaultObjective?.trim() || current.defaultObjective,
        instructionsMd: patch.instructionsMd?.trim() || current.instructionsMd,
        updatedBy,
        createdAt: now,
        isDefault: false,
      });

  await db.batch([
    db.prepare("UPDATE research_skills SET is_active = 0 WHERE skill_id = ? AND is_active = 1").bind(skillId),
    db
      .prepare(
        `INSERT INTO research_skills (
          skill_id, version, is_active, display_name, provider_id, model_id, reasoning_effort,
          web_search_enabled, max_wall_ms, max_tokens, max_searches, max_followup_rounds,
          default_objective, instructions_md, updated_by, created_at
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        next.skillId,
        next.version,
        next.displayName,
        next.providerId,
        next.modelId,
        next.reasoningEffort,
        next.webSearchEnabled ? 1 : 0,
        next.maxWallMs,
        next.maxTokens,
        next.maxSearches,
        next.maxFollowupRounds,
        next.defaultObjective,
        next.instructionsMd,
        next.updatedBy,
        next.createdAt,
      ),
  ]);
  return next;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}
