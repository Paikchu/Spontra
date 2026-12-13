import assert from "node:assert/strict";
import test from "node:test";
import type { MaterialSnapshot } from "../../../../foundation/filing-material/contract.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import {
  buildArticleTrace,
  emptyUsage,
  isBusinessGuideTraceMerged,
  mergeBusinessGuideOverviewTrace,
  normalizeUsage,
} from "../../../../ai/runs/article-trace.ts";
import { extractDynamicLensEvidence, selectGuideQuarter, type GuideFilingArchive } from "./facts.ts";
import { explainerNodes } from "../explainer/workflow.ts";
import {
  buildFallbackWebQueries,
  editorialIssue,
  effortForGuideStage,
  GUIDE_BLUEPRINT_TASK,
  GUIDE_REVIEW_TASK,
  GUIDE_WRITING_TASK,
  isUnsupportedForeignScript,
  matchesPassage,
  normalizeDraftEnvelope,
  resolveEvidenceId,
  scoreWebCandidate,
  verifyDraftAgainstBlueprint,
} from "./generate.ts";
import {
  buildLensManifest,
  collectLensLookupTerms,
  LENS_IDS,
  MAX_WEB_QUERY_CHARS,
  renderSelectedLensPlaybooks,
  segmentBlueprintSchema,
  trimQueryForSearch,
  type SegmentBlueprint,
} from "./lenses.ts";
import { guideDraft, renderBusiness, type GuideBusiness, type GuideSource } from "./render.ts";

function sampleBusiness(): GuideBusiness {
  return {
    businessId: "core-segment",
    title: "核心业务板块",
    revenue: 1_250_000_000,
    revenueSharePct: 62.5,
    yoyGrowthPct: 24.5,
    qoqGrowthPct: 5.2,
    yoyAccelPts: 3.1,
    operatingIncome: 310_000_000,
    operatingMarginPct: 24.8,
    operatingMarginYoyPts: 1.4,
    operatingIncomeSharePct: 70.0,
    margin100bpsAnnualEbitImpact: 50_000_000,
    peerBenchmarks: [
      {
        id: "peer-rival-core",
        ticker: "RIVAL",
        segmentName: "Rival Cloud",
        periodEnd: "2026-09-30",
        currency: "USD",
        revenue: 980_000_000,
        yoyGrowthPct: 19.0,
        companyOpMarginPct: 21.5,
        companyCapexToRevPct: 8.5,
        tier: "direct",
        sector: "software",
        sourceId: "peer-sec-RIVAL-2026-09-30",
      },
    ],
    history: [
      { periodEnd: "2025-09-30", amount: 1_004_000_000, yoyPct: 18.2, operatingIncome: 235_000_000, opMarginPct: 23.4 },
      { periodEnd: "2026-09-30", amount: 1_250_000_000, yoyPct: 24.5, operatingIncome: 310_000_000, opMarginPct: 24.8 },
    ],
  };
}

function sampleEvidence(): GuideSource[] {
  return [
    {
      id: "secmat-1",
      title: "10-Q (2026-09-30) · Segment Results",
      url: "https://archive.example.test/10q.htm",
      date: "2026-10-30",
      locator: "Note 12 Segment Information",
      category: "sec",
    },
    {
      id: "tr-1",
      title: "Q3 FY26 Earnings Call",
      url: "https://archive.example.test/transcript",
      date: "2026-10-30",
      locator: "Prepared Remarks",
      category: "transcript",
    },
    {
      id: "w1",
      title: "Industry Pricing Note",
      url: "https://research.example.test/note",
      date: "2026-11-01",
      locator: "Subscription pricing tiers hold steady",
      category: "research",
    },
    {
      id: "peer-sec-RIVAL-2026-09-30",
      title: "RIVAL 10-Q",
      url: "https://archive.example.test/rival-10q.htm",
      date: "2026-10-28",
      locator: "RIVAL · 2026-09-30",
      category: "sec",
    },
  ];
}

function sampleBlueprint(overrides: Partial<SegmentBlueprint> = {}): SegmentBlueprint {
  return segmentBlueprintSchema.parse({
    profile: {
      archetypes: ["subscription-software"],
      lifecycle: "scaling-inflection",
      disclosureDepth: "rich-segment-kpis",
      rationale: "Recurring enterprise software subscription model transitioning from growth investment to operating leverage.",
    },
    selectedLenses: [
      "marginal-inflection",
      "driver-tree-growth",
      "competition-value-stick",
      "growth-quality-qor",
      "unit-economics-pricing",
      "risks-gaps-watchlist",
    ],
    omittedLensesNote: "Skipped sector-specialized and capex-operating-leverage because software inference cost is asset-light.",
    keyDebates: [
      {
        topic: "Net retention durability vs. seat optimization",
        consensusView: "Market assumes steady 115% retention",
        hypothesisToTest: "Check gross retention and multi-module expansion",
      },
      {
        topic: "Usage overage friction vs. predictable tiers",
        consensusView: "Usage add-ons lift ARPU",
        hypothesisToTest: "Check billing complaints and support gross margin",
      },
    ],
    filingQueries: ["deferred revenue", "remaining performance"],
    transcriptTerms: ["retention", "pricing"],
    webQuestions: [
      { lensId: "marginal-inflection", angle: "outlook", question: "Post-Q3 management commentary?", query: "Acme Corp Q3 outlook retention", maxAgeDays: 120, freshOnly: true },
      { lensId: "competition-value-stick", angle: "competition", question: "Competitive win rates?", query: "Acme Corp Rival Cloud market share", maxAgeDays: 180, freshOnly: true },
      { lensId: "growth-quality-qor", angle: "quality-voc", question: "Customer billing feedback?", query: "Acme Corp enterprise pricing reviews", maxAgeDays: 180, freshOnly: true },
      { lensId: "driver-tree-growth", angle: "consensus", question: "Consensus growth revision?", query: "Acme Corp post earnings estimates", maxAgeDays: 120, freshOnly: true },
    ],
    ...overrides,
  });
}

