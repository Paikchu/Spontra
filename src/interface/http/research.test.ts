import assert from "node:assert/strict";
import test from "node:test";
import type { ResearchPublicationDetail, ResearchPublicationSummary } from "../../agents/research/contract.ts";
import { publishedResearchFixture } from "../services/research.test-fixture.ts";
import { handlePublicGatewayRequest } from "./public-gateway.ts";

const request = (suffix: string, method = "GET") =>
  new Request("https://example.test/api/business/v2/research" + suffix, { method });

test("v2 reads only published expectations for the ticker and supports subject and edition links", async t => {
  const { env, prior, current, bodies } = publishedResearchFixture(t);
  const read = (suffix: string) => handlePublicGatewayRequest(request(suffix), env);
  const list = await read("?skill=expectations&ticker=alpha");
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  const result = await list.json() as { publications: ResearchPublicationSummary[] };
  assert.equal(result.publications.length, 1);
  const item = result.publications[0]!;
  assert.equal(item.publicationId, current);
  assert.equal(item.subjectKey, "expectations:ALPHA");
  assert.equal(item.skillId, "expectations");
  assert.ok(!("bodyMarkdown" in item));

  const history = await read("?skill=expectations&ticker=ALPHA&includeVersions=1");
  const versions = await history.json() as { publications: ResearchPublicationSummary[] };
  assert.deepEqual(versions.publications.map(p => [p.publicationId, p.isCurrent]), [[current, true], [prior, false]]);

  const detail = await read("/expectations%3AALPHA");
  assert.equal(detail.status, 200);
  assert.equal(detail.headers.get("cache-control"), "private, no-store");
  const full = await detail.json() as ResearchPublicationDetail;
  assert.equal(full.publicationId, current);
  assert.equal(full.bodyMarkdown, bodies.get("reports/" + current + ".md"));
  const old = await read("/expectations:ALPHA?version=1");
  assert.equal((await old.json() as { publicationId: string }).publicationId, prior);
  assert.deepEqual(await (await read("/" + current)).json(), full);
  assert.equal((await read("/expectations:UNKNOWN")).status, 404);
  assert.equal((await read("/expectations:ALPHA?version=99")).status, 404);
  bodies.clear();
  assert.equal((await read("/" + current)).status, 404);
});

test("expectations use the existing read limiter and do not accept write or generation requests", async t => {
  const { env, queries } = publishedResearchFixture(t);
  const disabled = { ...env, PUBLIC_READ_LIMIT: undefined };
  assert.equal((await handlePublicGatewayRequest(request("?skill=expectations"), disabled)).status, 429);
  assert.equal((await handlePublicGatewayRequest(request("/expectations:ALPHA"), disabled)).status, 429);
  assert.equal((await handlePublicGatewayRequest(request("?skill=expectations", "POST"), env)).status, 405);
  assert.equal((await handlePublicGatewayRequest(request("?skill=unregistered"), env)).status, 400);
  assert.equal((await handlePublicGatewayRequest(request("?skill=news"), env)).status, 400);
  assert.equal((await handlePublicGatewayRequest(request("/expectations:ALPHA?generate=1"), env)).status, 404);
  assert.deepEqual(queries, []);
});
