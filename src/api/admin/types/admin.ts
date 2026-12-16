export type ReportAdminStatus = "unreviewed" | "reviewed" | "processing" | "failed" | "pending";
export type ReportAdminItem = {
  ticker: string; companyName: string; accessionNumber: string; form: string;
  reportDate: string; filingDate: string; reportVersion: string | null; sharedReport?: boolean;
  generatedAt: string | null; updatedAt: string; status: ReportAdminStatus;
  stage: string | null; errorCode: string | null; reviewedAt: string | null;
  indexed: number; automaticAnalysisPaused: boolean;
  canRegenerate: boolean; workflowInstanceId: string | null;
};
export type ReportAdminPage = { reports: ReportAdminItem[]; nextCursor: string | null };
export type ReportAdminRunItem = {
  runId: string;
  jobId: string;
  status: string;
  currentStage: string;
  attempt: number;
  requestedBy: string;
  updatedAt: string;
  completedAt: string | null;
  errorCode: string | null;
  errorDetail: string | null;
  model: string | null;
  calls: number;
  runtimeMode: "pi" | "legacy" | "unknown";
  canResume: boolean;
};
export type ReportAdminRunsResponse = { runs: ReportAdminRunItem[] };
type ReportRunTurn = { turn: number; thought: string; action: string; input: string; observation: string; failed?: boolean };
export type ReportRunProcess = {
  status: string | null; error: { message?: string } | null; step: string | null; updatedAt: string | null;
  sessions: Array<{ operationId: string; kind: string; turns: number; spent: number; active: boolean; trail: ReportRunTurn[] }>;
  /** The run's summary row, once it has one. */
  summary?: ReportRunSummary | null;
};
type ReportRunSummary = {
  status: string; settledBy: string | null; startedAt: string | null; endedAt: string; turns: number; tools: Record<string, number>;
  reviewRounds: number; renderRounds: number; sectionsRead: number; charsRead: number; compactions: number; blocks: number; degraded: string[];
  detail: Record<string, unknown>;
};
