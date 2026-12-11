import { sha256 } from "../../../lib/sha256.ts";
import type {
  RebalanceActionInput,
  RebalanceSimulationResult,
  UserAgentStateResponse,
  UserBriefingItem,
  UserProactiveEventInput,
  UserRiskGuardrail,
  UserRiskGuardrailInput,
} from "./contract.ts";
import type { UserAgentCallerContext } from "./durable-agent.ts";

export type UserAgentNamespace = {
  idFromName(name: string): unknown;
  get(id: never): unknown;
};

export type UserAgentRpcStub = {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  readState(
    caller: UserAgentCallerContext,
    options?: { afterSeq?: number; limit?: number },
  ): Promise<UserAgentStateResponse>;
  updateBriefing(
    briefingId: string,
    action: { read?: boolean; dismiss?: boolean },
  ): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }>;
  markAllBriefingsRead(): Promise<{ briefings: UserBriefingItem[]; unreadBriefingsCount: number }>;
  listGuardrailsRpc(caller: UserAgentCallerContext): Promise<{ guardrails: UserRiskGuardrail[] }>;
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
  ingestProactiveEvent(
    caller: UserAgentCallerContext,
    event: UserProactiveEventInput,
  ): Promise<{ accepted: boolean; briefingId?: string; threadItemId?: string }>;
  readTraceReport(): Promise<{
    userSub: string | null;
    lastSeq: number;
    traces: Array<{
      seq: number;
      operationId: string;
      kind: string;
      model: string;
      provider: string;
      effort: string;
      startedAt: string;
      endedAt: string;
      inputTokens: number;
      cachedTokens: number;
      outputTokens: number;
      tools: string[];
      compactions: number;
    }>;
  }>;
};

export async function userAgentInstanceName(userSub: string): Promise<string> {
  const digest = await sha256(userSub.trim());
  return `user:${digest.slice(0, 32)}`;
}

/**
 * Resolves the per-user `UserAgent` Durable Object stub using Cloudflare Agents SDK `getAgentByName`.
 * Lazily imports `"agents"` so test suites importing Worker modules outside workerd stay clean.
 */
export async function getUserAgentStub(
  env: { USER_AGENTS?: UserAgentNamespace },
  userSub: string,
): Promise<UserAgentRpcStub | null> {
  if (!env.USER_AGENTS || !userSub.trim()) return null;
  const name = await userAgentInstanceName(userSub);
  const { getAgentByName } = await import("agents");
  return (await getAgentByName(env.USER_AGENTS as never, name)) as unknown as UserAgentRpcStub;
}

/** Storage-only stub lookup for Admin trace reads (avoids waking PiHarness lifecycle). */
export async function getUserAgentReadOnlyStub(
  env: { USER_AGENTS?: UserAgentNamespace },
  userSub: string,
): Promise<UserAgentRpcStub | null> {
  if (!env.USER_AGENTS || !userSub.trim()) return null;
  const name = await userAgentInstanceName(userSub);
  return env.USER_AGENTS.get(env.USER_AGENTS.idFromName(name) as never) as UserAgentRpcStub;
}
