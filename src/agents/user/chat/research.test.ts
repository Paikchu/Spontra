import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { publishedResearchFixture } from "../../../interface/services/research.test-fixture.ts";
import { loadPortfolioTickerEnrichments } from "../portfolio-risk/enrichment.ts";
import { isProactiveResearchSkill, type UserAgentCard } from "./contract.ts";
import { dispatchPipelineEventsToUserAgents } from "./events.ts";
import { buildUserAgentTools } from "./tools.ts";

function fixture(t: TestContext) {
  const data = publishedResearchFixture(t);
  const cards: UserAgentCard[] = [];
  const tools = buildUserAgentTools({
    env: data.env, watchlist: [], userHash: "test-user", operationId: "test-operation", hasPortfolioAccess: false,
    readGuardrails: () => [], upsertGuardrail: () => undefined, deleteGuardrail: () => false,
    getCachedPortfolio: async () => null, onToolProgress: () => undefined, emitCard: card => cards.push(card),
  });
  const run = async (name: string, args: unknown) => JSON.parse(await tools.find(tool => tool.name === name)!.execute(args));
  return { ...data, run, cards };
}

test("UserAgent keeps the market expectations outline and sections separate from business and earnings", async t => {
  const { run, current, business } = fixture(t);
  const all = await run("read_company_research", { ticker: "alpha" });
  assert.equal(all.business.publicationId, business);
  assert.equal(all.filings.length, 1);
  assert.equal(all.filings[0].skillId, "earnings");
  assert.equal(all.expectations.publicationId, current);
  assert.equal(all.expectations.skillId, "expectations");
  assert.equal(all.expectations.subjectKey, "expectations:ALPHA");
  assert.equal(all.expectations.toc[1].title, "核验依据");
  assert.equal(all.valuationStatus, "unavailable");
  assert.equal(all.valuation, null);

  const only = await run("read_company_research", { ticker: "alpha", sections: ["expectations"] });
  assert.deepEqual(only.expectations, all.expectations);
  assert.equal(only.business, null);
  assert.deepEqual(only.filings, []);
  const businessOnly = await run("read_company_research", { ticker: "ALPHA", sections: ["business"] });
  assert.equal(businessOnly.expectations, null);
  const section = await run("read_research_report", { publicationId: only.expectations.subjectKey, sectionIndex: 2 });
  assert.equal(section.mode, "section");
  assert.equal(section.publication.publicationId, current);
  assert.equal(section.sectionMarkdown, "## 核验依据\n\n" + current + " 的证据。");
  const full = await run("read_research_report", { publicationId: current });
  assert.equal(full.mode, "full");
  assert.equal(full.publication.skillId, "expectations");
  const shareClass = await run("read_company_research", { ticker: "bravo-a", sections: ["expectations"] });
  assert.equal(shareClass.expectations.subjectKey, "expectations:BRAVO.A");
  const missing = await run("read_company_research", { ticker: "UNKNOWN", sections: ["expectations"] });
  assert.equal(missing.expectations, null);
});

test("research cards resolve the actual publication before assigning a skill or an accession", async t => {
  const { run, current, cards } = fixture(t);
  const card = { kind: "research_publication", ticker: "alpha", publicationId: "expectations:ALPHA",
    title: "市场预期", summary: "核对经营预期", badge: "财报", accessionNumber: "wrong" };
  assert.equal((await run("attach_report_card", card)).attached, true);
  const first = cards[0];
  assert.ok(first?.kind === "report_link" && first.target.kind === "research_publication");
  assert.equal(first.badge, "市场预期");
  assert.equal(first.target.publicationId, current);
  assert.equal(first.target.skillId, "expectations");
  assert.equal(first.target.accessionNumber, null);
  assert.equal((await run("attach_report_card", { ...card, publicationId: current, skillId: "expectations" })).attached, true);
  for (const mismatch of [{ ticker: "BRAVO" }, { skillId: "business" }, { publicationId: "unpublished" }]) {
    assert.ok((await run("attach_report_card", { ...card, ...mismatch })).error);
  }
  assert.equal(cards.length, 2);
});

test("expectations-only coverage is readable but never sent to existing proactive subscribers", async t => {
  const { db, env, current, queries } = publishedResearchFixture(t);
  assert.equal((await loadPortfolioTickerEnrichments(db, ["BRAVO-A"]))["BRAVO-A"]?.researchLink?.covered, true);
  assert.equal(isProactiveResearchSkill("earnings"), true);
  assert.equal(isProactiveResearchSkill("business"), true);
  assert.equal(isProactiveResearchSkill("expectations"), false);
  assert.equal(isProactiveResearchSkill("valuation"), false);
  const pipelineEnv = { ...env, USER_AGENTS: { idFromName: () => assert.fail(), get: () => assert.fail() } };
  const event = { type: "research.published", ticker: "ALPHA" };
  const expected = { dispatched: 0, triggered: 0 };
  const before = queries.length;
  assert.deepEqual(await dispatchPipelineEventsToUserAgents(pipelineEnv, [
    { ...event, detail: { publicationId: current, skillId: "expectations" } },
  ]), expected);
  assert.equal(queries.length, before);
  assert.deepEqual(await dispatchPipelineEventsToUserAgents(pipelineEnv, [
    { ...event, detail: { publicationId: current } },
  ]), expected);
});
