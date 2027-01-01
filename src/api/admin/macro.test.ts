import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MACRO_SERIES_CATALOG, type MacroAdminSeriesPointsResponse } from "../../foundation/macro/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { signAccessToken } from "../../foundation/auth/index.ts";
import { createAdminSession } from "./auth.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handleMacroAdminRequest } from "./macro.ts";

describe("admin/macro API", () => {
  it("serves GET /api/admin/macro/series-points and rejects invalid ranges", async () => {
    const secret = "test-admin-secret-0123456789";
    const token = await createAdminSession(secret);
    const todayIso = new Date().toISOString().slice(0, 10);
    const mockDb = {
      async batch() {
        return [];
      },
      prepare(sql: string) {
        let binds: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            binds = args;
            return this;
          },
          async run() {
            return { success: true };
          },
          async all<T>() {
            if (sql.includes("FROM macro_points") && binds.length >= 2) {
              return {
                results: [{ series_id: "macro_liq_tga_balance", date: todayIso, value: 785.4 }] as unknown as T[],
              };
            }
            return { results: [] as T[] };
          },
        };
      },
    } as unknown as D1Database;

    const env = {
      DB: mockDb,
      REPORT_ADMIN_PASSWORD: secret,
      AUTH_SESSION_SECRET: secret,
      ADMIN_ALLOWED_EMAILS: "admin@example.test",
    } as unknown as AnalysisEnv;
    const { token: authToken } = await signAccessToken(secret, { sub: "admin-1", email: "admin@example.test", sid: "ses_1" });

    const okRes = await handleMacroAdminRequest(
      new Request("https://spontra.test/admin/macro/series-points?range=1y", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
    );
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as MacroAdminSeriesPointsResponse;
    assert.equal(body.range, "1y");
    assert.equal(Object.keys(body.pointsBySeries).length, MACRO_SERIES_CATALOG.length);
    assert.equal(body.pointsBySeries.macro_liq_tga_balance?.[0]?.value, 785.4);

    const badRes = await handleMacroAdminRequest(
      new Request("https://spontra.test/admin/macro/series-points?range=99y", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
    );
    assert.equal(badRes.status, 400);

    const gwRes = await handleAdminGatewayRequest(
      new Request("https://spontra.test/api/admin/macro/series-points?range=1y", {
        headers: { authorization: `Bearer ${authToken}` },
      }),
      env,
      (req, gwEnv) => handleMacroAdminRequest(req, gwEnv),
    );
    assert.equal(gwRes.status, 200);
    const gwBody = (await gwRes.json()) as MacroAdminSeriesPointsResponse;
    assert.equal(gwBody.range, "1y");
    assert.equal(Object.keys(gwBody.pointsBySeries).length, MACRO_SERIES_CATALOG.length);
    assert.equal(gwBody.pointsBySeries.macro_liq_tga_balance?.[0]?.value, 785.4);

    const unknownGwRes = await handleAdminGatewayRequest(
      new Request("https://spontra.test/api/admin/macro/unknown", {
        headers: { authorization: `Bearer ${authToken}` },
      }),
      env,
      (req, gwEnv) => handleMacroAdminRequest(req, gwEnv),
    );
    assert.equal(unknownGwRes.status, 404);
  });
});
