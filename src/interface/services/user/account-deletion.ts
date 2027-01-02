import { getUserAgentStub } from "../../../agents/user/chat/index.ts";
import type { UserIdentity } from "../../../agents/user/types.ts";
import type { InterfaceReadEnv } from "../../types.ts";

export type DeleteUserAccountResult = {
  deleted: true;
};

/**
 * Permanently deletes a user's account in a single transactional D1 batch,
 * then purges the user's isolated UserAgent Durable Object state.
 *
 * Deleting `app_profiles` cascades to `auth_identities`, `auth_sessions`,
 * `auth_exchange_codes`, `app_profile_watchlist`, and `user_investment_profiles`
 * via `ON DELETE CASCADE`. Tables keyed by `user_sub` without foreign keys
 * (`macro_push_devices`, `user_agent_subscribers`) are deleted explicitly in the
 * same D1 batch so any batch failure rolls back all changes cleanly.
 */
export async function deleteUserAccount(
  env: InterfaceReadEnv,
  db: D1Database,
  identity: UserIdentity,
): Promise<DeleteUserAccountResult> {
  const userId = identity.id.trim();
  await db.batch([
    db.prepare("DELETE FROM macro_push_devices WHERE user_sub = ?").bind(userId),
    db.prepare("DELETE FROM user_agent_subscribers WHERE user_sub = ?").bind(userId),
    db.prepare("DELETE FROM app_profiles WHERE id = ?").bind(userId),
  ]);

  const stub = await getUserAgentStub(env, userId);
  if (stub) {
    await stub.purgeAccountData();
  }

  return { deleted: true };
}