test("buildLensManifest covers all 13 lenses and renderSelectedLensPlaybooks isolates JIT context", () => {
  const manifest = buildLensManifest();
  assert.equal(manifest.length, LENS_IDS.length);
  assert.equal(manifest.length, 13);

  const playbooks = renderSelectedLensPlaybooks(["marginal-inflection", "sector-specialized", "risks-gaps-watchlist"]);
  assert.match(playbooks, /Lens: marginal-inflection/);
  assert.match(playbooks, /Lens: sector-specialized/);
  assert.match(playbooks, /Lens: risks-gaps-watchlist/);
  assert.doesNotMatch(playbooks, /Lens: capex-operating-leverage/);
  assert.doesNotMatch(playbooks, /Lens: unit-economics-pricing/);

  const lookup = collectLensLookupTerms(
    ["sector-specialized", "risks-gaps-watchlist"],
    ["net interest margin", "allowance for credit"],
    ["deposit beta"],
  );
  assert.ok(lookup.filingQueries.includes("net interest margin"));
  assert.ok(lookup.transcriptTerms.includes("deposit beta"));
});

test("segmentBlueprintSchema validates diverse public company archetypes and rejects incomplete blueprints", () => {
  const bankBlueprint = segmentBlueprintSchema.parse({
    profile: {
      archetypes: ["financial-credit"],
      lifecycle: "mature-compounder",
      disclosureDepth: "rich-segment-kpis",
      rationale: "Commercial banking franchise governed by net interest margin, deposit beta, and credit provisions.",
    },
    selectedLenses: [
      "marginal-inflection",
      "driver-tree-growth",
      "competition-value-stick",
      "sector-specialized",
      "risks-gaps-watchlist",
    ],
    omittedLensesNote: "Omitted capex-operating-leverage and unit-economics-pricing since bank economics depend on spread and credit.",
    keyDebates: [
      { topic: "Deposit beta stabilization", consensusView: "Funding costs peaked", hypothesisToTest: "Verify non-interest deposit mix" },
      { topic: "CRE credit reserve adequacy", consensusView: "Losses manageable", hypothesisToTest: "Inspect NPL and charge-off vintage" },
    ],
    filingQueries: ["net interest", "allowance for credit"],
    transcriptTerms: ["deposit beta", "credit quality"],
    webQuestions: [
      { lensId: "sector-specialized", angle: "sector-kpi", question: "NIM trajectory?", query: "Bank Corp net interest margin guidance", maxAgeDays: 120, freshOnly: true },
      { lensId: "marginal-inflection", angle: "consensus", question: "Provision consensus?", query: "Bank Corp credit loss consensus", maxAgeDays: 120, freshOnly: true },
      { lensId: "competition-value-stick", angle: "competition", question: "Deposit share?", query: "Bank Corp deposit share regional peers", maxAgeDays: 180, freshOnly: true },
      { lensId: "driver-tree-growth", angle: "outlook", question: "Loan growth outlook?", query: "Bank Corp commercial loan growth", maxAgeDays: 120, freshOnly: true },
    ],
  });
  assert.equal(bankBlueprint.profile.archetypes[0], "financial-credit");

  assert.throws(() =>
    segmentBlueprintSchema.parse({
      ...bankBlueprint,
      selectedLenses: ["marginal-inflection", "driver-tree-growth", "competition-value-stick", "sector-specialized"],
    }),
  );
});

