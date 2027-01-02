import assert from "node:assert/strict";
import test from "node:test";
import { signAccessToken } from "../../foundation/auth/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";

test("retired library reads and material mutations never reach the admin handler", async () => {
  const secret = "local-auth-secret-0123456789";
  const activeSession = {
    session_id: "ses_1",
    user_id: "admin-1",
    email: "admin@example.test",
    client_type: "ios",
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    revoked_at: null,
  };
  const env = {
    REPORT_ADMIN_PASSWORD: "local-test",
    AUTH_SESSION_SECRET: secret,
    ADMIN_ALLOWED_EMAILS: "admin@example.test",
    DB: {
      prepare: () => ({
        bind: (sid: string) => ({
          first: async () => (sid === activeSession.session_id ? activeSession : null),
        }),
      }),
    },
  } as unknown as AnalysisEnv;
  const { token } = await signAccessToken(secret, { sub: "admin-1", email: "admin@example.test", sid: "ses_1" });
  const material = "materials/TEST/0000001234-26-000001";
  for (const [method, path] of [
    ["GET", "companies/TEST"], ["POST", "companies/TEST/sync"],
    ["GET", material], ["GET", material + "/index"], ["GET", material + "/slices"],
    ["GET", material + "/markdown"], ["POST", material + "/prepare"], ["POST", material + "/prepare-pilot"],
  ] as const) {
    const request = new Request("https://example.test/api/admin/library/" + path, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    const response = await handleAdminGatewayRequest(request, env, async () => assert.fail("obsolete route"));
    assert.equal(response.status, 404);
  }
});
