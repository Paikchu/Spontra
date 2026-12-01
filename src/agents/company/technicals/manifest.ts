import type { AgentManifest } from "../../types.ts";

export const technicalsAgentManifest: AgentManifest = {
  id: "company.technicals",
  name: "Company Technical Analysis & Timing Agent",
  displayNameZh: "技术面分析 AGENT",
  tier: "company",
  scope: "company",
  status: "planned",
  description: "基于多周期量价数据（日线/小时线 OHLCV 与成交量结构）运行确定性量化引擎，识别趋势形态、支撑/阻力位、动量与量价背离，结合估值锚与催化窗口输出波段买卖点位、止损/止盈与盈亏比（R:R）。",
  iosSurface: "公司 · 估值/交易视图叠加层 & 技术面（待接入）",
  dependsOn: ["company.valuation", "company.events", "market.capital-flow"],
  foundationInputs: ["foundation/storage", "foundation/publishing"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: ["TechnicalAnalysisSnapshot", "TechnicalLevel", "SwingSetup"],
};
