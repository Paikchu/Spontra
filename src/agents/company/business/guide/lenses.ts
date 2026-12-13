import { z } from "zod";

export const BUSINESS_ARCHETYPES = [
  "subscription-software",
  "infra-capex",
  "marketplace-network",
  "consumer-retail",
  "hardtech-mfg",
  "financial-credit",
  "pharma-biotech",
  "cyclical-resource",
] as const;

export type BusinessArchetype = (typeof BUSINESS_ARCHETYPES)[number];

export const LIFECYCLE_STAGES = [
  "hypergrowth-investing",
  "scaling-inflection",
  "mature-compounder",
  "turnaround-transition",
] as const;

export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export const DISCLOSURE_DEPTHS = [
  "rich-segment-kpis",
  "revenue-only-segment",
  "consolidated-single",
] as const;

export type DisclosureDepth = (typeof DISCLOSURE_DEPTHS)[number];

export const businessProfileSchema = z.object({
  archetypes: z.array(z.enum(BUSINESS_ARCHETYPES)).min(1).max(2),
  lifecycle: z.enum(LIFECYCLE_STAGES),
  disclosureDepth: z.enum(DISCLOSURE_DEPTHS),
  rationale: z.string().trim().min(10).max(800),
});

export type BusinessProfile = z.infer<typeof businessProfileSchema>;

export const LENS_IDS = [
  "marginal-inflection",
  "driver-tree-growth",
  "competition-value-stick",
  "product-evolution-curves",
  "growth-quality-qor",
  "channel-supply-dependency",
  "unit-economics-pricing",
  "capex-operating-leverage",
  "earnings-quality-qoe",
  "industry-profit-pool",
  "governance-capital-regulation",
  "sector-specialized",
  "risks-gaps-watchlist",
] as const;

export type LensId = (typeof LENS_IDS)[number];

export const SECTION_KINDS = [
  "what-changed",
  "investment-impact",
  "outlook",
  "watch-list",
  "deep-dive",
  "comparison",
  "revenue",
  "explanation",
  "payment",
  "steps",
  "causal-steps",
  "driver-cards",
  "risk-matrix",
] as const;

export type SectionKind = (typeof SECTION_KINDS)[number];

export const MAX_WEB_QUERY_CHARS = 85;

/** Trims web search queries on word boundaries so trailing keywords are not clipped by provider length caps. */
export function trimQueryForSearch(raw: string, maxChars = MAX_WEB_QUERY_CHARS): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxChars * 0.55)) {
    return slice.slice(0, lastSpace).trim();
  }
  return slice.trim();
}

export const BLUEPRINT_ANGLES = [
  "outlook",
  "consensus",
  "analyst-research",
  "competition",
  "monetization",
  "unit-economics",
  "quality-voc",
  "supply-channel",
  "regulation-governance",
  "sector-kpi",
] as const;

export type BlueprintAngle = (typeof BLUEPRINT_ANGLES)[number];

export type AnalyticalLens = {
  id: LensId;
  titleZh: string;
  tier: "core" | "dynamic" | "closing";
  recommendedComponent: SectionKind;
  triggerHint: string;
  filingTableHints: readonly string[];
  transcriptTerms: readonly string[];
  playbook: string;
};

