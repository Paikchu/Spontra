import {
  listPublishedResearch,
  presentValuation,
  readPublishedResearch,
  readPublishedResearchSection,
  type ResearchPublicationDetail,
  type ResearchPublicationSummary,
  type ResearchSkillId,
} from "../../agents/research/index.ts";
import type { AnalysisEnv } from "../../operations.ts";

export async function listResearchPublications(
  db: D1Database,
  filter: {
    skillId?: ResearchSkillId;
    ticker?: string;
    accessionNumber?: string;
    includeVersions?: boolean;
    limit?: number;
  } = {},
): Promise<ResearchPublicationSummary[]> {
  return listPublishedResearch(db, filter);
}

export async function getResearchPublication(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  versionNumber?: number,
): Promise<ResearchPublicationDetail | null> {
  const detail = await readPublishedResearch(env,idOrSubjectKey,versionNumber);
  return detail?.valuation && env.DB ? presentValuation(env.DB,detail) : detail;
}

export async function getResearchPublicationSection(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  sectionIndex?: number,
) {
  return readPublishedResearchSection(env, idOrSubjectKey, sectionIndex);
}
