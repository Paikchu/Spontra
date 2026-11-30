import { listIndustryReports, readIndustryReport } from "../../../agents/market/industry/index.ts";
import { listMacroReports, readMacroReport } from "../../../agents/market/macro/index.ts";
import {
  listPublicResearch,
  publicResearchListSchema,
  publicResearchReadSchema,
  readPublicResearch,
  type PublicResearchEnv,
  type PublicResearchList,
  type PublicResearchRead,
} from "../../../agents/market/shared/index.ts";
import type { InterfaceReadEnv } from "../../types.ts";

export async function listMarketResearch(
  env: InterfaceReadEnv,
  filter: { type?: "macro" | "industry"; industryId?: string } = {},
): Promise<PublicResearchList> {
  const researchEnv = env as unknown as PublicResearchEnv;
  if (filter.type === "macro") return listMacroReports(researchEnv);
  if (filter.type === "industry") return listIndustryReports(researchEnv, { industryId: filter.industryId });
  return listPublicResearch(researchEnv, { industryId: filter.industryId });
}

export async function getMarketResearch(
  env: InterfaceReadEnv,
  reportId: string,
  options: { type?: "macro" | "industry"; version?: string } = {},
): Promise<PublicResearchRead> {
  const researchEnv = env as unknown as PublicResearchEnv;
  if (options.type === "macro") return readMacroReport(researchEnv, reportId, { version: options.version });
  if (options.type === "industry") return readIndustryReport(researchEnv, reportId, { version: options.version });
  return readPublicResearch(researchEnv, reportId, { version: options.version });
}

export function verifyPublicResearchList(payload: unknown) {
  return publicResearchListSchema.safeParse(payload);
}

export function verifyPublicResearchRead(payload: unknown) {
  return publicResearchReadSchema.safeParse(payload);
}
