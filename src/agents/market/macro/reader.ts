import { listPublicResearch, readPublicResearch, type PublicResearchEnv } from "../shared/store.ts";
import type { PublicResearchList, PublicResearchRead } from "../shared/contract.ts";

export async function listMacroReports(env: PublicResearchEnv, options: { asOf?: string } = {}): Promise<PublicResearchList> {
  return listPublicResearch(env, { type: "macro", asOf: options.asOf });
}

export async function readMacroReport(env: PublicResearchEnv, reportId: string, options: { version?: string; asOf?: string } = {}): Promise<PublicResearchRead> {
  const result = await readPublicResearch(env, reportId, options);
  if (result.report && result.report.type !== "macro") {
    return { status: "unavailable", report: null, history: [], reason: "type_mismatch" };
  }
  return result;
}
