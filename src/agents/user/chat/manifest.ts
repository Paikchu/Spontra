import type { AgentManifest } from "../../types.ts";

export const userChatAgentManifest: AgentManifest = {
  id: "user.chat",
  name: "User Research Assistant & Stage Orchestrator",
  displayNameZh: "对话 AGENT",
  tier: "user",
  scope: "user",
  status: "planned",
  description: "每位用户独有的研究对话智能体，结合固定侧栏交互与舞台动态渲染指令，按权限汇总公司、市场与风控智能体的证据链。",
  iosSurface: "侧边栏 · 研究对话（待接入）",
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
  outputContracts: ["UserChatTurnResponse", "StageRenderDirective"],
};
