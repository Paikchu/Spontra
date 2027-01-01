import type { WorkspaceFile } from "../../../ai/computer/contract.ts";
import type { StoredSdkWebPage } from "../../../ai/pi/web-sources.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import {
  NEWS_SKILL_LIMITS,
  type ResearchReferenceInput,
  type ResearchSkillConfig,
  type ResearchSkillId,
  type ResearchSourceRead,
} from "../contract.ts";
import type { SourceDocument } from "./business/evidence.ts";
import type { PriorFilingManifestEntry } from "../tools/input-mount.ts";

/** Per-run input snapshot retained across Durable Object restarts. */
export type ResearchJournal = {
  get(key: string): string | null;
  putOnce(key: string, json: string): string;
};

export type ResearchWebSnapshot = {
  used: {
    searches: number;
    webReads: number;
  };
  pages: StoredSdkWebPage[];
};

export function emptyResearchWebSnapshot(): ResearchWebSnapshot {
  return { used: { searches: 0, webReads: 0 }, pages: [] };
}

export type ToolSettings = Pick<ResearchSkillConfig, "skillId" | "webSearchEnabled" | "maxSearches">;

export function researchWebLimits(skill: ToolSettings): { maxSearches: number; maxWebReads: number } {
  const maxSearches = skill.webSearchEnabled ? skill.maxSearches : 0;
  if (skill.skillId === "news") {
    const limit = Math.min(maxSearches, NEWS_SKILL_LIMITS.maxSearches);
    return { maxSearches: limit, maxWebReads: limit };
  }
  return { maxSearches, maxWebReads: maxSearches > 0 ? Math.max(maxSearches, 12) : 0 };
}

export type PreparedSkillContext = {
  valuation?: import("./valuation/snapshot.ts").ValuationSnapshot;
  researchCutoff?: string;
  workspaceFiles: WorkspaceFile[];
  contextSummary: string;
  productLeads?: string[];
  documents?: SourceDocument[];
  dataAsOf: string;
  priorFilings?: PriorFilingManifestEntry[];
  loadPriorFiling?: (accessionNumber: string) => Promise<string | null>;
  loadPriorFilingDocuments?: (accessionNumber: string) => Promise<SourceDocument[]>;
  initialSources: ResearchSourceRead[];
};

export type ResearchSkillDefinition = {
  id: ResearchSkillId;
  displayName: string;
  subjectKey(params: { ticker: string; accessionNumber?: string | null; sourceFingerprint?: string | null }): string;
  reportIssue?(markdown: string, skill: ResearchSkillConfig, web: ResearchWebSnapshot, canResearch?: boolean): string | null;
  prepareWorkspace(
    env: AnalysisEnv,
    input: {
      ticker: string;
      accessionNumber?: string | null;
      objective: string;
      referenceInputs: ResearchReferenceInput[];
      runId: string;
      triggerMode?: "admin" | "auto";
      researchDate?: string;
      journal?: ResearchJournal;
      restoring?: boolean;
    },
  ): Promise<PreparedSkillContext>;
};
