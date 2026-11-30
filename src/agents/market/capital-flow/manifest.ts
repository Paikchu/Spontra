import type { AgentManifest } from "../../types.ts";

export const capitalFlowAgentManifest: AgentManifest = {
  id: "market.capital-flow",
  name: "Capital Flow & Liquidity Analyst",
  displayNameZh: "资金面 AGENT",
  tier: "market",
  scope: "market",
  status: "planned",
  description: "跟踪跨资产流动性、仓位拥挤度、ETF/机构资金流向与融资环境变化，为估值与风控智能体提供资金面信号。",
  iosSurface: "宏观 / 资金面视图（待实现）",
  dependsOn: ["market.macro", "market.industry"],
  foundationInputs: ["foundation/financials", "foundation/storage"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: ["CapitalFlowReport", "MarketLiquidityIndicator"],
};