test("renderBusiness renders decoupled components, causalChain, customKpis, and passes blueprint/editorial gates", async () => {
  const blueprint = sampleBlueprint();
  const draft = guideDraft.parse({
    businessProfile: {
      archetypes: ["subscription-software"],
      lifecycle: "scaling-inflection",
      profileLabel: "成长期订阅软件",
    },
    investmentRole: "利润增量引擎",
    momentumSignal: "accelerating",
    momentumLabel: "加速扩张",
    outlookSignal: "positive",
    outlookLabel: "经营杠杆兑现",
    outlookHeadline: "核心订阅续费率与定价锚稳固，增量经营杠杆持续释放。",
    summary: {
      text: "该板块依托企业订阅模式贡献高毛利经常性收入，规模效应正推动分部利润率稳步抬升。",
      sourceIds: ["secmat-1", "w1"],
    },
    causalChain: [
      { stage: "竞争边界", text: "头部平台定价锚限制单席位提价空间，倒逼产品向高价值工作流延伸。", sourceIds: ["w1"] },
      { stage: "产品与定价", text: "基础订阅叠加按量扩展包保持入口竞争力，同时锁定大客扩展预算。", sourceIds: ["tr-1"] },
      { stage: "质量与利润", text: "企业续费稳固支撑分部收入加速且营业利润率同比扩表。", sourceIds: ["secmat-1"] },
    ],
    customKpis: [
      { label: "企业净留存率", value: "118%", tone: "up", sourceIds: ["tr-1"] },
      { label: "经常性收入占比", value: "89%", tone: "neutral", sourceIds: ["secmat-1"] },
    ],
    sections: [
      {
        anchor: "what-changed",
        title: "本季边际变化",
        lensId: "marginal-inflection",
        emphasis: "primary",
        kind: "what-changed",
        lead: { text: "季度收入同比加速并带动分部利润率同步扩张。", sourceIds: ["secmat-1"] },
        items: [
          { label: "增速拐点", tag: "向上拐点", text: "企业大客扩购带动季度同比增速提升。", sourceIds: ["secmat-1", "tr-1"] },
        ],
      },
      {
        anchor: "driver-tree",
        title: "量价驱动拆解",
        lensId: "driver-tree-growth",
        kind: "driver-cards",
        lead: { text: "收入增长由付费席位扩张与客单价结构升级双轮驱动。", sourceIds: ["secmat-1"] },
        items: [
          { label: "席位规模", metric: "+18% YoY", tag: "量", text: "企业付费席位延续双位数增长。", sourceIds: ["tr-1"] },
          { label: "ARPU 结构升级", metric: "+6% YoY", tag: "价", text: "高阶版本渗透提升单客年度合约额。", sourceIds: ["w1"] },
        ],
      },
      {
        anchor: "revenue-trend",
        title: "季度营收与利润率轨迹",
        lensId: "driver-tree-growth",
        kind: "revenue",
        lead: { text: "近两个可比季度收入增速与营业利润率同步向上。", sourceIds: ["secmat-1"] },
        items: [],
      },
      {
        anchor: "competition",
        title: "同业对标与 Value Stick",
        lensId: "competition-value-stick",
        kind: "comparison",
        peerIds: ["peer-rival-core"],
        lead: { text: "客户剩余与转换成本支撑其较同类对手享有更高的增速与利润率。", sourceIds: ["secmat-1", "w1"] },
        items: [
          { label: "多头情景", text: "高留存叠加新模块渗透推动利润率继续上行。", sourceIds: ["tr-1"] },
          { label: "空头情景", text: "若平台巨头打包降价，将压缩客户剩余并放缓扩购。", sourceIds: ["w1"] },
        ],
      },
      {
        anchor: "unit-pricing",
        title: "单位经济性与定价摩擦",
        lensId: "unit-economics-pricing",
        kind: "deep-dive",
        lead: { text: "阶梯套餐与推理变动成本匹配度是维持毛利的关键。", sourceIds: ["tr-1"] },
        items: [
          { label: "计费机制", text: "基础席位固定月付叠加超额用量计费，需跟踪客户可预估性反馈。", sourceIds: ["w1"] },
        ],
      },
      {
        anchor: "risk-gap-matrix",
        title: "二维风险与披露盲区",
        lensId: "risks-gaps-watchlist",
        kind: "risk-matrix",
        lead: { text: "区分外部竞争约束、内部可优化抓手与尚未披露的关键指标。", sourceIds: ["secmat-1"] },
        items: [
          { label: "平台价格上限", bucket: "external", tag: "外部硬约束", text: "大厂基础套餐定价压制标准席位提价幅度。", sourceIds: ["w1"] },
          { label: "用量账单透明度", bucket: "internal", tag: "内部可改善", text: "优化用量预警与配额提示可降低续约摩擦。", sourceIds: ["tr-1"] },
          { label: "分批次 Cohort 毛利", bucket: "gap", tag: "披露盲区", text: "季报未单列不同获客批次毛利率，需在后续电话会跟踪管理层口径。", sourceIds: ["secmat-1"] },
        ],
      },
    ],
  });

  const bpIssues = verifyDraftAgainstBlueprint(draft, blueprint);
  assert.deepEqual(bpIssues, []);

  const drawn = await renderBusiness("ACME", "USD", sampleBusiness(), draft, sampleEvidence());
  assert.equal(editorialIssue(drawn), null);
  assert.match(drawn.document.html, /causal-chain/);
  assert.match(drawn.document.html, /driver-grid/);
  assert.match(drawn.document.html, /risk-bucket-external/);
  assert.match(drawn.document.html, /risk-bucket-gap/);
  assert.match(drawn.document.html, /peer-bench/);
  assert.match(drawn.document.html, /企业净留存率/);
  assert.equal(drawn.entry.bookmarks.length, 6);
});

test("renderBusiness remains backwards compatible with legacy v4 drafts and editorialIssue catches leaks", async () => {
  const legacyDraft = guideDraft.parse({
    investmentRole: "现金牛底座",
    momentumSignal: "steady",
    momentumLabel: "稳健增长",
    outlookSignal: "mixed",
    outlookLabel: "增长与投入并重",
    outlookHeadline: "核心业务稳健但扩产投入拉高折旧压力。",
    summary: { text: "传统主业提供稳定现金流支撑。", sourceIds: ["secmat-1"] },
    sections: [
      {
        anchor: "what-changed",
        title: "本季边际变化",
        kind: "what-changed",
        lead: { text: "收入延续稳健增长。", sourceIds: ["secmat-1"] },
        items: [{ label: "指引兑现", text: "季度收入符合预期。", sourceIds: ["secmat-1"] }],
      },
      {
        anchor: "watch",
        title: "跟踪清单",
        kind: "watch-list",
        lead: { text: "关注下季度利润率变化。", sourceIds: ["secmat-1"] },
        items: [{ label: "毛利率", text: "跟踪毛利率是否企稳。", sourceIds: ["secmat-1"] }],
      },
    ],
  });

  const drawn = await renderBusiness("ACME", "USD", sampleBusiness(), legacyDraft, sampleEvidence());
  assert.equal(editorialIssue(drawn), null);

  const leaky = {
    ...drawn,
    document: { ...drawn.document, html: drawn.document.html.replace("传统主业", "causalChain 传统主业十亿美元") },
  };
  assert.match(editorialIssue(leaky) ?? "", /causalChain/);
});

