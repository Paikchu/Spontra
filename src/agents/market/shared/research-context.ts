import type { ArtifactResearchContext } from "../../../foundation/publishing/artifact-contract.ts";
import type { ComposerState } from "../../../foundation/publishing/artifact/document.ts";
import type { FrozenCompanyResearch, ResearchDependency } from "./contract.ts";

export type ResearchUse = ResearchDependency & {
  decision: "adopted" | "rejected" | "not_applicable";
  reason: string;
  companySources: string[];
  financialVariable: string;
};

export type ResearchContextState = {
  composer: ComposerState;
  publicResearchRead?: boolean;
  publicClaimsRead?: string[];
  researchUses?: ResearchUse[];
};

export const isPublicResearchSourceId = (id: string): boolean => /^public\d+c\d+$/.test(id);

type PublicSourceBinding = {
  source?: { url: string | null } | null;
  researchContext?: Pick<ArtifactResearchContext, "reports">;
};

/** Reconstruct only the task's frozen ordinal/claim. A stored citation must still name that exact report version. */
export function frozenPublicResearchSource(
  context: FrozenCompanyResearch | undefined,
  id: string,
  binding?: PublicSourceBinding,
): { title: string; text: string } | null {
  const match = /^public([1-9]\d*)c([1-9]\d*)$/.exec(id);
  if (!match) return null;
  const reportIndex = Number(match[1]) - 1;
  const claimIndex = Number(match[2]) - 1;
  const report = context?.reports[reportIndex]?.report;
  const claim = report?.claims[claimIndex];
  if (!report || !claim) return null;
  if (binding) {
    const recorded = binding.researchContext?.reports[reportIndex];
    if (!binding.source || recorded?.reportId !== report.reportId || recorded.version !== report.version) return null;
    if (binding.source.url !== null) {
      try {
        const url = new URL(binding.source.url);
        if (
          !url.pathname.endsWith(`/research/${encodeURIComponent(report.reportId)}`) ||
          url.searchParams.get("version") !== report.version ||
          url.hash !== `#claim-${encodeURIComponent(claim.id)}`
        ) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }
  return {
    title: `${report.title}: ${claim.title}`,
    text: JSON.stringify({
      reportId: report.reportId,
      version: report.version,
      asOf: report.asOf,
      claim,
      sources: report.sources.filter((source) => claim.sourceIds.includes(source.id)),
      observations: report.observations.filter((observation) => claim.observationIds.includes(observation.id)),
    }),
  };
}
