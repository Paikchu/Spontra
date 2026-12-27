import type { WorkspaceModuleFunctions } from "@cloudflare/computer";
import { NEWS_SKILL_LIMITS, type ResearchSkillConfig } from "../contract.ts";
import type { BusinessToolName } from "../skills/business/evidence.ts";

export const PLAN_TOOLS = ["getPlan", "updatePlan", "startFollowupRound", "recordSource", "reportProgress"] as const;
export const WEB_TOOLS = ["search", "read"] as const;
export const SEC_SIGNATURES = {
  readFiling: "readFiling(accessionNumber, 检索关键词?)",
  readOriginal: "readOriginal(ref, cursor?)",
  readTranscript: "readTranscript(offset?)",
  readPriorFiling: "readPriorFiling(accessionNumber, 检索关键词?)",
} as const;

/** Only trusted Skill definitions declare access. The run snapshot can reduce network access. */
export type SkillTools = {
  readonly research: readonly (typeof PLAN_TOOLS)[number][];
  readonly web: readonly (typeof WEB_TOOLS)[number][];
  readonly sec: readonly (keyof typeof SEC_SIGNATURES)[];
  readonly business: readonly BusinessToolName[];
};

export type ToolSettings = Pick<ResearchSkillConfig, "skillId" | "webSearchEnabled" | "maxSearches">;

export function resolveTools(declared: SkillTools, settings: ToolSettings): SkillTools {
  const web = settings.webSearchEnabled && settings.maxSearches > 0 ? declared.web : [];
  return { ...declared, web };
}

export function permittedMethods(
  names: readonly string[],
  handlers: WorkspaceModuleFunctions,
): WorkspaceModuleFunctions {
  return Object.fromEntries(
    names.flatMap((name) =>
      Object.hasOwn(handlers, name) && typeof handlers[name] === "function" ? [[name, handlers[name]]] : [],
    ),
  );
}

export function researchWebLimits(skill: ToolSettings) {
  const maxSearches = skill.webSearchEnabled ? skill.maxSearches : 0;
  if (skill.skillId === "news") {
    const limit = Math.min(maxSearches, NEWS_SKILL_LIMITS.maxSearches);
    return { maxSearches: limit, maxWebReads: limit };
  }
  return { maxSearches, maxWebReads: maxSearches > 0 ? Math.max(maxSearches, 12) : 0 };
}
