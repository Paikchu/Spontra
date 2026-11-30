import type { AgentManifest } from "../../types.ts";

export const companyEventsAgentManifest: AgentManifest = {
  id: "company.events",
  name: "Company External Events & Catalysts Analyst",
  displayNameZh: "事件 AGENT",
  tier: "company",
  scope: "company",
  status: "planned",
  description: "面向非 SEC 外部事件（行业新闻、监管动态、产品发布与突发催化）进行归因与影响推演；所有 SEC 披露继续由财报研究 AGENT 负责。",
  iosSurface: "公司 · 事件流（待接入）",
  dependsOn: ["company.business", "market.industry"],
  foundationInputs: ["foundation/publishing"],
  pipelineTasks: [],
  runKinds: [],
  outputContracts: ["CompanyEventsFeedResponse", "ExternalCompanyEvent"],
};
