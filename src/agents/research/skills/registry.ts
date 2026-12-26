import type { ResearchSkillId } from "../contract.ts";
import type { ResearchSkillDefinition } from "../tools/host.ts";
import { businessSkill } from "./business/index.ts";
import { earningsSkill } from "./earnings/index.ts";

export const RESEARCH_SKILLS: Record<ResearchSkillId, ResearchSkillDefinition> = {
  business: businessSkill,
  earnings: earningsSkill,
};

export function getResearchSkill(skillId: ResearchSkillId): ResearchSkillDefinition {
  return RESEARCH_SKILLS[skillId];
}

export function listResearchSkillIds(): ResearchSkillId[] {
  return ["earnings", "business"];
}

export { renderObjectiveTemplate } from "../tools/host.ts";
