import {
  ARTIFACT_REQUIRED_BLOCKS,
  type ArtifactKind,
} from "../publishing/artifact-contract.ts";
import type { ComposerState } from "../publishing/artifact/document.ts";
import {
  DEFAULT_ARTIFACT_RUBRIC,
  FILING_REPORT_RUBRIC,
  type VisualRubric,
} from "../visual-qa/index.ts";

export type StudioSectorPreset = {
  kind: ArtifactKind;
  label: string;
  requiredBlocks: readonly string[];
  sectorGuide: string;
  rubric: VisualRubric;
};

const makeRubric = (id: string, extraPrompt: string): VisualRubric => ({
  ...DEFAULT_ARTIFACT_RUBRIC,
  id,
  extraPrompt,
});

export const STUDIO_SECTOR_PRESETS: Record<ArtifactKind, StudioSectorPreset> = {
  "filing-report": {
    kind: "filing-report",
    label: "财报与监管披露研报",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["filing-report"],
    sectorGuide: "Financial filing report: foreground the headline tension with a scannable KPI strip and focus-grid, pair analytical prose with quantitative comparison tables and data charts, illustrate business drivers or cash/backlog bridges cleanly via custom theme-safe SVG diagrams (add_diagram) when clarity improves, and fold secondary footnotes/debt/lease disclosures into progressive disclosure accordions. Never fabricate figures inside layouts or diagrams.",
    rubric: FILING_REPORT_RUBRIC,
  },
  "business-guide": {
    kind: "business-guide",
    label: "商业模式与产品拆解指南",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["business-guide"],
    sectorGuide: "Business model guide: open with a crisp revenue-mix overview and core unit-economics KPIs, visualize customer acquisition -> monetization -> margin flywheels or product segment value chains with custom theme-safe SVG diagrams (add_diagram), contrast competitive strengths vs structural constraints via tables or tabs, and fold segment-by-segment details cleanly.",
    rubric: makeRubric(
      "business-guide",
      "In a business guide, emphasize product-line architecture, revenue-engine mechanics, and clear visual diagrams over dense narrative paragraphs.",
    ),
  },
  "valuation-report": {
    kind: "valuation-report",
    label: "估值情景与敏感性分析",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["valuation-report"],
    sectorGuide: "Valuation report: anchor the hero block on market-implied expectations vs scenario range (Bear / Base / Bull) with clear KPI strips, use sorted comparison tables and interactive tabs for assumption sensitivity matrices, illustrate driver-to-equity-value transmission chains with custom SVG diagrams (add_diagram), and collapse detailed model methodology notes.",
    rubric: makeRubric(
      "valuation-report",
      "In a valuation report, ensure scenario assumptions, sensitivity matrices, and bridge visuals stay aligned and uncluttered on mobile widths.",
    ),
  },
  "macro-brief": {
    kind: "macro-brief",
    label: "宏观与利率周期研判",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["macro-brief"],
    sectorGuide: "Macro brief: open with headline regime classification and policy/growth/inflation indicators, visualize monetary and fiscal transmission channels cleanly via custom theme-safe SVG diagrams (add_diagram), separate indicator evidence from asset-class implications via tabs or focused grids, and cite series releases cleanly.",
    rubric: makeRubric(
      "macro-brief",
      "In a macro brief, prioritize clear regime framing, indicator tables with exact release periods, and crisp causal transmission diagrams.",
    ),
  },
  "industry-report": {
    kind: "industry-report",
    label: "行业景气与产业链图谱",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["industry-report"],
    sectorGuide: "Industry report: spotlight upstream-midstream-downstream value capture, pricing power, and capacity cycles with structured custom SVG supply-chain diagrams (add_diagram), use sortable tables for cross-company or sub-sector share/margin comparisons, and pair secular demand vs cyclical risk concisely.",
    rubric: makeRubric(
      "industry-report",
      "In an industry report, value-chain diagrams and structured peer/segment comparisons should carry equal visual weight to prose.",
    ),
  },
  "capital-flow-brief": {
    kind: "capital-flow-brief",
    label: "资金面与流动性研判",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["capital-flow-brief"],
    sectorGuide: "Capital-flow brief: highlight net liquidity regime, institutional positioning, and marginal flow shifts first via metrics strips and directional indicators, diagram cross-market funding/allocation pipes via add_diagram, and present percentile/regime thresholds cleanly in scannable tables.",
    rubric: makeRubric(
      "capital-flow-brief",
      "In a capital-flow brief, liquidity gauges, directional flow tables, and concise regime takeaways must remain immediately scannable.",
    ),
  },
  "portfolio-risk-report": {
    kind: "portfolio-risk-report",
    label: "组合风险与敞口诊断",
    requiredBlocks: ARTIFACT_REQUIRED_BLOCKS["portfolio-risk-report"],
    sectorGuide: "Portfolio risk report: lead with concentration, factor tilt, and tail-drawdown KPIs, illustrate factor/shock propagation with theme-safe SVG diagrams (add_diagram), organize scenario stress-test losses and mitigation actions in scannable tables and disclosure drawers.",
    rubric: makeRubric(
      "portfolio-risk-report",
      "In a portfolio risk report, concentration warnings, stress scenarios, and hedging actions must stand out with clear visual hierarchy.",
    ),
  },
};

export function studioConfigForSector<S extends { composer: ComposerState }>(
  kind: ArtifactKind,
  overrides: {
    sectorGuide?: string;
    rubric?: VisualRubric;
    maxDesignerCalls?: number;
    maxQaCalls?: number;
    contentDigest?: (state: S) => Promise<string>;
  } = {},
) {
  const preset = STUDIO_SECTOR_PRESETS[kind];
  return {
    enabled: true as const,
    sectorGuide: overrides.sectorGuide ?? preset.sectorGuide,
    rubric: overrides.rubric ?? preset.rubric,
    ...(overrides.maxDesignerCalls !== undefined ? { maxDesignerCalls: overrides.maxDesignerCalls } : {}),
    ...(overrides.maxQaCalls !== undefined ? { maxQaCalls: overrides.maxQaCalls } : {}),
    ...(overrides.contentDigest ? { contentDigest: overrides.contentDigest } : {}),
  };
}
