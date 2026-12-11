import type { AgentManifest } from "../../types.ts";

export const userChatAgentManifest: AgentManifest = {
  id: "user.chat",
  name: "User Financial Companion & Proactive Position Control Agent",
  displayNameZh: "主页金融 AGENT",
  tier: "user",
  scope: "user",
  status: "active",
  description:
    "每位用户独有的持久线程金融智能体（1 用户 1 UserAgent DO + PiHarness + 混合内置工具与按需 SpontraSandbox），通过 OpenRouter/Muse 前置硬 Guard 严格聚焦金融领域，接入 DeepSeek 官方 API 与 Web Search，提供 ChatGPT Dots 风格日常投研对话、事件驱动离线简报与只读主动仓位控制。",
  iosSurface: "主页 · Dots 对话流与顶部离线简报窗",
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
  ],
  foundationInputs: ["foundation/auth", "foundation/publishing"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: [
    "UserAgentStateResponse",
    "UserThreadItem",
    "UserBriefingItem",
    "UserRiskGuardrail",
    "RebalanceSimulationResult",
  ],
};
