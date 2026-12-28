export type * from "./contract.ts";
export { REBALANCE_ACTION_TYPES, USER_RISK_GUARDRAIL_KINDS } from "./contract.ts";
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
  adaptUserAgentSseEventForClient,
  adaptUserAgentSseEventForLegacyClient,
  adaptUserAgentStateForClient,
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
  dispatchMarketAndCalendarEvents,
  dispatchPipelineEventsToUserAgents,
  dispatchPortfolioSyncEvent,
  registerUserAgentSubscriber,
  type UserAgentEventEnv,
} from "./events.ts";
export type { UserAgentCallerContext } from "./durable-agent.ts";

export { sendCompanionPush, updateMacroPushDevice, type CompanionPushCategory, type PushTopic } from "./macro-push.ts";
export { runScheduledOwnerCheck } from "./macro-owner-test.ts";
