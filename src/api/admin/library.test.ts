import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handleLibraryAdminRequest } from "./library.ts";

test("admin gateway serves only GET slices from the requested pinned material", async () => {
  const ref = { ticker: "TEST", accession: "0000001234-26-000001", version: "frozen" };
  const state = { status: "ready", ref };
  const snapshot = {
    ref,
    tables: [],
    facts: [],
    documents: [],
    coverage: {},
    blocks: [
      {
        id: "b1",
        kind: "paragraph",
        storage: "inline",
        text: "Revenue rose.",
        locator: { page: null },
        filename: "report.htm",
      },
    ],
  };
  const env = {
    REPORT_ADMIN_PASSWORD: "local-test",
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ payload: JSON.stringify(state) }) }) }) },
    SEC_FILINGS: { get: async () => Response.json(snapshot) },
  } as unknown as AnalysisEnv;
  const get = (version: string, method = "GET", action = "slices") =>
    handleAdminGatewayRequest(
      new Request(
        "https://example.test/api/admin/library/materials/TEST/" + ref.accession + "/" + action + "?version=" + version,
        { method },
      ),
      env,
      handleLibraryAdminRequest,
    );
  const result = await get(ref.version);
  assert.equal(result.status, 200);
  const body = (await result.json()) as { slices: { content: string }[] };
  assert.match(body.slices[0]!.content, /Revenue rose/);
  const inputs = await get(ref.version + "&view=inputs", "GET", "index");
  assert.deepEqual(await inputs.json(), { ref, tables: [], facts: [], documents: [] });
  assert.equal((await get("stale")).status, 409);
  assert.equal((await get(ref.version, "POST")).status, 404);
  assert.equal((await get(ref.version, "GET", "unknown")).status, 404);
});
