import { listPublicResearch, readPublicResearch, type PublicResearchEnv } from "../shared/store.ts";
import type { PublicResearchList, PublicResearchRead } from "../shared/contract.ts";

export { INDUSTRY_RESEARCH_STRATEGY } from "./policy.ts";
export type {
  FrozenCompanyResearch,
  PublicResearchList,
  PublicResearchRead,
  PublicReportSummary,
  PublicReportVersion,
} from "../shared/contract.ts";

export async function listIndustryReports(env: PublicResearchEnv, options: { industryId?: string; asOf?: string; allVersions?: boolean } = {}): Promise<PublicResearchList> {
  return listPublicResearch(env, { type: "industry", industryId: options.industryId, asOf: options.asOf, allVersions: options.allVersions });
}

export async function readIndustryReport(env: PublicResearchEnv, reportId: string, options: { version?: string; asOf?: string } = {}): Promise<PublicResearchRead> {
  const result = await readPublicResearch(env, reportId, options);
  if (result.report && result.report.type !== "industry") {
    return { status: "unavailable", report: null, history: [], reason: "type_mismatch" };
  }
  return result;
}
