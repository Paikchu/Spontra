import assert from "node:assert/strict";
import test from "node:test";
import { PROFILE_HOST } from "./lib/site.ts";
import type { AnalysisEnv } from "./operations.ts";
import worker from "./worker.ts";

const navigation = { headers: { accept: "text/html" } };
const env: AnalysisEnv = {
  SEC_USER_AGENT: "routing-test",
  SEC_FILINGS: {} as R2Bucket,
  ASSETS: { fetch: async request => new Response(new URL(request.url).pathname) },
};

test("only admin page navigations serve the browser shell", async () => {
  for (const url of ["https://admin.example.test/", "https://example.test/admin/research"]) {
    const result = await worker.fetch(new Request(url, navigation), env);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "/admin");
  }
  for (const path of ["/admin-other", "/api", "/api/retired"]) {
    const result = await worker.fetch(new Request("https://example.test" + path, navigation), env);
    assert.equal(result.status, 404);
  }
  const signedRoute = new Request("https://example.test/admin/research/runs", {
    headers: { accept: "text/html", authorization: "Bearer invalid" },
  });
  assert.equal((await worker.fetch(signedRoute, env)).status, 401);
});

test("account host rejects missing profile configuration before public or admin routing", async () => {
  for (const path of ["/api/profile/v1/agent/state", "/admin", "/health"]) {
    const response = await worker.fetch(new Request(`https://${PROFILE_HOST}${path}`, navigation), env);
    assert.equal(response.status, path.startsWith("/api/profile/") ? 503 : 404);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  }
});

test("auth session and admin gateway enforce self-hosted auth configuration", async () => {
  const sessionUnconfigured = await worker.fetch(new Request(`https://${PROFILE_HOST}/api/auth/session`), env);
  assert.equal(sessionUnconfigured.status, 200);
  assert.deepEqual(await sessionUnconfigured.json(), {
    configured: false,
    googleConfigured: false,
    providers: [{ id: "google", enabled: false }],
    authenticated: false,
    user: null,
  });

  const adminUnconfigured = await worker.fetch(new Request("https://example.test/api/admin/macro/status"), env);
  assert.equal(adminUnconfigured.status, 503);

  const adminUnauthenticated = await worker.fetch(
    new Request("https://example.test/api/admin/macro/status"),
    { ...env, AUTH_SESSION_SECRET: "test-secret" },
  );
  assert.equal(adminUnauthenticated.status, 401);
});

test("localhost routes profile API for local dev while non-account hosts still return 404", async () => {
  const localProfile = await worker.fetch(new Request("http://127.0.0.1:8787/api/profile/v1"), env);
  assert.equal(localProfile.status, 503);

  const remoteProfile = await worker.fetch(new Request("https://example.test/api/profile/v1"), env);
  assert.equal(remoteProfile.status, 404);
});

test("the legacy research endpoint stays paused and v2 requires a read allowance", async () => {
  const legacy = await worker.fetch(new Request("https://example.test/api/business/v1/research"), env);
  assert.deepEqual(await legacy.json(), { status: "unavailable", reason: "paused" });
  const current = await worker.fetch(new Request("https://example.test/api/business/v2/research"), {
    ...env, PUBLIC_READ_LIMIT: { limit: async () => ({ success: false }) },
  });
  assert.equal(current.status, 429);
});