export const LENS_LIBRARY: Record<LensId, AnalyticalLens> = {
  "marginal-inflection": {
    id: "marginal-inflection",
    titleZh: "本季边际变化与核心多空分歧",
    tier: "core",
    recommendedComponent: "what-changed",
    triggerHint: "Core spine (always select): 90-day marginal inflections, market-implied view vs. variant perception, and key debates.",
    filingTableHints: ["guidance", "outlook"],
    transcriptTerms: ["outlook", "guidance", "expect", "inflection", "momentum"],
    playbook: [
      "### Lens: marginal-inflection (本季边际变化与核心多空分歧)",
      "- Recommended UI component: `what-changed` or `outlook`.",
      "- Surface 2–3 genuine 90-day deltas grounded in latest SEC filings, transcripts, and `memoryItems` (tag each with 向上拐点 / 向下承压 / 新变量 / 指引兑现).",
      "- Contrast what market consensus/multiples price in vs. our variant perception (cognitive, timing, or second-derivative margin/growth gap).",
      "- Red flag: narrative spin without quantitative or operational confirmation in filings/transcripts.",
    ].join("\n"),
  },
  "driver-tree-growth": {
    id: "driver-tree-growth",
    titleZh: "原子级量价驱动树与增长趋势",
    tier: "core",
    recommendedComponent: "driver-cards",
    triggerHint: "Core spine (always select): decompose segment revenue into atomic Volume x Price x Mix drivers and multi-quarter trajectory.",
    filingTableHints: ["disaggregated revenue", "segment revenue", "revenue by"],
    transcriptTerms: ["volume", "pricing", "mix", "asp", "growth", "demand"],
    playbook: [
      "### Lens: driver-tree-growth (原子级量价驱动树与增长趋势)",
      "- Recommended UI component: `driver-cards` (paired with `revenue` section if `revenueSeries` has >= 2 comparable periods).",
      "- Break revenue down to the sector's true atomic drivers: Volume x Price x Mix (e.g., seats x ARPU, stores x comp-sales, shipments x utilization x ASP, earning assets x net interest margin, GMV x take rate).",
      "- Cross-check bottom-up implied market share against realistic addressable demand (Top-down vs. Bottom-up feasibility).",
      "- If `revenueSeries` >= 2 periods, include a `revenue` kind section (`items: []`) analyzing 8-quarter YoY acceleration/deceleration and OPM trajectory.",
    ].join("\n"),
  },
  "competition-value-stick": {
    id: "competition-value-stick",
    titleZh: "立体竞争格局、Value Stick 与护城河持续期",
    tier: "core",
    recommendedComponent: "comparison",
    triggerHint: "Core spine (select for competitive positioning): Value Stick (WTP - P - C - WTS), upstream/platform ceiling, moat CAP, and verified peer table.",
    filingTableHints: ["competition", "market share", "customer"],
    transcriptTerms: ["competition", "competitive", "market share", "pricing power", "retention"],
    playbook: [
      "### Lens: competition-value-stick (立体竞争格局、Value Stick 与护城河持续期)",
      "- Recommended UI component: `comparison` (with `peerIds` from `peerBenchmarks` when available, plus 2–3 tabs for Bull Thesis / Bear Thesis / Peer Positioning).",
      "- Map competitive pressure from both vertical rivals and upstream/platform giants that cap pricing (`P`) or distribution.",
      "- Diagnose the Value Stick: Customer Surplus (`WTP - P`, driving retention & word-of-mouth), Firm Margin (`P - C`), and Supplier Surplus (`C - WTS`, bargaining power).",
      "- Evaluate moat durability across magnitude, reinvestment runway, and fade resistance (CAP), explaining why peers with similar growth command different valuation multiples.",
    ].join("\n"),
  },
  "product-evolution-curves": {
    id: "product-evolution-curves",
    titleZh: "产品代际演变、领先窗口与第二曲线成色",
    tier: "dynamic",
    recommendedComponent: "causal-steps",
    triggerHint: "Select when product cycles, strategic pivots, AI/software releases, or second-curve adoption claims drive the thesis.",
    filingTableHints: ["product", "research and development", "disaggregated"],
    transcriptTerms: ["product", "launch", "adoption", "pipeline", "roadmap", "pivot"],
    playbook: [
      "### Lens: product-evolution-curves (产品代际演变、领先窗口与第二曲线成色)",
      "- Recommended UI component: `causal-steps` or `steps`.",
      "- Track product generations and strategic pivots along a timeline: verify whether cost-down or category expansion actually inflected demand, retention, or monetization.",
      "- Separate first-curve core revenue from second/third-curve narratives; flag when a hyped new product contributes only immaterial revenue or traffic.",
    ].join("\n"),
  },
  "growth-quality-qor": {
    id: "growth-quality-qor",
    titleZh: "获客换挡、收入质量与口碑穿透",
    tier: "dynamic",
    recommendedComponent: "driver-cards",
    triggerHint: "Select for subscription software, consumer/retail, or marketplace businesses where retention, acquisition mix, recurrence, or customer sentiment is decisive.",
    filingTableHints: ["deferred revenue", "remaining performance", "net dollar retention", "comparable sales"],
    transcriptTerms: ["retention", "churn", "nrr", "cohort", "customer acquisition", "traffic", "renewal"],
    playbook: [
      "### Lens: growth-quality-qor (获客换挡、收入质量 QoR 与口碑穿透)",
      "- Recommended UI component: `driver-cards` or `deep-dive`.",
      "- Audit Quality of Revenue (QoR): recurring/contracted vs. one-off transactional mix, cohort/net retention, customer concentration, and acquisition channel shifts (organic/PLG vs. paid marketing vs. enterprise sales).",
      "- Penetrate headline top-line growth with Voice-of-Customer (VoC) evidence and billing/fulfillment friction checks (prioritize structured review & benchmark sites such as G2, Trustpilot, Gartner Peer Insights, Consumer Reports, or app-store rating summaries over noisy forums) to catch leaky-bucket growth.",
      "- Red flag: accelerating marketing spend masking rising churn or declining new-cohort quality; undisclosed retention metrics must be logged as explicit gaps.",
    ].join("\n"),
  },
  "channel-supply-dependency": {
    id: "channel-supply-dependency",
    titleZh: "区域结构错配与供应链单点排雷",
    tier: "dynamic",
    recommendedComponent: "driver-cards",
    triggerHint: "Select when geographic revenue mix, single-source supplier bottlenecks, major customer concentration, or distribution/payment platform dependence is material.",
    filingTableHints: ["geographic", "concentration", "significant customers", "supplier", "commitments"],
    transcriptTerms: ["supplier", "concentration", "geographic", "channel", "partner", "supply chain"],
    playbook: [
      "### Lens: channel-supply-dependency (区域结构错配与供应链单点排雷)",
      "- Recommended UI component: `driver-cards` or `deep-dive`.",
      "- Compare user/traffic footprint vs. revenue & gross-profit geography to expose high-volume, low-monetization regions.",
      "- Audit single-point vulnerabilities: upstream supplier concentration (chips, foundational models, raw materials) and multi-sourcing progress; top-customer concentration (>10% disclosures); distribution/app-store/payment rails dependency.",
    ].join("\n"),
  },
  "unit-economics-pricing": {
    id: "unit-economics-pricing",
    titleZh: "微观单位经济性与定价摩擦",
    tier: "dynamic",
    recommendedComponent: "deep-dive",
    triggerHint: "Select when usage/credit pricing, inference/fulfillment variable costs, store-level payback, promotions/subsidies, or take-rate mechanics govern unit profitability.",
    filingTableHints: ["cost of revenue", "gross profit", "store", "fulfillment", "deferred revenue"],
    transcriptTerms: ["unit economics", "gross margin", "pricing", "payback", "cac", "ltv", "breakage", "take rate"],
    playbook: [
      "### Lens: unit-economics-pricing (微观单位经济性与定价摩擦)",
      "- Recommended UI component: `deep-dive` or `driver-cards`.",
      "- Dissect per-unit economics (per task, seat, order, or store): marginal revenue, variable cost, contribution margin, and payback period.",
      "- Check alignment between pricing mechanics (subscription, usage/credit tiers, commission) and underlying variable cost: flag unpredictable usage billing friction, promotional contra-revenue, or breakage/refund distortions inflating apparent gross margin.",
    ].join("\n"),
  },
  "capex-operating-leverage": {
    id: "capex-operating-leverage",
    titleZh: "资本开支周期、折旧滞后与经营杠杆",
    tier: "dynamic",
    recommendedComponent: "investment-impact",
    triggerHint: "Select for cloud/AI infrastructure, semiconductors, manufacturing, or capital-intensive segments where CapEx, utilization, D&A lag, and margin sensitivity drive EBIT/FCF.",
    filingTableHints: ["property and equipment", "depreciation", "capital expenditures", "lease", "segment operating"],
    transcriptTerms: ["capex", "capital expenditure", "depreciation", "utilization", "capacity", "yield", "operating leverage"],
    playbook: [
      "### Lens: capex-operating-leverage (资本开支周期、折旧滞后与经营杠杆)",
      "- Recommended UI component: `investment-impact`.",
      "- Quantify operating leverage, segment EBIT share, incremental EBIT contribution, and ±100bps margin annualized EBIT impact (from `margin100bpsAnnualEbitImpact` when available).",
      "- Confront CapEx-to-depreciation lag (`capexToDaRatio` / `daToCapexPct`), capacity utilization/yield ramp, and lease/purchase commitments; assess whether incremental returns exceed cost of capital (ROIC/CROCI) or face lifecycle fade.",
    ].join("\n"),
  },
  "earnings-quality-qoe": {
    id: "earnings-quality-qoe",
    titleZh: "盈利质量、现金周期与资本造血",
    tier: "dynamic",
    recommendedComponent: "investment-impact",
    triggerHint: "Select when Billings/RPO divergence, working capital cash conversion (CCC), SBC dilution, accruals quality, or capital allocation discipline is central.",
    filingTableHints: ["cash flows", "accounts receivable", "inventory", "deferred revenue", "stock-based compensation", "remaining performance"],
    transcriptTerms: ["free cash flow", "working capital", "rpo", "billings", "backlog", "buyback", "dilution", "sbc"],
    playbook: [
      "### Lens: earnings-quality-qoe (盈利质量 QoE、现金周期与资本造血)",
      "- Recommended UI component: `investment-impact` or `deep-dive`.",
      "- Audit Quality of Earnings (QoE): compare Billings/RPO/backlog growth vs. recognized revenue; check `cfoToOperatingIncomePct` (Proof of Cash) and accruals divergence; quantify `sbcToRevenuePct` true dilution.",
      "- Analyze Cash Conversion Cycle (`DSO + DIO - DPO`) to distinguish negative-working-capital compounders from cash-hungry growth.",
      "- Check capital discipline (`capexToDaRatio` < 1 warning for deferred maintenance, M&A track record, buyback efficacy).",
    ].join("\n"),
  },
  "industry-profit-pool": {
    id: "industry-profit-pool",
    titleZh: "产业链利润池迁移与供需曲线",
    tier: "dynamic",
    recommendedComponent: "explanation",
    triggerHint: "Select for cyclical, hardware/semiconductor, energy/materials, or value-chain businesses where profit-pool shifts or supply-demand clearing govern pricing.",
    filingTableHints: ["backlog", "raw materials", "backlog", "pricing"],
    transcriptTerms: ["supply", "demand", "inventory", "cycle", "industry", "capacity", "pricing"],
    playbook: [
      "### Lens: industry-profit-pool (产业链利润池迁移与供需曲线)",
      "- Recommended UI component: `explanation` or `driver-cards`.",
      "- Map upstream -> midstream -> downstream margin pools and identify whether economic rent is migrating toward or away from this segment.",
      "- Assess industry capacity additions, inventory cycles, technological cost curves, and demand elasticity.",
    ].join("\n"),
  },
  "governance-capital-regulation": {
    id: "governance-capital-regulation",
    titleZh: "组织治理、资本配置与监管合规约束",
    tier: "dynamic",
    recommendedComponent: "deep-dive",
    triggerHint: "Select when antitrust/export/regulatory overhang, M&A/spin-off execution, leadership transitions, dual-class governance, or capital allocation disputes matter.",
    filingTableHints: ["legal proceedings", "regulatory", "share repurchase", "acquisitions", "divestiture"],
    transcriptTerms: ["regulatory", "antitrust", "export", "tariff", "spin-off", "acquisition", "capital allocation"],
    playbook: [
      "### Lens: governance-capital-regulation (组织治理、资本配置与监管合规)",
      "- Recommended UI component: `deep-dive` or `driver-cards`.",
      "- Evaluate role-mapped leadership execution (technical execution stability vs. management guidance credibility against historical filings) and insider/capital alignment.",
      "- Assess regulatory/antitrust/tariff/export-control constraints and M&A/spin-off integration or divestiture timelines disclosed in 10-K/10-Q filings.",
    ].join("\n"),
  },
  "sector-specialized": {
    id: "sector-specialized",
    titleZh: "垂直赛道专属经营指标拆解",
    tier: "dynamic",
    recommendedComponent: "driver-cards",
    triggerHint: "Select ONLY for specialized regulated verticals: financial-credit (NIM, NPL/vintage credit quality, provisions, CET1) or pharma-biotech (clinical pipeline, LOE, reimbursement).",
    filingTableHints: ["net interest", "allowance for credit", "nonperforming", "regulatory capital", "clinical", "patent"],
    transcriptTerms: ["net interest margin", "credit quality", "charge-off", "capital ratio", "clinical", "fda", "patent", "trial"],
    playbook: [
      "### Lens: sector-specialized (垂直赛道专属经营指标拆解)",
      "- Recommended UI component: `driver-cards` or `deep-dive`.",
      "- For `financial-credit`: dissect earning assets x net interest margin, deposit beta/funding cost stability, NPL/net charge-off & vintage delinquency trends, allowance coverage, and CET1/regulatory capital buffers.",
      "- For `pharma-biotech`: dissect clinical pipeline phases, addressable patient population, patent expiry (LOE) cliffs, regulatory milestone risk, and payer reimbursement pricing.",
    ].join("\n"),
  },
  "risks-gaps-watchlist": {
    id: "risks-gaps-watchlist",
    titleZh: "二维风险矩阵、披露盲区与跟踪哨兵",
    tier: "closing",
    recommendedComponent: "risk-matrix",
    triggerHint: "Closing spine (always select): separate external uncontrollable constraints from internal improvable levers, document undisclosed KPI gaps, and set falsifiable 1–4Q watch items.",
    filingTableHints: ["risk factors", "commitments and contingencies"],
    transcriptTerms: ["risk", "headwind", "milestone", "guidance", "visibility"],
    playbook: [
      "### Lens: risks-gaps-watchlist (二维风险矩阵、披露盲区与跟踪哨兵)",
      "- Recommended UI component: include a `risk-matrix` section (buckets: `external` 外部不可控约束, `internal` 内部可改善杠杆, `gap` 披露盲区与待核验) and/or a `watch-list` section.",
      "- Explicitly isolate structural external constraints (macro/regulatory/platform caps) from company-fixable execution levers.",
      "- Never guess undisclosed KPIs (e.g., missing segment EBIT, cohort retention, breakage, credit vintage): record them explicitly in the `gap` bucket and convert them into concrete 1–4 quarter falsifiable watch items tied to `memoryItems`.",
    ].join("\n"),
  },
};

