import type { WorkspaceRuntimeValue } from "@cloudflare/computer";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { ResearchPlan, ResearchSkillConfig } from "../contract.ts";
import { buildDefaultSkillConfig } from "../store/skills.ts";
import { buildResearchHostModules, emptyWorkspaceWebState } from "./host.ts";
import { BUSINESS_TOOLS, type EvidenceEntry } from "../skills/business/evidence.ts";
import { getResearchSkill, skillTools } from "../skills/registry.ts";
import { researchToolGuide } from "./guide.ts";
import { permittedMethods, resolveTools } from "./policy.ts";
import { executeWebRead, executeWebSearch } from "../../../ai/computer/index.ts";

const business = buildDefaultSkillConfig({} as never, "business");
const replacement = [{ line: "企业云", industry: "cloud", models: ["usage"] }];
const item = { id: "q1", goal: "确认客户", status: "done" as const };

function fixture(skill: ResearchSkillConfig, env = {} as AnalysisEnv) {
  let plan: ResearchPlan = {
    summary: "初始计划",
    items: [{ ...item, findings: ["已有结论"], openQuestions: ["未知"], sources: ["原文"], addedInRound: 1 }],
  };
  const written: ResearchPlan[] = [];
  const recorded: EvidenceEntry[] = [];
  const state = emptyWorkspaceWebState();
  const localDocs: Parameters<typeof buildResearchHostModules>[0]["localDocs"] = [];
  const host = buildResearchHostModules({
    env,
    skill,
    ticker: "TEST",
    runId: "test",
    webState: state,
    referenceInputs: [{ kind: "text", label: "补充材料", content: "客户按年支付服务费" }],
    localDocs,
    onFilingRead: async (record) => {
      localDocs.push(record);
    },
    onEvidence: async (entries) => {
      recorded.push(...entries);
    },
    // Even if a future provider supplies extra handlers, only declared methods can be called.
    secModule: {
      readFiling: async ([, query]) => ({
        found: true, accessionNumber: "10", form: "8-K", filingDate: "2026-03-01", offset: 0,
        ...(query === "附件"
          ? { sourceId: "sec-10-2-0", filename: "ex99.htm", documentUrl: "https://issuer.test/ex99.htm", text: "客户按季度结算" }
          : { sourceId: "sec-10-1-0", filename: "main.htm", documentUrl: "https://issuer.test/main.htm", text: "销售由经销商负责" }),
      }),
      readOriginal: async () => ({ ok: true }),
      readTranscript: async () => ({ available: true }),
      readPriorFiling: async () => ({ available: true }),
      extra: async () => {
        throw Error("never accessible");
      },
    },
    getPlan: () => plan,
    getFollowupRound: () => 1,
    onUpdatePlan: async (next) => {
      plan = next;
    },
    workspaceWrite: async (_path, content) => {
      written.push(JSON.parse(content));
    },
    onStartFollowup: async () => {},
    onRecordSource: async () => {},
    onReportProgress: async () => {},
    onWebSearchUsed: async () => {},
  });
  const update = async (patch: WorkspaceRuntimeValue) =>
    (await host.research!.updatePlan!([patch], {} as never)) as { ok: boolean; method?: string };
  return { read: () => plan, update, written, host, state, recorded };
}

test("news refreshes cached searches and pages after ten minutes without changing other research", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../../../../migrations/0011_web_search_cache.sql", import.meta.url), "utf8"));
  const bucket = new Map<string, string>();
  const env = {
    DEEPSEEK_API_KEY: "offline",
    DB: { prepare: (sql: string) => ({
      bind: (...args: SQLInputValue[]) => ({
        first: async () => db.prepare(sql).get(...args) ?? null,
        run: async () => {},
      }),
    }) },
    SEC_FILINGS: {
      put: async (key: string, text: string) => { bucket.set(key, text); },
      get: async (key: string) => bucket.has(key) ? { text: async () => bucket.get(key)! } : null,
    },
  } as unknown as AnalysisEnv;
  const url = "https://ir.example.org/updates";
  let now = Date.parse("2026-01-01"), searches = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input: string) => {
    if (input === url) return new Response(`Release ${++reads}. `.repeat(60));
    assert.ok(input.endsWith("/tools/search"));
    return Response.json({ results: [
      { title: `Result ${++searches}`, url, snippet: "New release", date: null, rerank_score: 1 },
    ] });
  });
  const news = buildDefaultSkillConfig({} as never, "news");
  const check = async (skill: ResearchSkillConfig, expected: number) => {
    const { host, state } = fixture(skill, env);
    await host.web!.search!(["issuer updates"], {} as never);
    await host.web!.read!(["h1"], {} as never);
    assert.equal(state.hits[0].title, "Result " + expected);
    const page = Object.values(state.fetched)[0];
    assert.equal(page.finalUrl, url);
    assert.ok(page.text.startsWith(`Release ${expected}.`));
  };
  await check(business, 1);
  await check(news, 2);
  now += 10 * 60_000 - 1;
  await check(news, 2);
  now += 2;
  await check(news, 3);
  await check(business, 1);
  assert.deepEqual([searches, reads], [3, 3]);
});

