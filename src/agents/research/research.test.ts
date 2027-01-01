import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { validateRegistry } from "../../pipeline/registry.ts";
import { routeEvents } from "../../pipeline/router.ts";
import type { EventMessage } from "../../pipeline/messages.ts";
import { readMeterStatus, researchBudgetNotice } from "../../ai/pi/request-budget.ts";
import { executeWebRead, executeWebSearch } from "../../ai/computer/index.ts";
import { BUSINESS_SKILL_MD } from "./prompts-source.ts";
import { businessReportIssue } from "./skills/business/report.ts";
import { extractValuationDrivers } from "./skills/business/valuation.ts";
import { validatePlanPatch } from "./planner.ts";
import {
  extractMarkdownMeta,
  extractMarkdownSection,
  readerSourceIssue,
  validateMarkdownReport,
} from "./reports/validate.ts";
import {
  publishMarkdownReport,
  readPublishedResearch,
  readPublishedResearchSection,
} from "./store/publications.ts";
import type { Workspace, WorkspaceModuleCallContext } from "@cloudflare/computer";
import { getResearchSkill } from "./skills/registry.ts";
import { createInMemoryWorkspace } from "../../ai/computer/fs-helpers.ts";
import {
  createReadOnlyResearchModules,
  createResearchModules,
  createResearchPiTools,
  READ_ONLY_CODEMODE_BACKEND_ID,
} from "./tools/registry.ts";
import { buildResearchHostModules, describeResearchAccess, emptyWorkspaceWebState } from "./tools/host.ts";
import type { ResearchPlan, ResearchSkillConfig, ResearchSkillId } from "./contract.ts";

function makeMemoryR2(onPut?: (key: string, value: string) => string) {
  const store = new Map<string, string>();
  const reads: string[] = [];
  return {
    store, reads,
    bucket: {
      async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) {
        const text = String(value);
        store.set(key, onPut ? onPut(key, text) : text);
      },
      async get(key: string) {
        reads.push(key);
        const text = store.get(key);
        if (text === undefined) return null;
        return {
          async text() {
            return text;
          },
        };
      },
      async delete(key: string | string[]) {
        for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
      },
    } as unknown as R2Bucket,
  };
}

type PubRow = {
  publication_id: string;
  subject_key: string;
  skill_id: string;
  ticker: string;
  accession_number: string | null;
  version_number: number;
  run_id: string;
  title: string;
  summary: string;
  toc_json: string;
  body_r2_key: string;
  materials_r2_prefix: string | null;
  content_sha256: string;
  data_as_of: string;
  published_at: string;
};

type CurRow = {
  subject_key: string;
  skill_id: string;
  ticker: string;
  accession_number: string | null;
  publication_id: string;
  version_number: number;
  published_at: string;
  updated_at: string;
};

function makePublicationsD1() {
  const pubs: PubRow[] = [];
  const current = new Map<string, CurRow>();
  const outbox: Array<{ sql: string; binds: unknown[] }> = [];

  function makeStmt(sql: string, binds: unknown[] = []) {
    return {
      sql,
      binds,
      bind(...args: unknown[]) {
        return makeStmt(sql, args);
      },
      async first<T>() {
        const norm = sql.replace(/\s+/g, " ").trim();
        if (norm.includes("MAX(version_number)")) {
          const subjectKey = binds[0] as string;
          const matching = pubs.filter((p) => p.subject_key === subjectKey);
          const maxVer = matching.reduce((m, p) => Math.max(m, p.version_number), 0);
          return { max_ver: maxVer } as T;
        }
        if (norm.includes("WHERE (p.publication_id = ? OR p.subject_key = ?) AND p.version_number = ?")) {
          const p = pubs.find(r => (r.publication_id === binds[0] || r.subject_key === binds[1]) && r.version_number === binds[2]);
          return p ? { ...p, current_publication_id: current.get(p.subject_key)?.publication_id ?? null } as T : null;
        }
        if (norm.includes("FROM research_publications p") && norm.includes("WHERE p.publication_id = ?")) {
          const id = binds[0] as string;
          const p = pubs.find((r) => r.publication_id === id);
          if (!p) return null;
          return {
            ...p,
            current_publication_id: current.get(p.subject_key)?.publication_id ?? null,
          } as T;
        }
        if (norm.includes("FROM research_current_publications c") && norm.includes("WHERE c.subject_key = ?")) {
          const key = binds[0] as string;
          const c = current.get(key);
          if (!c) return null;
          const p = pubs.find((r) => r.publication_id === c.publication_id);
          if (!p) return null;
          return { ...p, current_publication_id: c.publication_id } as T;
        }
        return null;
      },
      async all<T>() {
        const norm = sql.replace(/\s+/g, " ").trim();
        if (norm.includes("SELECT p.publication_id, p.version_number")) {
          const subjectKey = binds[0] as string;
          const rows = pubs
            .filter((p) => p.subject_key === subjectKey)
            .sort((a, b) => b.version_number - a.version_number)
            .map((p) => ({
              publication_id: p.publication_id,
              version_number: p.version_number,
              title: p.title,
              published_at: p.published_at,
              data_as_of: p.data_as_of,
              run_id: p.run_id,
              is_current: current.get(subjectKey)?.publication_id === p.publication_id ? 1 : 0,
            }));
          return { results: rows as T[], success: true, meta: {} };
        }
        return { results: [] as T[], success: true, meta: {} };
      },
      async run() {
        const norm = sql.replace(/\s+/g, " ").trim();
        if (norm.startsWith("INSERT INTO research_publications")) {
          const [
            publication_id, subject_key, skill_id, ticker, accession_number, version_number,
            run_id, title, summary, toc_json, body_r2_key, materials_r2_prefix,
            content_sha256, data_as_of, published_at,
          ] = binds;
          pubs.push({
            publication_id: publication_id as string,
            subject_key: subject_key as string,
            skill_id: skill_id as string,
            ticker: ticker as string,
            accession_number: (accession_number as string | null) ?? null,
            version_number: Number(version_number),
            run_id: run_id as string,
            title: title as string,
            summary: summary as string,
            toc_json: toc_json as string,
            body_r2_key: body_r2_key as string,
            materials_r2_prefix: (materials_r2_prefix as string | null) ?? null,
            content_sha256: content_sha256 as string,
            data_as_of: data_as_of as string,
            published_at: published_at as string,
          });
        } else if (norm.startsWith("INSERT INTO research_current_publications")) {
          const [
            subject_key, skill_id, ticker, accession_number, publication_id,
            version_number, published_at, updated_at,
          ] = binds;
          const key = subject_key as string;
          const nextVer = Number(version_number);
          const existing = current.get(key);
          if (!existing || nextVer > existing.version_number) {
            current.set(key, {
              subject_key: key,
              skill_id: skill_id as string,
              ticker: ticker as string,
              accession_number: (accession_number as string | null) ?? null,
              publication_id: publication_id as string,
              version_number: nextVer,
              published_at: published_at as string,
              updated_at: updated_at as string,
            });
          }
        } else if (norm.includes("pipeline_outbox")) {
          outbox.push({ sql: norm, binds });
        }
        return { success: true, meta: {} };
      },
    };
  }

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const s of stmts) results.push(await s.run());
      return results;
    },
  } as unknown as D1Database;

  return { db, pubs, current, outbox };
}

