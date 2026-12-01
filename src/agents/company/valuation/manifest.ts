import type { AgentManifest } from "../../types.ts";

export const valuationAgentManifest: AgentManifest = {
  id: "company.valuation",
  name: "Company Valuation Analyst",
  displayNameZh: "估值分析 AGENT",
  tier: "company",
  scope: "company",
  status: "active",
  description: "整合公司基本面、业务地图与宏观/行业研究约束，输出五维评估、情景估值模型与实时价格指引。",
  iosSurface: "公司 · 估值 Tab",
  dependsOn: ["company.business", "company.earnings", "market.macro", "market.industry", "market.capital-flow"],
  foundationInputs: ["foundation/financials", "foundation/filing-material", "foundation/publishing"],
  pipelineTasks: ["valuation"],
  runKinds: ["VALUATION_WORKFLOW"],
  piLoaderKind: "valuation",
  outputContracts: [
    "ValuationResponse",
    "ValuationPublication",
    "PriceGuide",
    "PriceImpact",
  ],
};