export const segmentBlueprintSchema = z.object({
  profile: businessProfileSchema,
  selectedLenses: z
    .array(z.enum(LENS_IDS))
    .min(4)
    .max(7)
    .refine(ids => new Set(ids).size === ids.length, "selectedLenses must be unique")
    .refine(ids => ids.includes("risks-gaps-watchlist"), "selectedLenses must include risks-gaps-watchlist")
    .refine(
      ids => ids.filter(id => LENS_LIBRARY[id].tier === "core").length >= 2,
      "selectedLenses must include at least 2 core lenses",
    )
    .refine(
      ids => ids.some(id => LENS_LIBRARY[id].tier === "dynamic"),
      "selectedLenses must include at least 1 dynamic lens",
    ),
  omittedLensesNote: z.string().trim().min(5).max(1200),
  keyDebates: z
    .array(
      z.object({
        topic: z.string().trim().min(4).max(300),
        consensusView: z.string().trim().min(4).max(600),
        hypothesisToTest: z.string().trim().min(4).max(600),
      }),
    )
    .min(2)
    .max(4),
  filingQueries: z.array(z.string().trim().min(2).max(160)).min(1).max(4),
  transcriptTerms: z.array(z.string().trim().min(2).max(80)).max(6).default([]),
  webQuestions: z
    .array(
      z.object({
        lensId: z.enum(LENS_IDS),
        angle: z.enum(BLUEPRINT_ANGLES),
        question: z.string().trim().min(5).max(600),
        query: z.string().trim().min(5).max(200),
        maxAgeDays: z.number().int().min(30).max(365).default(180),
        freshOnly: z.boolean().default(true),
      }),
    )
    .min(4)
    .max(6),
});

