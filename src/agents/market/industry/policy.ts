import type { MarketResearchStrategy } from "../shared/engine.ts";

export const INDUSTRY_RESEARCH_STRATEGY: MarketResearchStrategy = {
  type: "industry",
  autoPublishOnApproval: false,
  domainDirective: "Industry research: define boundary, supply/demand, price/contract duration, capacity, unit economics, capital intensity and financing; keep actual vs contracted, period-end vs average capacity, IT vs facility power distinct. Do not compare unlike units or companies with invented normalizing discounts. Fixed-rate debt does not reprice because current market yields rise. Accounting depreciation is not actual replacement timing. Refunds and canceled orders cannot be inferred from liability reclassification alone.",
  reviewerNote: "Human review is still required after yours.",
};
