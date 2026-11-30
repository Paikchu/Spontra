import type { AgentManifest } from "../../types.ts";

export const industryAgentManifest: AgentManifest = {
  id: "market.industry",
  name: "Industry Research Analyst",
  displayNameZh: "行业调研 AGENT",
  tier: "market",
  scope: "market",
  status: "active",
  description: "研究行业供需、产能、单位经济、资本开支与融资约束，支持基于宏观声明的增量演进与公司业务标签暴露映射。",
  iosSurface: "侧边栏 · 行业 Tab",
  dependsOn: ["market.macro"],
  foundationInputs: ["foundation/filing-material", "foundation/policy", "foundation/storage"],
  pipelineTasks: [],
  runKinds: ["PUBLIC_RESEARCH_WORKFLOW"],
  piLoaderKind: "public-research",
  outputContracts: [
    "PublicResearchList",
    "PublicResearchRead",
    "PublicReportVersion",
    "CompanyResearchExposure",
    "FrozenCompanyResearch",
  ],
};
