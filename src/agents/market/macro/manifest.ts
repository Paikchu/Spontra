import type { AgentManifest } from "../../types.ts";

export const macroAgentManifest: AgentManifest = {
  id: "market.macro",
  name: "Macro Research Analyst",
  displayNameZh: "宏观分析 AGENT",
  tier: "market",
  scope: "market",
  status: "active",
  description:
    "追踪增长、通胀、利率曲线、信用利差、汇率大宗、货币财政、美元流动性管道与机构杠杆资金流八大支柱确定性账本，生成 MacroValuationPack 直接定锚公司估值折现率与永续增长边界，并经独立反证审查后保守发布。",
  iosSurface: "侧边栏 · 宏观 Tab（动态舞台 + 流动性管道 + 估值定锚面板）",
  dependsOn: [],
  foundationInputs: ["foundation/filing-material", "foundation/storage", "foundation/financials"],
  pipelineTasks: [],
  runKinds: ["PUBLIC_RESEARCH_WORKFLOW"],
  piLoaderKind: "public-research",
  outputContracts: [
    "MacroStageResponse",
    "MacroSeriesDetailResponse",
    "MacroValuationPack",
    "PublicResearchList",
    "PublicResearchRead",
    "PublicReportVersion",
  ],
};
