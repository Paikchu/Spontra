import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { validateRegistry } from "../../pipeline/registry.ts";
import { routeEvents } from "../../pipeline/router.ts";
import type { EventMessage } from "../../pipeline/messages.ts";
import { readMeterStatus, researchBudgetNotice } from "../../ai/pi/request-budget.ts";
import { validatePlanPatch } from "./planner.ts";
import {
  extractMarkdownMeta,
  extractMarkdownSection,
  validateMarkdownReport,
} from "./reports/validate.ts";
import {
  publishMarkdownReport,
  readPublishedResearchSection,
} from "./store/publications.ts";
import type { Workspace, WorkspaceModuleCallContext } from "@cloudflare/computer";
import { getResearchSkill } from "./skills/registry.ts";
import { createInMemoryWorkspace } from "../../ai/computer/fs-helpers.ts";
import { createResearchModules, createResearchPiTools } from "./tools/registry.ts";
import { buildResearchHostModules, describeResearchAccess, emptyWorkspaceWebState } from "./tools/host.ts";
import type { ResearchPlan, ResearchSkillConfig, ResearchSkillId } from "./contract.ts";

function makeMemoryR2() {
  const store = new Map<string, string>();
  return {
    store,
    bucket: {
      async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) {
        store.set(key, typeof value === "string" ? value : String(value));
      },
      async get(key: string) {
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
    assert.doesNotMatch(business.instructions, /readOriginal|readPriorFiling|readTranscript/);
    assert.doesNotMatch(earnings.instructions, /readFiling/);
    for (const method of ["readOriginal", "readPriorFiling", "readTranscript"] as const) {
      assert.ok(earnings.instructions.includes(method));
      await assert.rejects(async () => business.modules["codemode:sec"][method]([], context), /未授权/);
    }
    await assert.rejects(async () => earnings.modules["codemode:sec"].readFiling([], context), /未授权/);
    const unavailable = await earnings.modules["codemode:sec"].readTranscript([], context);
    assert.deepEqual(unavailable, { available: false, message: "本期尚未收录财报电话会" });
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
});
