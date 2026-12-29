import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { sha256 } from "../../lib/sha256.ts";
import { handleProfileRequest } from "./profile-router.ts";

test("macro push registration requires profile identity and ignores body-supplied account IDs", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../../../migrations/0094_macro_push_devices.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0097_portfolio_news_push.sql", import.meta.url), "utf8"));
  sql.exec("ALTER TABLE macro_push_devices ADD COLUMN companion_enabled INTEGER NOT NULL DEFAULT 0 CHECK (companion_enabled IN (0, 1))");
  sql.exec(readFileSync(new URL("../../../migrations/0081_user_agent_subscribers.sql", import.meta.url), "utf8"));
  sql.exec("CREATE TABLE app_profiles(id TEXT, display_name TEXT); CREATE TABLE app_profile_watchlist(profile_id TEXT, ticker TEXT, added_at TEXT)");
  const db = {
    prepare(query: string) {
      const stmt = sql.prepare(query);
      return {
        bind: (...params: SQLInputValue[]) => ({
          run: async () => ({ meta: stmt.run(...params) }),
          all: async () => ({ results: stmt.all(...params) }),
        }),
      };
    },
    batch: async (stmts: { all(): Promise<unknown> }[]) => Promise.all(stmts.map((s) => s.all())),
  } as unknown as D1Database;
  const env = { DB: db, ACCESS_TEAM_DOMAIN: "test.invalid", PROFILE_ACCESS_AUD: "profile" };
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  t.mock.method(globalThis, "fetch", async () => Response.json({ keys: [{ ...jwk, kid: "test" }] }));
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const payload = {
    iss: "https://test.invalid", aud: "profile", exp: Math.floor(Date.now() / 1000) + 300,
    sub: "verified-owner", email: "owner@test.invalid",
  };
  const signed = `${encode({ alg: "RS256", kid: "test" })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(signed));
  const credential = `${signed}.${Buffer.from(signature).toString("base64url")}`;
  const body = {
    userId: "someone-else", deviceToken: "ab".repeat(32),
    installationId: crypto.randomUUID(), environment: "production",
  };
  const call = (method: string, data: unknown, token = credential) => handleProfileRequest(
    new Request("https://test.invalid/api/profile/v1/agent/macro-push", {
      method, headers: { "cf-access-jwt-assertion": token, "content-type": "application/json" }, body: JSON.stringify(data),
    }), env,
  );
  assert.equal((await call("POST", body)).status, 405);
  assert.equal((await call("PUT", body, "")).status, 401);
  assert.equal((await call("PUT", { installationId: body.installationId })).status, 400);
  assert.equal((await call("PUT", { ...body, extra: "a".repeat(4096) })).status, 413);
  const response = await call("PUT", body);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { ok: true, configured: false, accountTag: await sha256(payload.sub) });
  assert.equal(sql.prepare("SELECT user_sub FROM macro_push_devices").get()?.user_sub, payload.sub);
  assert.equal(sql.prepare("SELECT user_sub FROM user_agent_subscribers").get()?.user_sub, payload.sub);
  const news = { ...body, topics: ["portfolio_news"] };
  assert.equal((await call("PUT", { ...news, hasPortfolioAccess: true })).status, 403);
  assert.equal(sql.prepare("SELECT portfolio_news_enabled FROM macro_push_devices").get()?.portfolio_news_enabled, 0);
  Object.assign(env, { PORTFOLIO_OWNER_EMAIL: payload.email });
  assert.deepEqual(await (await call("PUT", news)).json(), {
    ok: true, configured: false, accountTag: await sha256(payload.sub), topics: ["portfolio_news"],
  });
  assert.equal(sql.prepare("SELECT macro_enabled FROM macro_push_devices").get()?.macro_enabled, 0);
  assert.equal(sql.prepare("SELECT portfolio_news_enabled FROM macro_push_devices").get()?.portfolio_news_enabled, 1);
  assert.equal(sql.prepare("SELECT companion_enabled FROM macro_push_devices").get()?.companion_enabled, 0);
  const companion = { ...body, topics: ["companion_alerts"] };
  assert.deepEqual(await (await call("PUT", companion)).json(), {
    ok: true, configured: false, accountTag: await sha256(payload.sub), topics: ["companion_alerts"],
  });
  assert.equal(sql.prepare("SELECT companion_enabled FROM macro_push_devices").get()?.companion_enabled, 1);
  assert.equal((await call("DELETE", body, "")).status, 401);
  assert.equal((await call("DELETE", { installationId: body.installationId })).status, 200);
  assert.equal(sql.prepare("SELECT * FROM macro_push_devices").get(), undefined);
});
