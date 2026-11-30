export type UserIdentity = {
  id: string;
  email: string;
};

export type UserAgentContext = {
  user: UserIdentity;
  locale: "en" | "zh-CN";
  watchlist: readonly string[];
};

/**
 * Per-user isolation specification for future user-scoped agents (`user.portfolio-risk`, `user.chat`).
 * Each user's private state will key on `userId` (e.g. per-user SQLite Durable Object namespace or D1 partition).
 */
export type UserAgentIsolationSpec = {
  scope: "per_user";
  identitySource: "cloudflare_access_jwt_sub";
  persistenceModel: "per_user_isolated_store";
  crossUserSharingAllowed: false;
};
