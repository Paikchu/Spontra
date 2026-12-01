import type { AgentManifest } from "../../types.ts";

export const rsiEvolutionAgentManifest: AgentManifest = {
  id: "rsi.evolution",
  name: "Recursive Self-Improvement Evolution Agent",
  displayNameZh: "RSI 进化 AGENT",
  tier: "rsi",
  scope: "system",
  status: "planned",
  description: "负责对各业务智能体输出报告进行 AI 金融分析师质检评分、历史判断回测归因，并生成可审计的 Harness 与策略改进提案。",
  dependsOn: [
    "company.business",
    "company.valuation",
    "company.earnings",
    "company.events",
    "company.technicals",
    "company.options",
    "market.macro",
    "market.industry",
    "market.capital-flow",
    "user.portfolio-risk",
    "user.chat",
  ],
  foundationInputs: ["foundation/publishing", "foundation/storage"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: ["ReportQualityEvaluation", "HarnessEvolutionProposal"],
};
