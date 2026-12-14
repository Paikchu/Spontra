export { userChatAgentManifest } from "./manifest.ts";
export {
  USER_AGENT_STATE_SCHEMA_VERSION,
  USER_CHAT_ISOLATION,
} from "./contract.ts";
export type * from "./contract.ts";
export { splitIntoDotsBubbles } from "./bubbles.ts";
export { evaluateFinancialDomainGuard, GUARD_BLOCKED_REFUSAL } from "./guard.ts";
export {
  defaultGuardrailLabel,
  evaluateMacroGuardrails,
  evaluateRiskGuardrails,
  isMacroGuardrailKind,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
  type GuardrailEvaluationResult,
} from "./simulator.ts";
export {
  adaptBriefingTargetForLegacyClient,
  adaptUserAgentCardForLegacyClient,
  adaptUserAgentSseEventForLegacyClient,
  adaptUserAgentStateForLegacyClient,
  buildMacroSignalDedupKeys,
  buildPersonalizedMacroSignalDelivery,
  formatCompactMacroSystemContext,
  type PersonalizedMacroDelivery,
} from "./macro-impact.ts";
export {
  getUserAgentReadOnlyStub,
  getUserAgentStub,
  userAgentInstanceName,
  type UserAgentNamespace,
  type UserAgentRpcStub,
} from "./binding.ts";
export {
  dispatchMacroSignalEvents,
  dispatchPipelineEventsToUserAgents,
  dispatchPortfolioSyncEvent,
  registerUserAgentSubscriber,
  type UserAgentEventEnv,
} from "./events.ts";
export type { UserAgentCallerContext } from "./durable-agent.ts";