test("reclassifying a business retains questions, evidence and follow-up progress", async () => {
  const { read, update, written } = fixture(business);
  const original = read();
  const result = await update({ businessLines: replacement });
  assert.equal(result.ok, true);
  assert.match(result.method!, /云计算/);
  assert.deepEqual(read(), { ...original, businessLines: replacement });
  assert.deepEqual(written, [read()]);
  await update({ items: [{ ...item, goal: "复查客户" }] });
  assert.deepEqual(read().items, [{ ...original.items[0], goal: "复查客户" }]);
  assert.deepEqual(read().businessLines, replacement);
});

test("malformed classifications leave the previously saved business plan untouched", async () => {
  const { read, update, written } = fixture(business);
  await update({ businessLines: replacement });
  const before = read();
  for (const businessLines of [[], [null], [...replacement, null], [{ line: "测试", industry: "unknown" }]]) {
    assert.equal((await update({ businessLines, items: [item] })).ok, false);
  }
  assert.equal((await update({ summary: "无任务" })).ok, false);
  assert.equal(read(), before);
  assert.equal(written.length, 1);
});

test("rewriting instructions preserves the general web tools, evidence locator and business filing reader", async () => {
  const edited = { ...business, version: 17, isDefault: false, instructionsMd: "只研究渠道", updatedBy: "admin" };
  const { update, read, host, state, recorded } = fixture(edited);
  assert.deepEqual(skillTools(edited), skillTools(business));
  assert.deepEqual(researchToolGuide(edited, true), researchToolGuide(business, true));
  assert.deepEqual(BUSINESS_TOOLS, ["collectEvidence"]);
  assert.deepEqual(Object.keys(host.business!), ["collectEvidence"]);
  assert.deepEqual(Object.keys(host.web!), ["search", "read"]);
  assert.match(researchToolGuide(edited, true), /collectEvidence/);
  assert.match(researchToolGuide(edited, true), /codemode:web/);
  assert.deepEqual(Object.keys(host.sec!), ["readFiling"]);
  assert.equal((await update({ businessLines: replacement })).ok, true);
  assert.deepEqual(read().businessLines, replacement);
  await host.sec!.readFiling!(["10"], {} as never);
  await host.business!.collectEvidence!(
    [[{ sourceId: "sec-10-1-0", quote: "销售由经销商负责", claim: "销售由经销商负责", scope: "报告期" }]],
    {} as never,
  );
  assert.equal(recorded[0]?.sourceId, "sec-10-1-0");
  assert.deepEqual(state.used, { searches: 0, webReads: 0 });
});

test("the evidence locator preserves the exhibit URL and refuses an exhibit quote against the primary", async () => {
  const { host, recorded } = fixture(business);
  const ctx = {} as never;
  await host.sec!.readFiling!(["10"], ctx);
  await host.sec!.readFiling!(["10", "附件"], ctx);
  const sources = await host.business!.collectEvidence!([], ctx) as { sourceId: string; title: string }[];
  assert.match(sources.find(s => s.sourceId === "sec-10-2-0")!.title, /ex99\.htm/);
  const quote = { quote: "客户按季度结算", claim: "客户按季度结算", scope: "报告期" };
  await host.business!.collectEvidence!([[
    { ...quote, sourceId: "sec-10-1-0" }, { ...quote, sourceId: "sec-10-2-0" },
  ]], ctx);
  assert.deepEqual(recorded.map(e => [e.sourceId, e.url]), [["sec-10-2-0", "https://issuer.test/ex99.htm"]]);
});