function makeSampleMarkdown(repeatFiller = 1): string {
  const filler = "该公司的核心订阅业务保持稳健增长，客户留存率维持高位，同时研发投入聚焦于自动化工具与工作流集成，长期护城河体现在高频业务数据沉淀与高昂的迁移成本。".repeat(repeatFiller);
  return `# Intuit 商业模式与护城河深度研究

核心结论：Intuit 凭借中小企业与报税软件的双飞轮维持强劲现金流，但 AI 助手与免费报税政策正在重塑中低端客户获取成本。

## 一、核心业务结构

${filler}

| 业务分部 | 定位 | 关键优势 |
| --- | --- | --- |
| Small Business | 企业财务 | 高迁移成本 |
| Consumer | 个人报税 | 品牌认知强 |

## 二、竞争壁垒与风险

${filler}

### 2.1 AI 竞争压力

生成式 AI 降低基础问答门槛，但报税合规、税务责任与历史凭证集成仍具备较强壁垒。

## 参考资料

- [SEC 年度报告](https://www.sec.gov/edgar/searchedgar/companysearch)
`;
}

function makeSkillConfig(overrides: Partial<ResearchSkillConfig> = {}): ResearchSkillConfig {
  return {
    skillId: "business",
    version: 1,
    isActive: true,
    displayName: "公司业务分析",
    providerId: null,
    modelId: "test-model",
    reasoningEffort: "medium",
    webSearchEnabled: true,
    maxWallMs: 300_000,
    maxTokens: 100_000,
    maxSearches: 6,
    maxFollowupRounds: 2,
    defaultObjective: "分析公司商业模式与护城河",
    instructionsMd: "输出中文 Markdown 报告",
    updatedBy: "system",
    createdAt: "2026-12-26T00:00:00Z",
    isDefault: true,
    ...overrides,
  };
}

