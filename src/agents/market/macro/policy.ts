import type { MarketResearchStrategy } from "../shared/engine.ts";

export const MACRO_RESEARCH_STRATEGY: MarketResearchStrategy = {
  type: "macro",
  autoPublishOnApproval: true,
  domainDirective: "Macro research: inspect growth/demand, inflation, policy rate/curve, credit, FX, energy and policy. Cover at least five actual sourced variables or clearly mark limited coverage and precise gaps.",
  reviewerNote: "Macro publication requires your complete approval and deterministic source, data and time validation. Reject any material unresolved error.",
  validateDraft(draft) {
    if (draft.coverage === "complete" && new Set(draft.observations.filter(o => o.status === "observed").map(o => `${o.label}:${o.unit}`)).size < 5) {
      throw new Error("Macro full coverage requires at least five sourced actual variables; otherwise declare limited coverage and precise gaps");
    }
  },
};
