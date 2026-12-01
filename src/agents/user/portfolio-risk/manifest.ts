import type { AgentManifest } from "../../types.ts";

export const portfolioRiskAgentManifest: AgentManifest = {
  id: "user.portfolio-risk",
  name: "User Portfolio & Risk Control Agent",
  displayNameZh: "仓位风控 AGENT",
  tier: "user",
  scope: "user",
  status: "planned",
  description: "面向每位用户独立隔离的持仓敞口、相关性压力测试、回撤边界与保证金安全边际监控智能体。",
  iosSurface: "用户专属 · 仓位风控（待接入）",
  dependsOn: [
    "company.valuation",
    "company.earnings",
    "company.events",
    "company.technicals",
    "company.options",
    "market.macro",
    "market.industry",
    "market.capital-flow",
  ],
  foundationInputs: ["foundation/auth", "foundation/financials"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: ["PortfolioRiskSnapshot", "StressTestResult"],
};