test("verifyDraftAgainstBlueprint flags missing closing section and unselected lenses", () => {
  const blueprint = sampleBlueprint();
  const badDraft = guideDraft.parse({
    investmentRole: "核心引擎",
    momentumSignal: "steady",
    momentumLabel: "稳健",
    outlookSignal: "positive",
    outlookLabel: "稳健扩张",
    outlookHeadline: "核心引擎稳步推进。",
    summary: { text: "主业贡献稳定收入。", sourceIds: ["secmat-1"] },
    sections: [
      {
        anchor: "only-one",
        title: "未命中蓝图视角",
        lensId: "sector-specialized",
        kind: "driver-cards",
        lead: { text: "测试未选中的透镜。", sourceIds: ["secmat-1"] },
        items: [{ label: "测试项", text: "测试文本。", sourceIds: ["secmat-1"] }],
      },
    ],
  });

  const issues = verifyDraftAgainstBlueprint(badDraft, blueprint);
  assert.ok(issues.some(i => i.includes("at least 4 sections")));
  assert.ok(issues.some(i => i.includes("missing a closing")));
  assert.ok(issues.some(i => i.includes("not selected in blueprint")));
});

test("extractDynamicLensEvidence retrieves blueprint-targeted SEC tables and transcript snippets", async () => {
  const snapshot: MaterialSnapshot = {
    format: "filing-material.index.v2",
    ref: { ticker: "BANK", accession: "0000000001-26-000010", version: "1" },
    filing: {
      ticker: "BANK",
      cik: "0000000001",
      accession: "0000000001-26-000010",
      form: "10-Q",
      filedAt: "2026-10-30T00:00:00Z",
      reportDate: "2026-09-30",
      companyName: "Bank Corp",
      primaryDocument: "bank-10q.htm",
      documentUrl: "https://archive.example.test/bank-10q.htm",
      indexUrl: "https://archive.example.test/bank-index.htm",
    },
    createdAt: "2026-10-30T00:00:00Z",
    documents: [],
    blocks: [],
    markdown: { key: "md-key", bytes: 0, chars: 0 },
    toc: [],
    coverage: {
      expectedDocuments: 1,
      archivedDocuments: 1,
      documents: [],
      sourceBlocks: 0,
      retainedBlocks: 0,
      duplicates: [],
      excluded: [],
      tableCells: 0,
      checkedCells: 0,
      issues: [],
    },
    tables: [
      {
        tableId: "tbl-nim-1",
        documentId: "doc-1",
        title: "Net Interest Margin and Average Balances",
        description: "Quarterly net interest margin and earning assets yield",
        filename: "bank-10q.htm",
        csvKey: "csv-1",
        csv: "Metric,Q3 2026,Q3 2025\nNet interest margin,3.42%,3.18%",
        sha256: "abc",
        sourceUrl: "https://archive.example.test/bank-10q.htm",
        anchor: "tbl-nim-1",
        form: "10-Q",
        filedAt: "2026-10-30T00:00:00Z",
        reportDate: "2026-09-30",
        table: {
          unit: "percent",
          columns: ["Q3 2026", "Q3 2025"],
          rows: [
            {
              label: "Net interest margin",
              path: [],
              cells: [{ text: "3.42%", value: 3.42 }, { text: "3.18%", value: 3.18 }],
            },
          ],
          notes: [],
          xbrlBlock: null,
        },
      },
    ],
    facts: [],
  };

  const archive: GuideFilingArchive = {
    ticker: "BANK",
    snapshots: [snapshot],
    transcripts: [
      {
        id: "tr-42",
        accession: "0000000001-26-000010",
        form: "8-K",
        periodEnd: "2026-09-30",
        fiscalYear: 2026,
        fiscalQuarter: 3,
        filedAt: "2026-10-30",
        fetchedAt: "2026-10-30T00:00:00Z",
        title: "Q3 2026 Earnings Call",
        sourceUrl: "https://archive.example.test/bank-tr",
        content: "Management noted deposit beta moderated in the third quarter while net interest margin expanded on asset repricing.",
      },
    ],
    fallbackFilingUrlByAccession: new Map(),
  };

  const res = await extractDynamicLensEvidence(
    {} as AnalysisEnv,
    archive,
    "Consumer Banking",
    "seg_bank",
    new Set(["existing-id"]),
    { filingQueries: ["net interest margin"], transcriptTerms: ["deposit beta"] },
  );

  assert.equal(res.stats.tablesAdded, 1);
  assert.equal(res.stats.transcriptsAdded, 1);
  assert.ok(res.evidence.some(e => e.id.startsWith("secmat-dyn-tbl-") && e.passage.includes("3.42%")));
  assert.ok(res.evidence.some(e => e.id.startsWith("tr-dyn-") && e.passage.includes("deposit beta")));
});

test("trimQueryForSearch preserves word boundaries within provider cap", () => {
  const short = "Acme Cloud enterprise retention guidance";
  assert.equal(trimQueryForSearch(short), short);

  const long = "Acme Corp enterprise cloud infrastructure pricing retention margin guidance competitive share analysis Q3 2026";
  const trimmed = trimQueryForSearch(long);
  assert.ok(trimmed.length <= MAX_WEB_QUERY_CHARS);
  assert.ok(long.startsWith(trimmed));
  assert.ok(!trimmed.endsWith("analy"), "must not clip a trailing word mid-token");
});

test("effortForGuideStage lowers blueprint reasoning effort only", () => {
  assert.equal(effortForGuideStage("blueprint", "high"), "medium");
  assert.equal(effortForGuideStage("blueprint", "xhigh"), "medium");
  assert.equal(effortForGuideStage("blueprint", "low"), "low");
  assert.equal(effortForGuideStage("compose", "high"), "high");
  assert.equal(effortForGuideStage("review", "high"), "high");
  assert.equal(effortForGuideStage("company-synthesis", "high"), "high");
});

test("scoreWebCandidate prioritizes open Tier-1 and official IR hosts over hard paywalls", () => {
  const base = 0.7;
  const openTier1 = scoreWebCandidate("https://www.reuters.com/technology/acme-q3", base);
  const officialIr = scoreWebCandidate("https://investor.acme.test/news/q3-release", base);
  const regular = scoreWebCandidate("https://example.org/acme-analysis", base);
  const paywall = scoreWebCandidate("https://www.bloomberg.com/news/articles/acme", base);

  assert.ok(openTier1 > regular);
  assert.ok(officialIr > regular);
  assert.ok(regular > paywall);
});

