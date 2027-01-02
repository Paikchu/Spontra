import { INQUIRY_ID, type InquiryRequest, type InquiryReport, type InquiryStatus } from "./inquiry/contract.ts";
import type { ResearchAgentNamespace } from "./binding.ts";
export { INQUIRY_ID, INQUIRY_TIMEOUT, INQUIRY_PHASES, type InquiryPhase, type InquiryStatus, type ResearchBrief, type ImpactPreview } from "./inquiry/contract.ts";

type InquiryAgent = {
  startInquiry(input: InquiryRequest): Promise<InquiryStatus>;
  steerInquiry(owner: string, messageId: string, instruction: string): Promise<{ ok: boolean; error?: string }>;
  inquiryStatus(owner: string): Promise<InquiryStatus | null>;
  inquiryReport(owner: string): Promise<InquiryReport | null>;
  inquirySection(owner: string, section?: number): Promise<unknown>;
};

export async function getInquiryAgent(env: { RESEARCH_AGENTS?: ResearchAgentNamespace }, id: string): Promise<InquiryAgent> {
  if (!env.RESEARCH_AGENTS || !INQUIRY_ID.test(id)) throw new Error("Private research unavailable");
  const { getAgentByName } = await import("agents");
  return await getAgentByName(env.RESEARCH_AGENTS as never, "INQUIRY:" + id) as unknown as InquiryAgent;
}