describe("research markdown validation & metadata extraction", () => {
  it("extracts H1 title, opening summary prose, and ##/### TOC entries without LLM calls", () => {
    const md = makeSampleMarkdown(2);
    const meta = extractMarkdownMeta(md);
    assert.equal(meta.title, "Intuit 商业模式与护城河深度研究");
    assert.match(meta.summary, /核心结论：Intuit/);
    assert.equal(meta.toc.length, 4);
    assert.deepEqual(
      meta.toc.map((t) => ({ index: t.index, level: t.level, title: t.title })),
      [
        { index: 1, level: 2, title: "一、核心业务结构" },
        { index: 2, level: 2, title: "二、竞争壁垒与风险" },
        { index: 3, level: 3, title: "2.1 AI 竞争压力" },
        { index: 4, level: 2, title: "参考资料" },
      ],
    );

    const sec = extractMarkdownSection(md, 3);
    assert.ok(sec);
    assert.equal(sec.title, "2.1 AI 竞争压力");
    assert.equal(sec.level, 3);
    assert.match(sec.content, /生成式 AI/);
  });

  it("skips leading data-source metadata blockquotes when extracting report summary", () => {
    const md = [
      "# NVIDIA 2027财年第三季度财报分析：业绩创新高但毛利率指引承压",
      "",
      "> 数据来源：NVIDIA 于 2026-12-09 提交的 Form 10-Q 与业绩电话会记录。",
      "> 除注明外，金额单位为百万美元，比率为本报告自行计算。",
      "",
      "---",
      "",
      "## 一、核心结论",
      "",
      "1. **增长仍在加速**：三季度营收 1,158.44 亿美元，同比 +103.2%，毛利率 74.8%。",
    ].join("\n");
    const meta = extractMarkdownMeta(md, "earnings");
    assert.doesNotMatch(meta.summary, /数据来源|金额单位/);
    assert.match(meta.summary, /增长仍在加速：三季度营收 1,158\.44 亿美元/);

    const withBoldMeta = [
      "# ACME 2026Q1 财报分析",
      "",
      "**报告期**：截至 2026-03-31",
      "**数据口径**：GAAP 合并报表口径",
      "",
      "> 核心结论：营收同比增长 24%，经营利润率扩张 180 bps。",
    ].join("\n");
    const meta2 = extractMarkdownMeta(withBoldMeta, "earnings");
    assert.doesNotMatch(meta2.summary, /报告期|数据口径/);
    assert.match(meta2.summary, /核心结论：营收同比增长 24%/);
  });

  it("asks for public sources instead of internal file or tool references", () => {
    for (const name of ["/workspace/in/filing/fulltext.txt", "financials-history.csv", "codemode:utils", "market.json", "transcript.md"])
      assert.match(readerSourceIssue("数据来源 " + name)!, /公开链接/);
    assert.equal(readerSourceIssue("据[季度财务表](https://example.org/financials.csv)计算，尚未核实管理层指引。"), null);
  });

  it("rejects empty, too-short, missing H1, dangerous HTML/JS URIs, and unbalanced code fences", () => {
    assert.equal(validateMarkdownReport("   ").ok, false);
    assert.equal(validateMarkdownReport("# 太短了\n\n仅有寥寥数语。").ok, false);

    const noH1 = makeSampleMarkdown(2).replace(/^# .+\n/, "");
    const noH1Res = validateMarkdownReport(noH1);
    assert.equal(noH1Res.ok, false);
    if (!noH1Res.ok) assert.match(noH1Res.reason, /一级标题/);

    const xssScript = `${makeSampleMarkdown(2)}\n<script>alert(1)</script>\n`;
    assert.equal(validateMarkdownReport(xssScript).ok, false);

    const xssIframe = `${makeSampleMarkdown(2)}\n<iframe src="https://evil.example"></iframe>\n`;
    assert.equal(validateMarkdownReport(xssIframe).ok, false);

    const xssUri = `${makeSampleMarkdown(2)}\n[点击](javascript:alert(1))\n`;
    assert.equal(validateMarkdownReport(xssUri).ok, false);

    const unbalancedFence = `${makeSampleMarkdown(2)}\n\`\`\`ts\nconst x = 1;\n`;
    const fenceRes = validateMarkdownReport(unbalancedFence);
    assert.equal(fenceRes.ok, false);
    if (!fenceRes.ok) assert.match(fenceRes.reason, /代码块围栏/);

    const valid = validateMarkdownReport(makeSampleMarkdown(2));
    assert.equal(valid.ok, true);
  });
});

describe("research planner & follow-up budget", () => {
  const basePlan: ResearchPlan = {
    summary: "初始计划",
    items: [
      { id: "q1", goal: "拆解收入结构", status: "done", findings: ["订阅占比高"], openQuestions: [], sources: ["10-K"], addedInRound: 0 },
      { id: "q2", goal: "分析竞争壁垒", status: "pending", findings: [], openQuestions: [], sources: [], addedInRound: 0 },
    ],
  };

  it("validates plan patch additions, edits, removals, and rejects empty plans", () => {
    const empty = validatePlanPatch(basePlan, { items: [] });
    assert.equal(empty.ok, false);

    const patched = validatePlanPatch(basePlan, {
      summary: "调整后的研究计划",
      items: [
        { id: "q1", goal: "拆解核心收入结构" },
        { id: "q3", goal: "调查免费报税政策进展" },
      ],
    });
    assert.equal(patched.ok, true);
    if (patched.ok) {
      assert.equal(patched.plan.summary, "调整后的研究计划");
      assert.equal(patched.plan.items.length, 2);
      assert.equal(patched.plan.items[0]?.status, "done");
      assert.deepEqual(patched.plan.items[0]?.findings, ["订阅占比高"]);
      assert.equal(patched.plan.items[1]?.id, "q3");
      assert.equal(patched.plan.items[1]?.status, "pending");
    }
  });

  it("enforces maxFollowupRounds in buildResearchHostModules", async () => {
    let followupRound = 0;
    const recordedRounds: number[] = [];
    const host = buildResearchHostModules({
      env: {} as never,
      skill: makeSkillConfig({ maxFollowupRounds: 2, webSearchEnabled: false }),
      ticker: "INTU",
      runId: "run_test_1",
      webState: emptyWorkspaceWebState(),
      getPlan: () => basePlan,
      getFollowupRound: () => followupRound,
      onUpdatePlan: async () => {},
      onStartFollowup: async (round) => {
        followupRound = round;
        recordedRounds.push(round);
      },
      onRecordSource: async () => {},
      onReportProgress: async () => {},
      onWebSearchUsed: async () => {},
    });

    assert.ok(host.research);
    const ctx = {} as never;
    const r1 = (await host.research.startFollowupRound([{ reason: "补充政策依据", newQuestions: ["核实最新 IRS 公告"] }], ctx)) as { ok: boolean; round?: number; remainingRounds: number };
    assert.equal(r1.ok, true);
    assert.equal(r1.round, 1);
    assert.equal(r1.remainingRounds, 1);

    const r2 = (await host.research.startFollowupRound([{ reason: "补充竞品变化", newQuestions: ["比较主要对手定价"] }], ctx)) as { ok: boolean; round?: number; remainingRounds: number };
    assert.equal(r2.ok, true);
    assert.equal(r2.round, 2);
    assert.equal(r2.remainingRounds, 0);

    const r3 = (await host.research.startFollowupRound([{ reason: "继续补查", newQuestions: ["超额问题"] }], ctx)) as { ok: boolean; remainingRounds: number };
    assert.equal(r3.ok, false);
    assert.equal(r3.remainingRounds, 0);
    assert.deepEqual(recordedRounds, [1, 2]);
  });
});

async function valuationFixture() {
  const rawMarkdown = (makeSampleMarkdown(2) + `
## 估值假设与验证信号

### 试用转付费推动销量
- 变量：销量
- 传导：更多试用客户签约，新增订阅数提高。
- 依据：[产品文档](https://product.example.test/plan) 允许试用。
- 反证：未披露实际转化率。
- 信心：中
- 指标：试用转付费人数
- 复核：下次电话会
- 上调：转化人数连续增加
- 下调：转化人数回落

### 新增功能带来溢价
- 变量：定价
- 传导：客户升级到更贵的方案后平均价格上升。
- 依据：[产品文档](https://product.example.test/plan) 提供付费升级。
- 反证：竞争对手可能免费提供相同功能。
- 信心：中
- 指标：高级套餐占比
- 复核：下次发布会
- 上调：客户主动升级
- 下调：靠折扣维持续约
`).replaceAll("\n", "\r\n");
  const ticker = "INTU", dataAsOf = "2026-12-26";
  const result = await extractValuationDrivers(rawMarkdown, ticker, dataAsOf, [
    { id: "w123", title: "产品文档", url: "https://product.example.test/plan", text: "允许试用，提供付费升级。" },
  ]);
  assert.ok(result.ok);
  return {
    subjectKey: "business:INTU", skillId: "business" as const, ticker, accessionNumber: null,
    runId: "with_drivers", dataAsOf, rawMarkdown, valuationDrivers: result.value,
  };
}

describe("research publication CAS safety & UserAgent section reader", () => {
  it("publishes the agent's market research as one Markdown file and keeps version history", async () => {
    const r2 = makeMemoryR2(), d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const rawMarkdown = readFileSync(new URL("../../../docs/market-expectations-baseline.md", import.meta.url), "utf8").trim();
    const input = {
      subjectKey: "expectations:DEMO", skillId: "expectations" as const,
      ticker: "DEMO", accessionNumber: null, runId: "expectations-run", rawMarkdown,
      dataAsOf: "2026-11-06T23:00:00.000Z",
    };
    const first = await publishMarkdownReport(env, input);
    assert.ok(first.ok);
    assert.equal(first.publication.bodyMarkdown, rawMarkdown);
    assert.equal(r2.store.size, 1);
    assert.equal(d1.pubs[0].materials_r2_prefix, null);
    const second = await publishMarkdownReport(env, {
      ...input, runId: "next", rawMarkdown: rawMarkdown + "\n\n## 新披露后的市场变化\n\n公司更新了下一期的交付计划。",
    });
    assert.ok(second.ok);
    assert.equal(second.publication.versionNumber, 2);
    assert.equal(d1.current.get(input.subjectKey)?.publication_id, second.publication.publicationId);
    assert.equal(r2.store.get(d1.pubs[0].body_r2_key), rawMarkdown);
  });

  it("binds valuation JSON to the published version and loads it only for details or the valuation chapter", async () => {
    const r2 = makeMemoryR2(), d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const input = await valuationFixture();
    const published = await publishMarkdownReport(env, input);
    assert.ok(published.ok);
    assert.deepEqual(published.publication.valuationDrivers, input.valuationDrivers);
    assert.equal(published.publication.contentSha256, input.valuationDrivers.reportSha256);
    const chapter = published.publication.toc.find(h => h.title === "估值假设与验证信号")!;
    const key = d1.pubs[0]!.materials_r2_prefix + "/valuation-drivers.json";
    assert.ok(key.includes(published.publication.publicationId));
    assert.deepEqual(JSON.parse(r2.store.get(key)!), input.valuationDrivers);
    r2.reads.length = 0;
    for (const index of [undefined, 1, chapter.index + 1]) {
      const section = await readPublishedResearchSection(env, input.subjectKey, index);
      assert.ok(section && !("valuationDrivers" in section) && !("valuationDrivers" in section.publication));
    }
    assert.ok(!r2.reads.includes(key));
    const section = await readPublishedResearchSection(env, input.subjectKey, chapter.index);
    assert.ok(section?.mode === "section");
    assert.deepEqual(section.valuationDrivers, input.valuationDrivers);

    const plain = await publishMarkdownReport(env, { ...input, runId: "plain", valuationDrivers: undefined });
    assert.ok(plain.ok);
    const current = await readPublishedResearch(env, input.subjectKey);
    assert.ok(current && !("valuationDrivers" in current));
    assert.deepEqual((await readPublishedResearch(env, input.subjectKey, 1))?.valuationDrivers, input.valuationDrivers);
    d1.pubs[1]!.materials_r2_prefix = d1.pubs[0]!.materials_r2_prefix;
    assert.equal((await readPublishedResearch(env, input.subjectKey))?.valuationDrivers, undefined);
  });

  it("omits damaged or missing valuation data while keeping the report readable", async () => {
    const r2 = makeMemoryR2(), d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const input = await valuationFixture();
    const result = await publishMarkdownReport(env, input);
    assert.ok(result.ok);
    const row = d1.pubs[0]!, key = row.materials_r2_prefix + "/valuation-drivers.json";
    const json = r2.store.get(key)!;
    for (const corrupt of [json.replace("试用转付费推动销量", "新市场推动销量"), "{", null]) {
      if (corrupt === null) r2.store.delete(key);
      else r2.store.set(key, corrupt);
      const detail = await readPublishedResearch(env, row.publication_id);
      assert.equal(detail?.bodyMarkdown, result.publication.bodyMarkdown);
      assert.equal(detail?.valuationDrivers, undefined);
    }
    r2.store.set(key, json);
    r2.store.set(row.body_r2_key, "被替换的正文");
    assert.equal((await readPublishedResearch(env, input.subjectKey))?.valuationDrivers, undefined);
  });

  it("rejects invalid drivers and failed object writes before changing the live report or outbox", async () => {
    const d1 = makePublicationsD1();
    let fault = "";
    const r2 = makeMemoryR2((key, body) => {
      if (fault === "exception") throw new Error("R2 unavailable");
      return fault && key.endsWith(fault) ? "corrupt" : body;
    });
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const input = await valuationFixture();
    const initial = await publishMarkdownReport(env, input);
    assert.ok(initial.ok);
    const second = { ...input, runId: "rejected" };
    for (const patch of [
      { skillId: "earnings" as const }, { ticker: "OTHER" }, { dataAsOf: "2026-12-25" },
      { rawMarkdown: input.rawMarkdown + "正文变化" }, { valuationDrivers: { ...input.valuationDrivers, drivers: [] } },
    ]) {
      assert.equal((await publishMarkdownReport(env, { ...second, ...patch })).ok, false);
    }
    assert.equal(r2.store.size, 2);
    const cancelled = await publishMarkdownReport(env, { ...second, beforeCommit: () => false });
    assert.equal(cancelled.ok, false);
    assert.equal(d1.current.get(input.subjectKey)?.publication_id, initial.publication.publicationId);
    assert.equal(d1.outbox.length, 1);
    assert.equal(d1.pubs.length, 1);
    for (fault of ["exception", ".json", ".md"]) {
      assert.equal((await publishMarkdownReport(env, second)).ok, false);
      assert.equal(d1.current.get(input.subjectKey)?.publication_id, initial.publication.publicationId);
      assert.equal(d1.outbox.length, 1);
      assert.equal(d1.pubs.length, 1);
    }
    assert.deepEqual((await readPublishedResearch(env, input.subjectKey))?.valuationDrivers, input.valuationDrivers);
  });

  it("requires product sections and a real web read or disclosed limitations before replacing a business publication", async () => {
    const r2 = makeMemoryR2();
    const d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const skill = makeSkillConfig({ instructionsMd: BUSINESS_SKILL_MD });
    const web = emptyWorkspaceWebState();
    const policy = { operationId: "business_test", maxSearches: 1, maxWebReads: 2, mode: "company" as const };
    const url = "https://products.example.test/devices";
    const md = `# 门店为什么愿意继续购买收银服务

商店向服务商购买收银设备，另付月费管理库存。换设备容易，但迁移进销存记录费时。现在公司主推补货服务，独立库存软件可能绕开收银机。

## 产品与客户

### 收银机记录交易

店员扫描商品，后台按条码查价并扣减库存。店主按台买设备。

### 补货服务提醒店主

软件结合历史销售和当前库存提醒补货，店主按月付费，退订后可导出历史记录。

## 供应链与赚钱方式

代工厂供应设备，分销商卖给商家。硬件要扣除采购与售后成本，服务收入要覆盖客服与系统维护。

## 竞争与护城河

若对手能自动导入历史交易，店主换系统更容易，续费优势就会削弱。

## 增长方向与外部冲击

补货功能可减少断货，但普及的免费工具可能压低付费意愿。先验证付费试点再扩大投入。

## 估值假设与验证信号

下次电话会查试用转付费和门店续约，二者同步改善可提高留存假设，持续折扣才能续约则下调定价假设。

## 参考资料

[设备文档](${url}#checkout)`;
    const reportIssue = (text: string) => businessReportIssue(text, skill, web);
    const publish = (rawMarkdown: string) => publishMarkdownReport(env, {
      subjectKey: "business:TEST", skillId: "business", ticker: "TEST", accessionNumber: null,
      runId: "test", rawMarkdown, dataAsOf: "2026-12-20", reportIssue,
    });
    await executeWebSearch({} as never, policy, web, "设备文档", {
      searchProvider: async () => [{ url, title: "设备文档", snippet: "检索摘要" }],
    });
    assert.equal((await publish(md)).ok, false);
    assert.equal(r2.store.size, 0);
    assert.match(reportIssue(md + "\n资料局限。")!, /原始网址/);
    assert.equal(reportIssue(md.replace(/\[设备文档\].*/, "资料局限：本次联网关闭，只能依据电话会，无法核实定价。")), null);
    assert.equal(businessReportIssue(makeSampleMarkdown(2), makeSkillConfig(), web), null);
    for (const leaked of [
      '  await writeFile("/workspace/out/report.md", md);',
      '  const { updatePlan, reportProgress } = await import("codemode:research");',
    ]) {
      assert.match(businessReportIssue(md + "\n" + leaked, makeSkillConfig(), web)!, /工作区脚本/);
      assert.equal((await publish(md + "\n" + leaked)).ok, false);
    }
    assert.equal(r2.store.size, 0);
    const deps = { fetchPage: async () => ({ text: "产品资料".repeat(20_000) }) };
    await executeWebRead({} as never, policy, web, "h1", deps);
    await executeWebRead({} as never, policy, web, url + "/mirror", deps);
    assert.equal(Object.keys(web.fetched).length, 2);
    assert.match(businessReportIssue(md, skill, web, true)!, /第三方/);
    assert.equal(businessReportIssue(md, { ...skill, webSearchEnabled: false }, web, true), null);
    assert.match(reportIssue(md.replace(md.split("\n\n")[1]!, ""))!, /一级标题下/);
    assert.ok(Object.values(web.fetched).every(page => page.text.length === 30_000));
    const valid = await publish(md);
    assert.ok(valid.ok);
    assert.equal(valid.publication.summary, md.split("\n\n")[1]);
    const index = valid.publication.toc.find(h => h.title === "估值假设与验证信号")!.index;
    const section = await readPublishedResearchSection(env, "business:TEST", index);
    assert.ok(section?.mode === "section");
    assert.match(section.sectionMarkdown, /门店续约/);
    assert.doesNotMatch(section.sectionMarkdown, /设备文档/);
    assert.match(reportIssue(md.replaceAll("### ", ""))!, /三级标题/);
    assert.match(reportIssue(md.replace("## 竞争与护城河", "## 业绩回顾"))!, /竞争与护城河/);
    assert.equal((await publish(makeSampleMarkdown(3))).ok, false);
    assert.equal(d1.current.get("business:TEST")?.publication_id, valid.publication.publicationId);
    assert.equal(r2.store.size, 1);
    assert.equal(d1.outbox.length, 1);
  });

  it("writes R2 before flipping D1 pointer, emits research.published outbox, and never overwrites live report on invalid markdown", async () => {
    const r2 = makeMemoryR2();
    const d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };

    const first = await publishMarkdownReport(env, {
      subjectKey: "business:INTU",
      skillId: "business",
      ticker: "INTU",
      accessionNumber: null,
      runId: "run_v1",
      rawMarkdown: makeSampleMarkdown(2),
      dataAsOf: "2026-12-26",
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    assert.equal(first.publication.versionNumber, 1);
    assert.equal(r2.store.size, 1);
    assert.equal(d1.current.get("business:INTU")?.publication_id, first.publication.publicationId);
    assert.equal(d1.outbox.length, 1);
    const outboxPayload = d1.outbox[0]!.binds.map(String).join(" ");
    assert.match(outboxPayload, /research\.published/);
    assert.match(outboxPayload, /INTU/);

    const bad = await publishMarkdownReport(env, {
      subjectKey: "business:INTU",
      skillId: "business",
      ticker: "INTU",
      accessionNumber: null,
      runId: "run_bad",
      rawMarkdown: "# 失败报告\n\n<script>bad()</script>\n" + "内容".repeat(200),
      dataAsOf: "2026-12-26",
    });
    assert.equal(bad.ok, false);
    assert.equal(d1.current.get("business:INTU")?.publication_id, first.publication.publicationId);
    assert.equal(d1.pubs.length, 1);
    assert.equal(d1.outbox.length, 1);
    assert.equal(r2.store.size, 1);
  });

  it("returns full markdown for compact reports, outline+TOC for long reports, and specific section markdown by index", async () => {
    const r2 = makeMemoryR2();
    const d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };

    const shortPub = await publishMarkdownReport(env, {
      subjectKey: "business:AAPL",
      skillId: "business",
      ticker: "AAPL",
      accessionNumber: null,
      runId: "run_short",
      rawMarkdown: makeSampleMarkdown(3),
      dataAsOf: "2026-12-26",
    });
    assert.equal(shortPub.ok, true);
    if (!shortPub.ok) return;

    const full = await readPublishedResearchSection(env, shortPub.publication.publicationId);
    assert.ok(full);
    assert.equal(full.mode, "full");
    assert.ok(full.mode === "full" && full.bodyMarkdown && full.bodyMarkdown.length < 8_000);

    const longPub = await publishMarkdownReport(env, {
      subjectKey: "business:MSFT",
      skillId: "business",
      ticker: "MSFT",
      accessionNumber: null,
      runId: "run_long",
      rawMarkdown: makeSampleMarkdown(90),
      dataAsOf: "2026-12-26",
    });
    assert.equal(longPub.ok, true);
    if (!longPub.ok) return;

    const outline = await readPublishedResearchSection(env, "business:MSFT");
    assert.ok(outline);
    assert.equal(outline.mode, "outline");
    assert.ok(outline.publication.toc.length >= 3);

    const sec = await readPublishedResearchSection(env, "business:MSFT", 3);
    assert.ok(sec);
    assert.equal(sec.mode, "section");
    if (sec.mode === "section") {
      assert.equal(sec.sectionTitle, "2.1 AI 竞争压力");
      assert.match(sec.sectionMarkdown, /生成式 AI/);
    }
  });
});

describe("pipeline registry & version fan-out safety", () => {
  it("validates pipeline registry cleanly and skips task.version_changed fan-out for research-business and research-earnings", async () => {
    assert.deepEqual(validateRegistry(), []);

    const queries: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        queries.push(sql);
        return {
          bind() { return this; },
          async all() { return { results: [] }; },
          async first() { return null; },
          async run() { return { success: true }; },
        };
      },
      async batch() {
        return [];
      },
    } as unknown as D1Database;

    const makeVersionEvent = (task: "research-business" | "research-earnings"): EventMessage => ({
      v: 1,
      kind: "event",
      id: `evt_${task}`,
      causeId: null,
      at: "2026-12-26T00:00:00Z",
      type: "task.version_changed",
      ticker: "*",
      cik: null,
      task,
      detail: null,
    });

    const res = await routeEvents(
      { DB: mockDb } as never,
      [makeVersionEvent("research-business"), makeVersionEvent("research-earnings")],
      Date.parse("2026-12-26T00:00:00Z"),
    );
    assert.equal(res.runs, 0);
    assert.ok(queries.every((q) => !q.includes("pipeline_due") && !q.includes("publication_revisions")));
  });
});

