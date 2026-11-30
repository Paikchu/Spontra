import type { AgentManifest } from "../../types.ts";

export const businessAgentManifest: AgentManifest = {
  id: "company.business",
  name: "Company Business & Product Analyst",
  displayNameZh: "公司业务产品分析 AGENT",
  tier: "company",
  scope: "company",
  status: "active",
  description: "基于 SEC 披露、业务分部与公开产品证据，构建公司业务脑图、产品拆解、同业标签与买方业务地图。",
  iosSurface: "公司 · 业务 Tab",
  dependsOn: ["company.earnings"],
  foundationInputs: ["foundation/financials", "foundation/filing-material", "foundation/publishing"],
  pipelineTasks: ["explainer", "tree", "business-classification", "business-tags", "business-guide", "peers"],
  runKinds: [
    "BUSINESS_EXPLAINER_WORKFLOW",
    "BUSINESS_TREE_WORKFLOW",
    "BUSINESS_CLASSIFICATION_WORKFLOW",
    "BUSINESS_TAGS_WORKFLOW",
  ],
  piLoaderKind: "tree",
  outputContracts: [
    "BusinessMapDirectory",
    "BusinessMapDocument",
    "BusinessExplainer",
    "BusinessTree",
    "BusinessLinksView",
    "BusinessTagsView",
  ],
};
