import type { AgentId } from "../../types.ts";
import type { UserAgentIsolationSpec } from "../types.ts";

export const USER_CHAT_ISOLATION: UserAgentIsolationSpec = {
  scope: "per_user",
  identitySource: "cloudflare_access_jwt_sub",
  persistenceModel: "per_user_isolated_store",
  crossUserSharingAllowed: false,
};

export type ChatSessionId = string;

export type ChatCitation = {
  sourceAgent: AgentId;
  resourceId: string;
  locator: string;
  label: string;
};

export type UserChatMessage = {
  messageId: string;
  sessionId: ChatSessionId;
  userId: string;
  role: "user" | "assistant";
  content: string;
  citations: ChatCitation[];
  createdAt: string;
};

export type StageRenderDirective = {
  stageKind: "report" | "comparison" | "risk_matrix" | "timeline";
  title: string;
  targetTicker?: string;
  artifactId?: string;
};

export type UserChatTurnResponse = {
  schemaVersion: "user-chat-turn.v1";
  sessionId: ChatSessionId;
  userId: string;
  reply: UserChatMessage;
  stageDirective: StageRenderDirective | null;
};
