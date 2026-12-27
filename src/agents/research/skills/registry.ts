import { RESEARCH_SKILL_IDS, type ResearchSkillId } from "../contract.ts";
import { resolveTools, type SkillTools, type ToolSettings } from "../tools/policy.ts";
import type { ResearchSkillDefinition } from "../tools/host.ts";
import { businessSkill } from "./business/index.ts";
import { earningsSkill } from "./earnings/index.ts";
import { valuationSkill } from "./valuation/index.ts";
import { expectationsSkill } from "./expectations/index.ts";
import { newsSkill } from "./news/index.ts";

export const RESEARCH_SKILLS: Record<ResearchSkillId, ResearchSkillDefinition> = {
  business: businessSkill,
  earnings: earningsSkill,
  expectations: expectationsSkill,
  valuation: valuationSkill,
  news: newsSkill,
};

export function getResearchSkill(skillId: ResearchSkillId): ResearchSkillDefinition {
  return RESEARCH_SKILLS[skillId];
}

export function listResearchSkillIds(): ResearchSkillId[] {
  return [...RESEARCH_SKILL_IDS];
}

export function skillTools(settings: ToolSettings): SkillTools {
  return resolveTools(getResearchSkill(settings.skillId).tools, settings);
}

export function renderObjectiveTemplate(
  template: string,
  vars: Record<string, string | null | undefined>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const val = vars[key];
    return typeof val === "string" && val.trim() ? val.trim() : "";
  });
}
