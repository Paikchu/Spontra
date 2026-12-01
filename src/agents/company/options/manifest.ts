import type { AgentManifest } from "../../types.ts";

export const optionsAgentManifest: AgentManifest = {
  id: "company.options",
  name: "Company Options Implied Expectations & Strategy Expression Agent",
  displayNameZh: "期权分析 AGENT",
  tier: "company",
  scope: "company",
  status: "planned",
  description: "基于实时/日频期权链确定性计算 7D/30D/财报日隐含波动带（Expected Move ±1σ）、IV Rank、25-Delta Skew、期限结构与做市商 Gamma 结构（GEX / Zero-Gamma Flip / Put-Call Wall），结合估值锚、技术关键位与事件窗口推荐最优期权/正股表达方式并测算执行成本。",
  iosSurface: "公司 · 估值/交易视图叠加层 & 期权结构（待接入）",
  dependsOn: ["company.valuation", "company.events", "company.technicals", "market.capital-flow"],
  foundationInputs: ["foundation/storage", "foundation/publishing"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: [
    "OptionsAnalysisSnapshot",
    "ExpectedMoveBand",
    "GammaStructure",
    "OptionExpressionProposal",
  ],
};
