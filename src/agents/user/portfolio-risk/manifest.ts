import type { AgentManifest } from "../../types.ts";

export const portfolioRiskAgentManifest: AgentManifest = {
  id: "user.portfolio-risk",
  name: "User Portfolio & Risk Control Agent",
  displayNameZh: "仓位风控 AGENT",
  tier: "user",
  scope: "user",
  status: "active",
  description: "面向个人只读 SnapTrade 账户的实时持仓解析、敞口与保证金安全边际监控、压力测试及 AI 诊断智能体（不做原始持仓落库）。",
  iosSurface: "用户专属 · 持仓风控（SnapTrade Personal）",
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
  outputContracts: ["PortfolioRiskSnapshot", "StressTestResult", "PortfolioDashboardResponse", "PortfolioAiDiagnosis"],
};