test("buildFallbackWebQueries generates concise uncovered queries within length budget", () => {
  const blueprint = sampleBlueprint();
  const covered = new Set(["marginal-inflection:outlook", "competition-value-stick:competition"]);
  const fallbacks = buildFallbackWebQueries("Acme Corp", "Core Segment", blueprint, covered);

  assert.equal(fallbacks.length, 2);
  assert.ok(fallbacks.every(f => f.query.length <= MAX_WEB_QUERY_CHARS));
  assert.ok(fallbacks.some(f => f.lensId === "growth-quality-qor"));
  assert.ok(fallbacks.some(f => f.lensId === "driver-tree-growth"));
});

test("selectGuideQuarter and explainerNodes tolerate a newer geographic-only quarter", () => {
  const quarters = [
    {
      periodEnd: "2026-07-26",
      form: "10-Q",
      filedAt: "2026-08-26T00:00:00Z",
      currency: "USD",
      unitScale: 1,
      figures: { revenue: { amount: 100, status: "ok" }, operating: { amount: 60, status: "ok" }, netIncome: { amount: 50, status: "ok" } },
      segments: [
        { id: "seg-compute", name: "Compute & Networking", amount: 85, status: "ok" as const, ratio: 0.85 },
        { id: "seg-graphics", name: "Graphics", amount: 15, status: "ok" as const, ratio: 0.15 },
      ],
      sources: [],
    },
    {
      periodEnd: "2026-10-25",
      form: "10-Q",
      filedAt: "2026-11-25T00:00:00Z",
      currency: "USD",
      unitScale: 1,
      figures: { revenue: { amount: 120, status: "ok" }, operating: { amount: 72, status: "ok" }, netIncome: { amount: 60, status: "ok" } },
      segments: [
        { id: "filing-united-states", name: "United States", amount: 60, status: "ok" as const, ratio: 0.5 },
        { id: "filing-taiwan", name: "Taiwan", amount: 30, status: "ok" as const, ratio: 0.25 },
        { id: "filing-other", name: "Other", amount: 30, status: "ok" as const, ratio: 0.25 },
      ],
      sources: [],
    },
  ] as unknown as Parameters<typeof selectGuideQuarter>[0];

  const tree = {
    periodEnd: "2026-07-26",
    branches: [{ flowNodeId: "seg-compute" }, { flowNodeId: "seg-graphics" }],
  } as unknown as Parameters<typeof selectGuideQuarter>[1];

  const explainer = {
    businesses: [{ nodeId: "seg-compute" }, { nodeId: "seg-graphics" }],
  } as unknown as Parameters<typeof selectGuideQuarter>[2];

  const picked = selectGuideQuarter(quarters, tree, explainer);
  assert.equal(picked?.periodEnd, "2026-07-26");

  const nodes = explainerNodes({ quarters } as unknown as Parameters<typeof explainerNodes>[0]);
  assert.deepEqual(nodes.map(n => n.nodeId), ["seg-compute", "seg-graphics"]);

  const staleTree = {
    periodEnd: "2026-04-26",
    branches: [{ flowNodeId: "seg-compute" }],
  } as unknown as Parameters<typeof selectGuideQuarter>[1];
  assert.equal(selectGuideQuarter(quarters, staleTree, explainer), null);
});

test("segmentBlueprintSchema and guideDraft support expanded caps and prompts explicitly guide length limits", () => {
  const base = sampleBlueprint();
  const detailedBlueprint = segmentBlueprintSchema.parse({
    ...base,
    profile: {
      ...base.profile,
      rationale: "Detailed public semiconductor segment analysis rationale ".repeat(8).trim(),
    },
    omittedLensesNote: "Omitted retail, financial, and pharma lenses while explaining why each non-selected dynamic lens adds low incremental signal for this quarter. ".repeat(4).trim(),
  });
  assert.ok(detailedBlueprint.omittedLensesNote.length > 300);
  assert.ok(detailedBlueprint.profile.rationale.length > 320);

  assert.throws(() =>
    segmentBlueprintSchema.parse({
      ...base,
      omittedLensesNote: "x".repeat(1205),
    }),
  );

  const blueprintPrompt = GUIDE_BLUEPRINT_TASK("2026-07-26");
  assert.match(blueprintPrompt, /omittedLensesNote/);
  assert.match(blueprintPrompt, /hard max 1200/);
  assert.match(blueprintPrompt, /hard max 800/);
  assert.match(GUIDE_WRITING_TASK, /outlookHeadline/);
  assert.match(GUIDE_WRITING_TASK, /causalChain/);
  assert.match(GUIDE_WRITING_TASK, /webLocators/);
  assert.match(GUIDE_WRITING_TASK, /tone\?: "up" \| "down" \| "neutral"/);
  assert.match(GUIDE_REVIEW_TASK, /previousIssues/);
  assert.match(GUIDE_REVIEW_TASK, /advisories/);
  assert.match(GUIDE_REVIEW_TASK, /Non-blocking/i);

  const detailedDraft = guideDraft.parse({
    businessProfile: {
      archetypes: ["hardtech-mfg", "infra-capex"],
      lifecycle: "scaling-inflection",
      profileLabel: "算力基建与芯片系统龙头（扩展描述标签边界验证测试）",
    },
    investmentRole: "核心营收及增量利润绝对主导引擎",
    momentumSignal: "accelerating",
    momentumLabel: "产能爬坡加速扩张期",
    outlookSignal: "positive",
    outlookLabel: "高景气延续且盈利能见度较高",
    outlookHeadline: "新一代算力架构放量与软件栈粘性共振，短期供给约束缓释正在兑现为增量收入与现金流高质量转化。",
    summary: { text: "测试扩展后的文案长度上限。", sourceIds: ["secmat-1"] },
    causalChain: [
      {
        stage: "需求与供应链传导机制",
        text: "云厂商资本开支持续上修并提前锁定先进封装产能，推动系统级机柜出货占比抬升并拉动单瓦算力变现率。",
        sourceIds: ["secmat-1"],
      },
      {
        stage: "盈利质量与现金流兑现",
        text: "规模效应摊薄研发与营运费用率，经营活动现金流对营业利润保持高比率转化，支撑扩产与股东回报并行。",
        sourceIds: ["secmat-1"],
      },
    ],
    customKpis: [
      { label: "数据中心分部季度营业利润率", value: "66.4%（同比+2.1pp）", tone: "up", sourceIds: ["secmat-1"] },
      { label: "增量营业利润率", value: "71.5%", tone: "positive", sourceIds: ["secmat-1"] },
      { label: "供应与产能承诺", value: "3,900亿美元", tone: "warning", sourceIds: ["secmat-1"] },
    ],
    sections: [
      {
        anchor: "what-changed",
        title: "本季边际变化",
        kind: "what-changed",
        lead: { text: "新架构放量。", sourceIds: ["secmat-1"] },
        items: [
          {
            label: "指引兑现",
            tag: "新一代架构爬坡超出此前指引中枢",
            metric: "季度营收占比超85%且同比+62%",
            text: "产能爬坡进展顺利。",
            sourceIds: ["secmat-1"],
          },
        ],
      },
    ],
  });
  assert.ok(detailedDraft.outlookHeadline.length > 40);
  assert.equal(detailedDraft.customKpis?.[1]?.tone, "up");
  assert.equal(detailedDraft.customKpis?.[2]?.tone, "down");
});

