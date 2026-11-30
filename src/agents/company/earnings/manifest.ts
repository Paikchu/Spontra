import type { AgentManifest } from "../../types.ts";

export const earningsAgentManifest: AgentManifest = {
  id: "company.earnings",
  name: "Company Earnings & SEC Filings Analyst",
  displayNameZh: "财报研究 AGENT",
  tier: "company",
  scope: "company",
  status: "active",
  description: "负责全部 SEC 披露文件（10-Q/10-K/20-F、8-K、6-K、Form 4、增发与代理文件）的财报研读、Living Topic 演进、跨期记忆与事件轨发布。",
  iosSurface: "公司 · 财报分析 / 动态 Tab",
  dependsOn: ["market.macro", "market.industry"],
  foundationInputs: ["foundation/sec-archive", "foundation/filing-material", "foundation/financials", "foundation/publishing"],
  pipelineTasks: ["filing-analysis", "memory", "extract", "events", "transcript"],
  runKinds: ["SEC_MEMORY_WORKFLOW", "FILING_OPERATOR_COMPLETION_WORKFLOW"],
  piLoaderKind: "filing",
  outputContracts: [
    "PublicFilingDigestPage",
    "PublicFilingDetail",
    "EventsPublication",
    "FilingImpactPublication",
    "PublishedArtifact",
  ],
};