describe("research budget meter notices", () => {
  function makeMeterSql(spent: number, last: number) {
    return {
      exec() {
        return {
          toArray() {
            return [{ spent, last }];
          },
        };
      },
    } as unknown as SqlStorage;
  }

  it("returns undefined below threshold and emits Chinese wrap-up / forced-stop notices at 65% and 80% / <=4 calls", () => {
    const okStatus = readMeterStatus(makeMeterSql(2_000_000, 100_000), "op_1", 8_000_000);
    assert.equal(okStatus.ratio, 0.25);
    assert.equal(okStatus.remainingCalls, 60);
    assert.equal(researchBudgetNotice(makeMeterSql(2_000_000, 100_000), "op_1", 8_000_000), undefined);

    const soft = researchBudgetNotice(makeMeterSql(5_400_000, 100_000), "op_1", 8_000_000);
    assert.ok(soft);
    assert.match(soft, /report\.md/);
    assert.doesNotMatch(soft, /强制收束/);

    const hardByRatio = researchBudgetNotice(makeMeterSql(6_600_000, 100_000), "op_1", 8_000_000);
    assert.ok(hardByRatio);
    assert.match(hardByRatio, /强制收束/);

    const hardByCalls = researchBudgetNotice(makeMeterSql(4_000_000, 1_100_000), "op_1", 8_000_000);
    assert.ok(hardByCalls);
    assert.match(hardByCalls, /强制收束/);
    assert.match(hardByCalls, /3 次/);
  });
});