test("matchesPassage ignores Markdown backslash escapes and HTML entities while keeping numbers strict", () => {
  const passage = "The trailing PE ratio is 13.70 and the forward PE ratio is 8.83\\. Segment A &amp; B grew 24\\%.";
  assert.equal(
    matchesPassage(passage, "The trailing PE ratio is 13.70 and the forward PE ratio is 8.83."),
    true,
  );
  assert.equal(matchesPassage(passage, "Segment A & B grew 24%."), true);
  assert.equal(
    matchesPassage(passage, "The trailing PE ratio is 13.70 and the forward PE ratio is 8.84."),
    false,
  );
});

test("normalizeDraftEnvelope lifts fields accidentally nested inside businessProfile", () => {
  const nested = {
    businessProfile: {
      archetypes: ["hardtech-mfg", "infra-capex"],
      lifecycle: "hypergrowth-investing",
      profileLabel: "全栈AI算力平台",
      investmentRole: "利润主引擎",
      momentumSignal: "steady",
      momentumLabel: "高增扩规模",
      outlookSignal: "mixed",
      outlookLabel: "量增而毛利承压",
      outlookHeadline: "市场已定价部分增速回落。",
      summary: { text: "测试嵌套修复。", sourceIds: ["secmat-1"] },
      sections: [
        {
          anchor: "what-changed",
          title: "本季边际变化",
          kind: "what-changed",
          lead: { text: "收入增长。", sourceIds: ["secmat-1"] },
          items: [{ label: "变化", text: "增长延续。", sourceIds: ["secmat-1"] }],
        },
      ],
      webLocators: [{ id: "w1", quote: "exact quote from web" }],
    },
  };
  const unwrapped = normalizeDraftEnvelope(nested);
  const parsed = guideDraft.parse(unwrapped);
  assert.equal(parsed.businessProfile?.profileLabel, "全栈AI算力平台");
  assert.equal(parsed.investmentRole, "利润主引擎");
  assert.equal(parsed.sections.length, 1);
  assert.ok(Array.isArray(unwrapped.webLocators));
});

test("resolveEvidenceId recovers unique 1-char typos on long IDs without guessing ambiguous or short IDs", () => {
  const known = new Set([
    "peer-sec-INTC-2026-09-26",
    "peer-sec-TSM-2026-06-30",
    "peer-sec-AAA-2026-09-26",
    "peer-sec-AAB-2026-09-26",
    "w2",
  ]);
  const figByPeriod = new Map([["2026-07-26", "figure-0001-2026-07-26"]]);

  assert.equal(resolveEvidenceId("peer-sec-INT-2026-09-26", known, figByPeriod), "peer-sec-INTC-2026-09-26");
  assert.equal(resolveEvidenceId("figure-9999-2026-07-26", known, figByPeriod), "figure-0001-2026-07-26");
  assert.equal(resolveEvidenceId("w1", known, figByPeriod), "w1");
  assert.equal(resolveEvidenceId("peer-sec-AAC-2026-09-26", known, figByPeriod), "peer-sec-AAC-2026-09-26");

  const dynKnown = new Set([
    "secmat-dyn-md-0000000001-26-000101-b01bae46db311891ea9b6c9d54bed",
    "secmat-tbl-0000000001-26-000101-a123",
    "tr-dyn-TEST-2026-07-26-seg",
  ]);
  assert.equal(
    resolveEvidenceId("secmat-md-0000000001-26-000101-b01bae46db311891ea9b6c9d54bed", dynKnown, figByPeriod),
    "secmat-dyn-md-0000000001-26-000101-b01bae46db311891ea9b6c9d54bed",
  );
  assert.equal(
    resolveEvidenceId("secmat-dyn-tbl-0000000001-26-000101-a123", dynKnown, figByPeriod),
    "secmat-tbl-0000000001-26-000101-a123",
  );
  assert.equal(
    resolveEvidenceId("tr-TEST-2026-07-26-seg", dynKnown, figByPeriod),
    "tr-dyn-TEST-2026-07-26-seg",
  );
});

