import {
  listPublishedResearch,
  readPublishedResearch,
  readPublishedResearchSection,
  type ResearchPublicationDetail,
  type ResearchPublicationSummary,
  type ResearchSkillId,
} from "../../agents/research/index.ts";
import type { AnalysisEnv } from "../../operations.ts";

/**
 * Single shared read service for v2 ResearchAgent Markdown publications.
 * Used uniformly by Admin UI, iOS `/api/business/v2/research*`, and `UserAgent`.
 */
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
  return readPublishedResearch(env, idOrSubjectKey, versionNumber);
}

export async function getResearchPublicationSection(
  env: Pick<AnalysisEnv, "DB" | "SEC_FILINGS">,
  idOrSubjectKey: string,
  sectionIndex?: number,
) {
  return readPublishedResearchSection(env, idOrSubjectKey, sectionIndex);
}