describe("research workspace permissions", () => {
  async function workspaceFor(skillId: ResearchSkillId, overrides: Partial<ResearchSkillConfig> = {}) {
    const env = { SEC_USER_AGENT: "test", SEC_FILINGS: makeMemoryR2().bucket };
    const skill = makeSkillConfig({ skillId, ...overrides });
    const prepared = await getResearchSkill(skillId).prepareWorkspace(env, {
      runId: "test", ticker: "TEST", objective: "读取申报", referenceInputs: [],
    });
    const host = buildResearchHostModules({
      env, skill, runId: "test", ticker: "TEST",
      webState: emptyWorkspaceWebState(),
      secModule: prepared.secHostModule,
      getPlan: () => ({ summary: "读取申报", items: [] }),
      getFollowupRound: () => 0,
      onUpdatePlan: async () => {},
      onStartFollowup: async () => {},
      onRecordSource: async () => {},
      onReportProgress: async () => {},
      onWebSearchUsed: async () => {},
    });
    return { host, modules: createResearchModules(() => host), instructions: describeResearchAccess(host) };
  }

  it("only offers the current skill's SEC methods and refuses cross-skill calls", async () => {
    const business = await workspaceFor("business");
    const earnings = await workspaceFor("earnings");
    const context = {} as WorkspaceModuleCallContext;
    assert.match(business.instructions, /readFiling/);
    assert.doesNotMatch(earnings.instructions, /readFiling/);
    assert.equal(earnings.host.sec, undefined);
    assert.equal(earnings.host.web, undefined);
    await assert.rejects(async () => earnings.modules["codemode:sec"].readFiling([], context), /未授权/);
    assert.deepEqual(await business.modules["codemode:research"].getPlan([], context), { summary: "读取申报", items: [] });
  });

  it("blocks both web functions when browsing is disabled or the search allowance is zero", async () => {
    const enabled = await workspaceFor("business");
    assert.deepEqual(Object.keys(enabled.host.web ?? {}).sort(), ["read", "search"]);
    for (const settings of [{ webSearchEnabled: false }, { maxSearches: 0 }]) {
      const { host, modules, instructions } = await workspaceFor("business", settings);
      assert.equal(host.web, undefined);
      assert.match(instructions, /未启用联网/);
      for (const method of ["search", "read"] as const) {
        await assert.rejects(async () => modules["codemode:web"][method]([], {} as WorkspaceModuleCallContext), /未授权/);
      }
    }
  });

  it("leaves the previous report and notification intact when R2 cannot read back the new body", async () => {
    const r2 = makeMemoryR2();
    const d1 = makePublicationsD1();
    const env = { DB: d1.db, SEC_FILINGS: r2.bucket };
    const report = {
      subjectKey: "business:TEST", skillId: "business", ticker: "TEST", accessionNumber: null,
      rawMarkdown: makeSampleMarkdown(2), dataAsOf: "2026-12-26",
    } as const;
    const original = await publishMarkdownReport(env, { ...report, runId: "initial" });
    assert.ok(original.ok);
    const missingBody = { ...r2.bucket, get: async () => null };
    const retry = await publishMarkdownReport({ ...env, SEC_FILINGS: missingBody }, { ...report, runId: "retry" });
    assert.equal(retry.ok, false);
    assert.equal(d1.current.get(report.subjectKey)?.publication_id, original.publication.publicationId);
    assert.equal(d1.outbox.length, 1);
  });
});