test("normalizeDraftEnvelope sanitizes and falls back invalid businessProfile enum values", () => {
  const sanitized = normalizeDraftEnvelope({
    businessProfile: {
      archetypes: ["hardtech-mfg", "platform-ecosystem"],
      lifecycle: "mature-reacceleration",
      profileLabel: "成熟独显与AI PC期权",
    },
    investmentRole: "利润增量引擎",
    momentumSignal: "accelerating",
    momentumLabel: "加速扩张",
    outlookSignal: "mixed",
    outlookLabel: "量能待证",
    outlookHeadline: "价格驱动加速但持久性仍待验证。",
    summary: { text: "测试枚举回退。", sourceIds: ["secmat-1"] },
    sections: [
      {
        anchor: "what-changed",
        title: "本季边际变化",
        kind: "what-changed",
        lead: { text: "收入增长。", sourceIds: ["secmat-1"] },
        items: [{ label: "变化", text: "增长延续。", sourceIds: ["secmat-1"] }],
      },
    ],
  }, { archetypes: ["hardtech-mfg"], lifecycle: "scaling-inflection" });
  const parsed = guideDraft.parse(sanitized);
  assert.deepEqual(parsed.businessProfile?.archetypes, ["hardtech-mfg"]);
  assert.equal(parsed.businessProfile?.lifecycle, "scaling-inflection");

  const allInvalid = normalizeDraftEnvelope({
    businessProfile: {
      archetypes: ["bogus-archetype"],
      lifecycle: "bogus-lifecycle",
      profileLabel: "测试回退",
    },
    investmentRole: "利润增量引擎",
    momentumSignal: "steady",
    momentumLabel: "稳健扩张",
    outlookSignal: "positive",
    outlookLabel: "景气延续",
    outlookHeadline: "需求稳健。",
    summary: { text: "测试全非法回退。", sourceIds: ["secmat-1"] },
    sections: [
      {
        anchor: "what-changed",
        title: "本季边际变化",
        kind: "what-changed",
        lead: { text: "收入稳健。", sourceIds: ["secmat-1"] },
        items: [{ label: "变化", text: "需求稳健。", sourceIds: ["secmat-1"] }],
      },
    ],
  }, { archetypes: ["hardtech-mfg", "infra-capex"], lifecycle: "scaling-inflection" });
  const parsedFallback = guideDraft.parse(allInvalid);
  assert.deepEqual(parsedFallback.businessProfile?.archetypes, ["hardtech-mfg", "infra-capex"]);
  assert.equal(parsedFallback.businessProfile?.lifecycle, "scaling-inflection");
});

test("isUnsupportedForeignScript flags Hindi Devanagari pages while allowing English/Chinese", () => {
  const hindi = "यह लेख डेटा सेंटर और गेमिंग चिप बाजार में हालिया बदलावों और आपूर्ति श्रृंखला की चुनौतियों का विस्तृत विश्लेषण प्रस्तुत करता है।";
  assert.equal(isUnsupportedForeignScript(hindi), true);
  assert.equal(isUnsupportedForeignScript("Gaming GPU demand remains strong across desktop and laptop channels in 2026, with AI inference adoption accelerating."), false);
  assert.equal(isUnsupportedForeignScript("2026 年消费级与数据中心显卡需求保持稳健增长，AI PC 推动中高端产品渗透率持续提升。"), false);
});

test("scoreWebCandidate penalizes localized non-English URLs below regular candidates", () => {
  const base = 0.8;
  assert.ok(scoreWebCandidate("https://example.com/hi/news/gpu-update", base) < scoreWebCandidate("https://example.com/news/gpu-update", base));
  assert.ok(scoreWebCandidate("https://fr.reuters.com/article/tech", base) < scoreWebCandidate("https://www.reuters.com/technology/chips", base));
  assert.equal(scoreWebCandidate("https://example.com/hi/news/gpu-update", base), base - 0.65);
});

