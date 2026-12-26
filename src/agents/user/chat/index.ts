export type * from "./contract.ts";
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
  adaptUserBriefingsForLegacyClient,
  buildMacroSignalDedupKeys,
  buildPersonalizedMacroSignalDelivery,
  formatCompactMacroSystemContext,
  type PersonalizedMacroDelivery,
} from "./macro-impact.ts";
export { parseUserChatMessage, sanitizeUserChatAttachments } from "./guard.ts";
export {
  getUserAgentStub,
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

export { updateMacroPushDevice } from "./macro-push.ts";
export { runScheduledOwnerCheck } from "./macro-owner-test.ts";
