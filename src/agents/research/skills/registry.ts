import { RESEARCH_SKILL_IDS, type ResearchSkillId } from "../contract.ts";
import { RESEARCH_SKILLS } from "./specs.ts";
import type { ResearchSkillDefinition } from "./types.ts";

export { RESEARCH_SKILLS, SKILL_SPECS } from "./specs.ts";

export function getResearchSkill(skillId: ResearchSkillId): ResearchSkillDefinition {
  return RESEARCH_SKILLS[skillId];
}

export function listResearchSkillIds(): ResearchSkillId[] {
  return [...RESEARCH_SKILL_IDS];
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
