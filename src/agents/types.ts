export const AGENT_TIERS = ["market", "company", "user"] as const;
export type AgentTier = typeof AGENT_TIERS[number];

export function canDependOnTier(from: AgentTier, to: AgentTier): boolean {
  return AGENT_TIERS.indexOf(to) <= AGENT_TIERS.indexOf(from);
}