test("mergeBusinessGuideOverviewTrace consolidates segments and overview into one idempotent trace", () => {
  const makeChild = (idx: number, label: string, durationMs: number, tokens: [number, number, number, number], startedAt: string) =>
    buildArticleTrace({
      traceId: `guide-doc:TEST:seg-${idx}:1`,
      runId: `guide-doc:TEST:seg-${idx}:1`,
      articleKind: "business-guide-doc",
      ticker: "TEST",
      articleKey: `doc-${idx}`,
      subjectLabel: label,
      mode: "initial",
      status: "published",
      settledBy: "harness",
      model: "deepseek/deepseek-v4.1-flash-1017",
      effort: "low",
      startedAt,
      endedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
      totalDurationMs: durationMs,
      reviewRounds: 1,
      renderRounds: 1,
      blocks: 5,
      promptFidelity: "captured",
      promptContexts: [
        {
          id: "guide:compose",
          source: "captured",
          phase: "guide-compose",
          label: "JIT 透镜拆解成稿",
          model: "deepseek/deepseek-v4.1-flash-1017",
          effort: "low",
          systemPrompt: "sys",
          systemPromptChars: 3,
        },
      ],
      steps: [
        {
          step: 1,
          phase: "guide-blueprint",
          label: "动态画像与研究蓝图",
          kind: "model-call",
          model: "deepseek/deepseek-v4.1-flash-1017",
          startedAt,
          endedAt: new Date(Date.parse(startedAt) + 10_000).toISOString(),
          llmDurationMs: 10_000,
          toolDurationMs: 0,
          totalDurationMs: 10_000,
          usage: normalizeUsage({ inputTokens: tokens[0], cachedTokens: tokens[1], outputTokens: tokens[2], reasoningTokens: tokens[3] }),
          thinking: "",
          text: "{}",
          tools: [],
        },
        {
          step: 2,
          phase: "research-fetch",
          label: "动态 SEC 与外部双轨取证",
          kind: "tool-stage",
          model: null,
          startedAt: new Date(Date.parse(startedAt) + 10_000).toISOString(),
          endedAt: new Date(Date.parse(startedAt) + 15_000).toISOString(),
          llmDurationMs: 0,
          toolDurationMs: 5_000,
          totalDurationMs: 5_000,
          usage: emptyUsage(),
          thinking: "",
          text: "6 hits",
          tools: [{ name: "web_search", args: "{}", observation: "hits", durationMs: 500, error: false }],
        },
        {
          step: 3,
          phase: "guide-compose",
          label: "JIT 透镜拆解成稿",
          kind: "model-call",
          model: "deepseek/deepseek-v4.1-flash-1017",
          startedAt: new Date(Date.parse(startedAt) + 15_000).toISOString(),
          endedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
          llmDurationMs: durationMs - 15_000,
          toolDurationMs: 0,
          totalDurationMs: durationMs - 15_000,
          usage: emptyUsage(),
          thinking: "t",
          text: "{}",
          tools: [],
          promptContextId: "guide:compose",
          guidance: { source: "captured", promptContextId: "guide:compose", userPrompt: "{}", userPromptChars: 2 },
        },
      ],
    });

  const seg1 = makeChild(1, "Seg Alpha", 100_000, [70_000, 35_000, 25_000, 15_000], "2026-12-13T10:40:00.000Z");
  const seg2 = makeChild(2, "Seg Beta", 90_000, [60_000, 30_000, 20_000, 12_000], "2026-12-13T11:05:00.000Z");
  const overview = buildArticleTrace({
    traceId: "guide-overview:TEST:1",
    runId: "guide-overview:TEST:1",
    articleKind: "business-guide-overview",
    ticker: "TEST",
    articleKey: "pub-v1",
    subjectLabel: "TEST 公司业务分析",
    mode: "publish",
    status: "published",
    settledBy: "harness",
    model: "deepseek/deepseek-v4.1-flash-1017",
    effort: "low",
    startedAt: "2026-12-13T11:10:00.000Z",
    endedAt: "2026-12-13T11:10:30.000Z",
    totalDurationMs: 30_000,
    blocks: 2,
    promptFidelity: "captured",
    promptContexts: [
      {
        id: "guide:company-synthesis",
        source: "captured",
        phase: "guide-company-synthesis",
        label: "公司级综合前瞻",
        model: "deepseek/deepseek-v4.1-flash-1017",
        effort: "low",
        systemPrompt: "syn",
        systemPromptChars: 3,
      },
    ],
    steps: [
      {
        step: 1,
        phase: "guide-company-synthesis",
        label: "公司级综合前瞻",
        kind: "model-call",
        model: "deepseek/deepseek-v4.1-flash-1017",
        startedAt: "2026-12-13T11:10:00.000Z",
        endedAt: "2026-12-13T11:10:30.000Z",
        llmDurationMs: 30_000,
        toolDurationMs: 0,
        totalDurationMs: 30_000,
        usage: normalizeUsage({ inputTokens: 4_500, cachedTokens: 0, outputTokens: 4_500, reasoningTokens: 3_500 }),
        thinking: "syn",
        text: "{}",
        tools: [],
        promptContextId: "guide:company-synthesis",
        guidance: { source: "captured", promptContextId: "guide:company-synthesis", userPrompt: "{}", userPromptChars: 2 },
      },
    ],
  });

  assert.equal(isBusinessGuideTraceMerged(overview), false);
  const merged = mergeBusinessGuideOverviewTrace(overview, [
    { label: "Seg Alpha", doc: seg1 },
    { label: "Seg Beta", doc: seg2 },
  ]);
  assert.equal(isBusinessGuideTraceMerged(merged), true);
  assert.equal(merged.summary.usage.inputTokens, 134_500);
  assert.equal(merged.summary.usage.cachedTokens, 65_000);
  assert.equal(merged.summary.usage.outputTokens, 49_500);
  assert.equal(merged.summary.usage.reasoningTokens, 30_500);
  assert.equal(merged.summary.usage.totalTokens, 184_000);
  assert.equal(merged.summary.totalDurationMs, 220_000);
  assert.equal(merged.summary.turns, 5);
  assert.equal(merged.summary.toolCalls, 2);
  assert.equal(merged.summary.reviewRounds, 2);
  assert.equal(merged.summary.renderRounds, 2);
  assert.equal(merged.steps.length, 7);
  assert.deepEqual(merged.steps.map(s => s.step), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(merged.steps[0]?.label, "[Seg Alpha] 动态画像与研究蓝图");
  assert.equal(merged.steps[6]?.label, "[公司汇总] 公司级综合前瞻");
  assert.equal(merged.promptContexts?.length, 3);
  assert.equal(merged.promptContexts?.[0]?.id, "seg:0:guide:compose");
  assert.equal(merged.steps[2]?.promptContextId, "seg:0:guide:compose");
  assert.equal(merged.promptContexts?.[2]?.id, "overview:guide:company-synthesis");
  assert.equal(merged.steps[6]?.promptContextId, "overview:guide:company-synthesis");
  assert.equal(merged.childTraces?.length, 2);

  const idempotent = mergeBusinessGuideOverviewTrace(merged, [
    { label: "Seg Alpha", doc: seg1 },
    { label: "Seg Beta", doc: seg2 },
  ]);
  assert.equal(idempotent.summary.usage.totalTokens, 184_000);
  assert.equal(idempotent.steps.length, 7);
});
