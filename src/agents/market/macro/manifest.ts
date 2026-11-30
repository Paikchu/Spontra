import type { AgentManifest } from "../../types.ts";

export const macroAgentManifest: AgentManifest = {
  id: "market.macro",
  name: "Macro Research Analyst",
  displayNameZh: "宏观分析 AGENT",
  tier: "market",
  scope: "market",
  status: "active",
  description: "追踪增长、通胀、利率曲线、信用、汇率、能源与政策变量，经独立反证审查后发布可被下游冻结引用的宏观声明。",
  iosSurface: "侧边栏 · 宏观 Tab",
  dependsOn: [],
  foundationInputs: ["foundation/filing-material", "foundation/storage"],
  pipelineTasks: [],
  runKinds: ["PUBLIC_RESEARCH_WORKFLOW"],
  piLoaderKind: "public-research",
  outputContracts: ["PublicResearchList", "PublicResearchRead", "PublicReportVersion"],
};
