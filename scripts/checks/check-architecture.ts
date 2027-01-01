import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Workspace } from "@cloudflare/computer";
import type { AnalysisEnv } from "../../src/operations.ts";
import ts from "typescript";
import { AGENT_TIERS } from "../../src/agents/types.ts";
import { RESEARCH_RUN_STATUSES } from "../../src/agents/research/contract.ts";
import { SYSTEM_PROMPT_MD } from "../../src/agents/research/prompts-source.ts";
import { SKILL_DEFAULTS } from "../../src/agents/research/store/skills.ts";
import { RESEARCH_SKILLS } from "../../src/agents/research/skills/registry.ts";
import { createResearchPiTools, createUtilsOnlyResearchModules } from "../../src/agents/research/tools/registry.ts";
import { createResearchSubagentExtension } from "../../src/agents/research/runtime/subagent.ts";
import { buildUserAgentTools, type UserAgentToolContext } from "../../src/agents/user/chat/tools.ts";
import { createInMemoryWorkspace } from "../../src/ai/computer/fs-helpers.ts";
import * as calculations from "../../src/ai/computer/utils.ts";

const read = (path: string) => readFileSync(path, "utf8");
const config = ts.parseConfigFileTextToJson("wrangler.jsonc", read("wrangler.jsonc")).config;
const workerTypes = read("worker-configuration.d.ts");
const readme = read("README.md");
const overview = diagramLabels("overview");
const research = diagramLabels("research-agent");
const user = diagramLabels("user-agent");

function diagramLabels(name: string): string[] {
  const file = `docs/architecture/${name}.excalidraw.svg`;
  const svg = read(file);
  assert.ok(readme.includes(`(${file})`), `Missing README diagram: ${file}`);
  assert.ok(svg.includes("payload-start") && svg.includes("payload-end"), `Export ${file} with scene data`);
  return Array.from(svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g), match => match[1]!.trim());
}

function sameNames(label: string, actual: string[], expected: string[]) {
  assert.deepEqual(actual.toSorted(), expected.toSorted(), `Update ${label} to match the runtime registry`);
}

const agents = config.durable_objects.bindings as Array<{ name: string; class_name: string }>;
sameNames("Agent bindings", agents.map(agent => agent.name), AGENT_TIERS.map(tier => `${tier.toUpperCase()}_AGENTS`));
for (const agent of agents) {
  assert.ok(overview.includes(agent.class_name), `Missing ${agent.class_name} in system diagram`);
  const labels = agent.name === "USER_AGENTS" ? user : research;
  assert.ok(labels.some(line => line.includes(agent.name)), `Missing ${agent.name} in Agent diagram`);
  assert.ok(workerTypes.includes(`${agent.name}: DurableObjectNamespace<import("./src/index").${agent.class_name}>`),
    "Regenerate worker-configuration.d.ts with wrangler types --config=wrangler.jsonc");
}

const bindings = [
  ...config.d1_databases, ...config.r2_buckets, ...config.worker_loaders, ...config.queues.producers,
] as Array<{ binding: string }>;
const overviewWords = new Set(overview.join(" ").split(/[^A-Za-z0-9_]+/));
for (const { binding } of bindings) assert.ok(overviewWords.has(binding), `Missing ${binding} in system diagram`);

const modules = createUtilsOnlyResearchModules();
const workspace = createInMemoryWorkspace();
const workspaceTools = createResearchPiTools(workspace as unknown as Workspace);
const subagentTools = createResearchSubagentExtension().tools ?? [];
const userTools = buildUserAgentTools({} as UserAgentToolContext);
const lifecycle = new Set<string>(RESEARCH_RUN_STATUSES);
const methodLabels = research
  .filter(line => /^[a-z][a-zA-Z0-9 ]*$/.test(line) && !lifecycle.has(line))
  .flatMap(line => line.split(/\s+/));
