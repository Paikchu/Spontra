import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";

test("retired library reads and material mutations never reach the admin handler", async () => {
  const env = { REPORT_ADMIN_PASSWORD: "local-test" } as unknown as AnalysisEnv;
  const material = "materials/TEST/0000001234-26-000001";
  for (const [method, path] of [
    ["GET", "companies/TEST"], ["POST", "companies/TEST/sync"],
    ["GET", material], ["GET", material + "/index"], ["GET", material + "/slices"],
    ["GET", material + "/markdown"], ["POST", material + "/prepare"], ["POST", material + "/prepare-pilot"],
  ] as const) {
    const request = new Request("https://example.test/api/admin/library/" + path, { method });
    const response = await handleAdminGatewayRequest(request, env, async () => assert.fail("obsolete route"));
    assert.equal(response.status, 404);
  }
});
