import { sha256 } from "../../../lib/sha256.ts";
import type {
  BriefingDelivery,
  RebalanceActionInput,
  RebalanceSimulationResult,
  UserAgentStateOptions,
  UserAgentStateResponse,
  UserBriefingItem,
  UserProactiveEventInput,
  UserRiskGuardrail,
  UserRiskGuardrailInput,
} from "./contract.ts";
import type { UserAgentCallerContext } from "./durable-agent.ts";
import type { OwnerTestAction, runOwnerTest } from "./macro-owner-test.ts";

export type UserAgentNamespace = {
  idFromName(name: string): unknown;
  get(id: never): unknown;
};

export type UserAgentRpcStub = {
  macroOwnerTest(action: OwnerTestAction): ReturnType<typeof runOwnerTest>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  readState(
    caller: UserAgentCallerContext,
    options?: UserAgentStateOptions,
  ): Promise<UserAgentStateResponse>;
  updateBriefing(
    briefingId: string,
    action: { read?: boolean; dismiss?: boolean },
  ): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }>;
  markAllBriefingsRead(): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }>;
  upsertGuardrailRpc(
    caller: UserAgentCallerContext,
    input: UserRiskGuardrailInput,
  ): Promise<{ guardrail: UserRiskGuardrail; guardrails: UserRiskGuardrail[] }>;
  deleteGuardrailRpc(
    caller: UserAgentCallerContext,
    ruleId: string,
  ): Promise<{ removed: boolean; guardrails: UserRiskGuardrail[] }>;
  simulateRebalanceRpc(
    caller: UserAgentCallerContext,
    actions: RebalanceActionInput[],
  ): Promise<RebalanceSimulationResult>;
  abortTurn(operationId?: string): Promise<{ aborted: boolean; operationId: string | null }>;
  ingestProactiveEvent(
    caller: UserAgentCallerContext,
    event: UserProactiveEventInput,
  ): Promise<BriefingDelivery>;
  syncProfileSchedule(caller: UserAgentCallerContext): Promise<{ scheduledFor: string | null }>;
  purgeAccountData(): Promise<{ purged: boolean }>;
};

export async function userAgentInstanceName(userSub: string): Promise<string> {
  const digest = await sha256(userSub.trim());
  return `user:${digest.slice(0, 32)}`;
}

export async function getUserAgentStub(
  env: { USER_AGENTS?: UserAgentNamespace },
  userSub: string,
): Promise<UserAgentRpcStub | null> {
  if (!env.USER_AGENTS || !userSub.trim()) return null;
  const name = await userAgentInstanceName(userSub);
  const { getAgentByName } = await import("agents");
  return (await getAgentByName(env.USER_AGENTS as never, name)) as unknown as UserAgentRpcStub;
}