test("ordinary web reads supply business evidence without an additional search or read", async () => {
  const { host, state, recorded } = fixture({ ...business, maxSearches: 1 });
  const url = "https://retail.example.test/services";
  const policy = { operationId: "test", maxSearches: 1, maxWebReads: 1 };
  const { hits } = await executeWebSearch({} as never, policy, state, "合同期限", {
    searchProvider: async () => [{ url, title: "合同条款", snippet: "搜索摘要" }],
  });
  const hit = hits[0]!.id;
  await executeWebRead({} as never, policy, state, hit, {
    fetchPage: async () => ({ text: "门店采用年度合同" }),
  });
  const ctx = {} as never;
  await assert.rejects(async () => {
    await host.web!.search!(["额外搜索"], ctx);
  }, /allowance exhausted/);
  const page = (await host.web!.read!([hit], ctx)) as { id: string; text: string; reused: boolean };
  assert.match(page.text, /门店采用年度合同/);
  assert.ok(page.reused);
  assert.notEqual(page.id, hit);
  const evidence = { quote: "门店采用年度合同", claim: "门店采用年度合同", scope: "合同条款" };
  await host.business!.collectEvidence!([[{ ...evidence, sourceId: hit }]], ctx);
  assert.equal(recorded.length, 0);
  await host.business!.collectEvidence!([[{ ...evidence, sourceId: page.id }]], ctx);
  assert.equal(recorded[0]?.sourceId, page.id);
  assert.equal(recorded[0]?.url, url);
  assert.deepEqual(state.used, { searches: 1, webReads: 1 });
});

test("earnings cannot grant itself business tools by copying a business prompt", async () => {
  const copied = { ...buildDefaultSkillConfig({} as never, "earnings"), instructionsMd: business.instructionsMd };
  const { update, read, host } = fixture(copied);
  assert.equal(host.business, undefined);
  assert.deepEqual(Object.keys(host.web!), ["search", "read"]);
  assert.deepEqual(Object.keys(host.sec!), ["readOriginal", "readTranscript", "readPriorFiling"]);
  assert.doesNotMatch(researchToolGuide(copied, true), /codemode:business|readFiling\(/);
  assert.match(researchToolGuide(copied, true), /readTranscript/);
  await assert.rejects(update({ businessLines: replacement }));
  const result = await update({ businessLines: replacement, items: [item] });
  assert.equal(result.method, undefined);
  assert.equal(read().businessLines, undefined);
  assert.deepEqual(read().items[0]?.findings, []);
});

test("the network switch and zero search limit disable web tools but preserve offline evidence", async () => {
  for (const patch of [{ webSearchEnabled: false }, { maxSearches: 0 }]) {
    const config = { ...business, ...patch, instructionsMd: "请使用联网工具" };
    const { host, recorded } = fixture(config);
    assert.equal(host.web, undefined);
    assert.deepEqual(Object.keys(host.business!), ["collectEvidence"]);
    assert.doesNotMatch(researchToolGuide(config, true), /codemode:web/);
    assert.match(researchToolGuide(config, true), /collectEvidence/);
    await host.business!.collectEvidence!(
      [
        [
          {
            sourceId: "ref-1",
            quote: "按年支付服务费",
            claim: "客户按年支付服务费",
            scope: "服务费",
          },
        ],
      ],
      {} as never,
    );
    assert.equal(recorded.length, 1);
  }
  assert.doesNotMatch(researchToolGuide(business, false), /codemode:web/);
  assert.match(researchToolGuide(business, false), /collectEvidence/);
});

test("web and local evidence grants are independent and limited to the Skill declaration", () => {
  const declared = getResearchSkill("business").tools;
  const reduced = resolveTools({ ...declared, web: ["read"] }, business);
  assert.deepEqual(reduced.business, ["collectEvidence"]);
  assert.deepEqual(Object.keys(permittedMethods(reduced.web, { search: async () => null, read: async () => null })), [
    "read",
  ]);
  assert.deepEqual(resolveTools({ ...declared, business: [] }, business).business, []);
});
