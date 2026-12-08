import type { RunKind } from "../ai/durable-runs/binding.ts";
import type { TaskName } from "../pipeline/registry.ts";

export const AGENT_TIERS = ["market", "company", "user", "rsi"] as const;
export type AgentTier = typeof AGENT_TIERS[number];

export function canDependOnTier(from: AgentTier, to: AgentTier): boolean {
  return AGENT_TIERS.indexOf(to) <= AGENT_TIERS.indexOf(from);
}

export type AgentStatus = "active" | "planned";
export type AgentScope = "company" | "market" | "user" | "system";

export const AGENT_IDS = [
  "company.business",
  "company.valuation",
  "company.earnings",
  "company.events",
  "company.technicals",
  "company.options",
  "market.industry",
  "market.macro",
  "market.capital-flow",
  "user.portfolio-risk",
  "user.chat",
  "rsi.evolution",
] as const;

export type AgentId = typeof AGENT_IDS[number];

export type AgentManifest = {
  id: AgentId;
  name: string;
  displayNameZh: string;
  tier: AgentTier;
  scope: AgentScope;
  status: AgentStatus;
  description: string;
  iosSurface?: string;
  dependsOn: readonly AgentId[];
  foundationInputs: readonly string[];
  pipelineTasks: readonly TaskName[];
  runKinds: readonly RunKind[];
  piLoaderKind?: string;
  outputContracts: readonly string[];
};

export type AgentDefinition<TReader = unknown> = {
  manifest: AgentManifest;
  reader?: TReader;
};
