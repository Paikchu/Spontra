import { RUN_BINDINGS } from "../ai/durable-runs/binding.ts";
import { TASK_NAMES } from "../pipeline/registry.ts";
import { businessAgentManifest } from "./company/business/manifest.ts";
import { earningsAgentManifest } from "./company/earnings/manifest.ts";
import { companyEventsAgentManifest } from "./company/events/manifest.ts";
import { optionsAgentManifest } from "./company/options/manifest.ts";
import { technicalsAgentManifest } from "./company/technicals/manifest.ts";
import { valuationAgentManifest } from "./company/valuation/manifest.ts";
import { capitalFlowAgentManifest } from "./market/capital-flow/manifest.ts";
import { industryAgentManifest } from "./market/industry/manifest.ts";
import { macroAgentManifest } from "./market/macro/manifest.ts";
import { rsiEvolutionAgentManifest } from "./rsi/evolution/manifest.ts";
import type { AgentId, AgentManifest, AgentStatus, AgentTier } from "./types.ts";
import { userChatAgentManifest } from "./user/chat/manifest.ts";
import { portfolioRiskAgentManifest } from "./user/portfolio-risk/manifest.ts";

export const AGENT_TEAM_REGISTRY: Record<AgentId, AgentManifest> = {
  "company.business": businessAgentManifest,
  "company.valuation": valuationAgentManifest,
  "company.earnings": earningsAgentManifest,
  "company.events": companyEventsAgentManifest,
  "company.technicals": technicalsAgentManifest,
  "company.options": optionsAgentManifest,
  "market.industry": industryAgentManifest,
  "market.macro": macroAgentManifest,
  "market.capital-flow": capitalFlowAgentManifest,
  "user.portfolio-risk": portfolioRiskAgentManifest,
  "user.chat": userChatAgentManifest,
  "rsi.evolution": rsiEvolutionAgentManifest,
};

export function listAgents(filter?: { tier?: AgentTier; status?: AgentStatus }): AgentManifest[] {
  return Object.values(AGENT_TEAM_REGISTRY).filter((manifest) => {
    if (filter?.tier && manifest.tier !== filter.tier) return false;
    if (filter?.status && manifest.status !== filter.status) return false;
    return true;
  });
}

export function getAgentManifest(id: AgentId): AgentManifest {
  return AGENT_TEAM_REGISTRY[id];
}

const ALLOWED_DEPENDENCY_TIERS: Record<AgentTier, readonly AgentTier[]> = {
  market: ["market"],
  company: ["market", "company"],
  user: ["market", "company", "user"],
  rsi: ["market", "company", "user", "rsi"],
};

export function validateAgentTeamRegistry(): string[] {
  const errors: string[] = [];
  const taskSet = new Set<string>(TASK_NAMES);
  const runSet = new Set<string>(RUN_BINDINGS);
  const ids = Object.keys(AGENT_TEAM_REGISTRY) as AgentId[];

  for (const key of ids) {
    const manifest = AGENT_TEAM_REGISTRY[key];
    if (manifest.id !== key) errors.push(`agent ${key}: manifest id mismatch (${manifest.id})`);
    if (!manifest.id.startsWith(`${manifest.tier}.`)) errors.push(`agent ${key}: id prefix does not match tier ${manifest.tier}`);
    for (const dep of manifest.dependsOn) {
      const target = AGENT_TEAM_REGISTRY[dep];
      if (!target) {
        errors.push(`agent ${key}: unknown dependency ${dep}`);
        continue;
      }
      if (!ALLOWED_DEPENDENCY_TIERS[manifest.tier].includes(target.tier)) {
        errors.push(`agent ${key} (${manifest.tier}): forbidden dependency on ${dep} (${target.tier})`);
      }
    }
    for (const task of manifest.pipelineTasks) {
      if (!taskSet.has(task)) errors.push(`agent ${key}: unknown pipeline task ${task}`);
    }
    for (const runKind of manifest.runKinds) {
      if (!runSet.has(runKind)) errors.push(`agent ${key}: unknown run kind ${runKind}`);
    }
  }

  const visit = (id: AgentId, stack: AgentId[]): void => {
    if (stack.includes(id)) {
      errors.push(`agent dependency loop: ${[...stack, id].join(" -> ")}`);
      return;
    }
    for (const dep of AGENT_TEAM_REGISTRY[id]?.dependsOn ?? []) {
      visit(dep, [...stack, id]);
    }
  };
  for (const id of ids) visit(id, []);

  return [...new Set(errors)];
}