sameNames("research tools in the diagram", methodLabels, [
  ...workspaceTools.map(tool => tool.name),
  ...Object.keys(calculations),
]);
for (const key of Object.keys(modules)) assert.ok(research.some(line => line.startsWith(key)), `Missing ${key}`);
for (const tool of subagentTools) assert.ok(research.includes(tool.name), `Missing subagent tool ${tool.name} in research diagram`);
for (const sdkTool of ["web_search", "web_fetch"]) {
  assert.ok(research.includes(sdkTool), `Missing SDK web tool ${sdkTool} in research diagram`);
}
const eventNames = new Set([
  "research_published", "filing_published", "portfolio_news",
  "portfolio_sync", "macro_signal", "macro_sync",
  "market_signals_batch", "earnings_preview", "option_expiry", "scheduled_digest",
]);
const userMethods = user.filter(line => /^[a-z]+(?:_[a-z]+)+$/.test(line) && !eventNames.has(line));
sameNames("user tools in the diagram", userMethods, userTools.map(tool => tool.name));

function promptImports(path: string, module: string) {
  const markdown = read(path);
  const statements = markdown.matchAll(/import\s*\{([^}]+)\}\s*from\s*["'](codemode:\w+)["']/g);
  return [...statements]
    .filter(match => match[2] === module)
    .flatMap(match => match[1]!.split(",").map(name => name.trim()));
}

const system = "src/agents/research/prompts/system.md";
sameNames("shared math prompt", promptImports(system, "codemode:utils"), Object.keys(calculations));
for (const retired of ["codemode:research", "codemode:web", "codemode:sec", "codemode:business"]) {
  sameNames(`shared prompt (${retired} retired)`, promptImports(system, retired), []);
}
assert.equal(read(system).trim(), SYSTEM_PROMPT_MD, "Run npm run prepare:assets to refresh system instructions");

const announcement = {
  ticker: "TEST", title: "Product release", summary: "", url: "https://example.org/announcement", publishedAt: "2026-01-01T00:00:00Z",
};
for (const skill of Object.values(RESEARCH_SKILLS)) {
  await skill.prepareWorkspace({} as AnalysisEnv, {
    runId: "architecture", ticker: "TEST", objective: "",
    referenceInputs: skill.id === "news" ? [{ kind: "text", label: "news", content: JSON.stringify(announcement) }] : [],
    // Exercise the actual skill registration without contacting a live price feed.
    journal: {
      get: key => key === "news-context" ? JSON.stringify({
        lead: announcement, asOf: announcement.publishedAt, issuers: [], index: [], passages: [], prior: [],
      }) : key === "valuation" ? JSON.stringify({
        basis: { ticker: "TEST", asOf: "2026-01-01T00:00:00Z", business: { drivers: { ticker: "TEST", drivers: [] } } },
        documents: [], filings: [], previous: null,
      }) : key === "snapshot" ? JSON.stringify({
        ticker: "TEST", name: "Test", asOf: "2026-01-01T00:00:00Z", currency: null,
        quote: null, closes: [], financials: "", filings: [], prior: null, context: "",
      }) : key === "earnings-snapshot" ? JSON.stringify({
        ticker: "TEST", companyName: "Test Corp", accessionNumber: "", dataAsOf: "2026-01-01",
        filing: null, materialRef: null, transcript: null, financialsCsv: "", quarterCount: 0, priorFilings: [],
      }) : key === "business-snapshot" ? JSON.stringify({
        ticker: "TEST", companyName: "Test Corp", dataAsOf: "2026-01-01", latestPeriod: null,
        currency: null, fiscalYearEndMonth: null, productLeads: [], financialsCsv: "", quarterCount: 0,
        transcripts: [], filings: [], priorFilings: [],
      }) : null,
      putOnce: () => assert.fail("Architecture checks must not overwrite inputs"),
    },
  });
  const instructions = `src/agents/research/skills/${skill.id}/SKILL.md`;
  for (const retired of ["codemode:research", "codemode:web", "codemode:sec", "codemode:business"]) {
    sameNames(`${instructions} (${retired} retired)`, promptImports(instructions, retired), []);
  }
  assert.equal(read(instructions).trim(), SKILL_DEFAULTS[skill.id].instructionsMd, "Run npm run prepare:assets to refresh skill instructions");
}
console.log(`Architecture matches ${agents.length} Agents, ${workspaceTools.length} workspace tools, ${Object.keys(modules).length} module, 2 SDK web tools and ${userTools.length} UserAgent tools.`);