describe("research tool declarations", () => {
  it("only presents JavaScript execution when a codemode backend is installed", () => {
    const workspace = createInMemoryWorkspace();
    const tools = () => createResearchPiTools(workspace as unknown as Workspace);
    const exec = tools().find(tool => tool.name === "exec");
    assert.ok(exec);
    assert.match(exec.description, /JavaScript/);
    assert.match(JSON.stringify(exec.parameters), /export default async function/);
    assert.doesNotMatch(JSON.stringify(exec.parameters), /npm test|git diff/);
    workspace.runtime.backends = () => [];
    assert.ok(!tools().some(tool => tool.name === "exec"));
    assert.deepEqual(tools().filter(tool => tool.executionMode === "parallel").map(tool => tool.name).sort(),
      ["find", "grep", "ls", "read"]);
  });

  it("enforces read-only exec backend, host method guards, and blocks mutating tools for subagent conversations", async () => {
    const called: string[] = [];
    const host = {
      research: {
        getPlan: async () => { called.push("research.getPlan"); return { ok: true }; },
        updatePlan: async () => { called.push("research.updatePlan"); return { ok: true }; },
        startFollowupRound: async () => { called.push("research.startFollowupRound"); return { ok: true }; },
        recordSource: async () => { called.push("research.recordSource"); return { ok: true }; },
        reportProgress: async () => { called.push("research.reportProgress"); return { ok: true }; },
      },
      business: {
        collectEvidence: async () => { called.push("business.collectEvidence"); return { ok: true }; },
      },
      web: { search: async () => [], read: async () => ({}) },
      sec: { readFiling: async () => ({}) },
    };

    const readOnlyModules = createReadOnlyResearchModules(() => host);
    assert.deepEqual(Object.keys(readOnlyModules).sort(), [
      "codemode:research",
      "codemode:sec",
      "codemode:utils",
      "codemode:web",
    ]);
    assert.deepEqual(Object.keys(readOnlyModules["codemode:research"]), ["getPlan"]);

    const readCtx = { access: "read" } as WorkspaceModuleCallContext;
    const rwModules = createResearchModules(() => host);
    await rwModules["codemode:research"].getPlan!([], readCtx);
    assert.deepEqual(called, ["research.getPlan"]);

    for (const [ns, method] of [
      ["research", "updatePlan"],
      ["research", "startFollowupRound"],
      ["research", "recordSource"],
      ["research", "reportProgress"],
      ["business", "collectEvidence"],
    ] as const) {
      await assert.rejects(
        () => (rwModules as unknown as Record<string, Record<string, (a: unknown[], c: WorkspaceModuleCallContext) => Promise<unknown>>>)[`codemode:${ns}`]![method]!([], readCtx),
        /只读子研究会话禁止调用写操作/,
      );
    }
    assert.deepEqual(called, ["research.getPlan"]);

    const seenBackends: Array<string | undefined> = [];
    const workspace = createInMemoryWorkspace({
      runModule: async (_source, execOpts) => {
        seenBackends.push(execOpts.backend);
        return { status: "completed", exitCode: 0, stdout: "ok", stderr: "" };
      },
    });
    workspace.runtime.backends = () => [
      { id: "codemode", type: "codemode" },
      { id: READ_ONLY_CODEMODE_BACKEND_ID, type: "codemode" },
    ];
    const tools = createResearchPiTools(workspace as unknown as Workspace, {
      isReadOnlyConversation: (id) => id !== 1,
    });
    const execTool = tools.find((t) => t.name === "exec")!;
    const writeTool = tools.find((t) => t.name === "write")!;
    const fakeApi = (conversationId: number) => ({ callId: `c_${conversationId}`, conversationId }) as never;

    const childWrite = await writeTool.execute({ path: "/workspace/out/report.md", content: "hack" } as never, fakeApi(2), {} as never);
    assert.equal("isError" in childWrite && childWrite.isError, true);

    const childExec = await execTool.execute(
      { command: "export default async () => 1;", backend: "codemode" } as never,
      fakeApi(2),
      {} as never,
    );
    assert.equal("isError" in childExec && childExec.isError, false);
    assert.deepEqual(seenBackends, [READ_ONLY_CODEMODE_BACKEND_ID]);

    const rootExec = await execTool.execute(
      { command: "export default async () => 1;", backend: "codemode" } as never,
      fakeApi(1),
      {} as never,
    );
    assert.equal("isError" in rootExec && rootExec.isError, false);
    assert.deepEqual(seenBackends, [READ_ONLY_CODEMODE_BACKEND_ID, "codemode"]);

    // Fail closed when read-only backend is absent.
    const noRoWorkspace = createInMemoryWorkspace();
    const noRoTools = createResearchPiTools(noRoWorkspace as unknown as Workspace, {
      isReadOnlyConversation: (id) => id !== 1,
    });
    const noRoExec = noRoTools.find((t) => t.name === "exec")!;
    const blocked = await noRoExec.execute({ command: "export default async () => 1;" } as never, fakeApi(2), {} as never);
    assert.equal("isError" in blocked && blocked.isError, true);
  });
});
