import type { AgentManifest } from "../../types.ts";

export const capitalFlowAgentManifest: AgentManifest = {
  id: "market.capital-flow",
  name: "Capital Flow & Liquidity Analyst",
  displayNameZh: "资金面 AGENT",
  tier: "market",
  scope: "market",
  status: "active",
  description: "跟踪六维跨资产资金面（美元流动性管道、对冲基金杠杆与仓位、板块轮动、大宗商品、加密流动性、企业资本配置与跨境资金流），经独立反证审查与确定性舞台编译后输出可验证资金面信号与交互式舞台。",
  iosSurface: "侧边栏 · 资金面 Tab",
  dependsOn: ["market.macro", "market.industry"],
  foundationInputs: ["foundation/financials", "foundation/storage"],
  pipelineTasks: ["capital-flow-internal"],
  runKinds: ["PUBLIC_RESEARCH_WORKFLOW"],
  piLoaderKind: "public-research",
  outputContracts: [
    "CapitalFlowReport",
    "MarketLiquidityIndicator",
    "CompiledCapitalFlowStageResponse",
    "CapitalFlowSeriesDetailResponse",
    "CapitalFlowAdminStatus",
    "FrozenFlowLedger",
  ],
};