export type SegmentBlueprint = z.infer<typeof segmentBlueprintSchema>;

export type LensManifestEntry = {
  id: LensId;
  titleZh: string;
  tier: "core" | "dynamic" | "closing";
  recommendedComponent: SectionKind;
  triggerHint: string;
};

/** Compact lens catalog injected into Stage-1 Blueprint only (~700 tokens). */
export function buildLensManifest(): LensManifestEntry[] {
  return LENS_IDS.map(id => {
    const lens = LENS_LIBRARY[id];
    return {
      id: lens.id,
      titleZh: lens.titleZh,
      tier: lens.tier,
      recommendedComponent: lens.recommendedComponent,
      triggerHint: lens.triggerHint,
    };
  });
}

/** Just-in-time playbook loader: injects ONLY the selected lenses into Compose and Review prompts. */
export function renderSelectedLensPlaybooks(lensIds: readonly LensId[]): string {
  const unique = [...new Set(lensIds)];
  return [
    "## Selected Analytical Lenses (JIT Playbooks — follow strictly for this business):",
    ...unique.map(id => LENS_LIBRARY[id].playbook),
  ].join("\n\n");
}

/** Collects deduplicated SEC filing lookup queries and transcript search keywords from selected lenses + blueprint overrides. */
export function collectLensLookupTerms(
  lensIds: readonly LensId[],
  extraFilingQueries: readonly string[] = [],
  extraTranscriptTerms: readonly string[] = [],
): { filingQueries: string[]; transcriptTerms: string[] } {
  const filingSet = new Set<string>();
  const transcriptSet = new Set<string>();

  for (const q of extraFilingQueries) {
    const trimmed = q.trim();
    if (trimmed.length >= 2) filingSet.add(trimmed);
  }
  for (const t of extraTranscriptTerms) {
    const trimmed = t.trim().toLowerCase();
    if (trimmed.length >= 2) transcriptSet.add(trimmed);
  }

  for (const id of lensIds) {
    const lens = LENS_LIBRARY[id];
    for (const hint of lens.filingTableHints) filingSet.add(hint);
    for (const term of lens.transcriptTerms) transcriptSet.add(term);
  }

  return {
    filingQueries: [...filingSet].slice(0, 10),
    transcriptTerms: [...transcriptSet].slice(0, 12),
  };
}
