import type { FinancialMaintenanceCompany, FinancialMaintenanceTask } from '../../../foundation/financials/maintenance-contract.ts';
import type { CompleteFlowPublication } from '../../../foundation/financials/complete-business-flow-contract.ts';
import type { PublicBusinessFlow } from '../../../foundation/financials/business-flow-contract.ts';
import type { PublicCapitalStructure } from '../../../foundation/financials/capital-structure-contract.ts';
import type { Feature, Layer } from '../../../foundation/policy/features-contract.ts';

export type FeatureRunProgress = {
  kind: string;
  status: string;
  stage: string | null;
  steps: Array<{ step?: string; at?: string; note?: string }>;
  startedAt: string;
  updatedAt: string;
};

export const COMPANY_LAYER_STATUS_LABELS = {
  disabled: '已关闭', paused: '已暂停', pending: '待生成', queued: '排队中', running: '运行中',
  ready: '已完成', partial: '待核验', outdated: '待更新', failed: '失败', retrying: '等待重试',
} as const;
export type CompanyLayerStatusCode = keyof typeof COMPANY_LAYER_STATUS_LABELS;
export type CompanyLayerStatus = { code: CompanyLayerStatusCode; label: typeof COMPANY_LAYER_STATUS_LABELS[CompanyLayerStatusCode]; detail?: string; retryAt?: string };
export type BusinessMapCompany = FinancialMaintenanceCompany & {
  layerStatuses: Record<Layer, CompanyLayerStatus>;
  scheduledAnalysis: boolean;
  task: FinancialMaintenanceTask | null;
  collection: { status: string; reasons: string[]; updatedAt: string; completed: number; total: number } | null;
  history: { completed: number; total: number } | null;
  publication: { status: string; outdated: boolean; reasons: string[]; periods: string[]; revenueCoverage?: Array<{ period: string; status: "verified" | "single_segment" | "unverified"; segments: number; adjustments: number }> };
  presentation?: {
    model?: "standard" | "direct_operating" | "financial" | "insurance" | "unknown" | null;
    source: "calculation" | "statement" | "profile" | "degraded" | null;
    afterTax: Array<{ name: string; value: string }>;
    basisChanges: string[];
    profile: { status: "verified" | "unresolved"; accession: string; attempts: number; issues: string[]; updatedAt: string } | null;
  };
  features: Record<Feature, {
    on: boolean;
    publishedAt: string | null;
    run: "running" | "queued" | null;
    progress: FeatureRunProgress[];
    retries?: { task: string; at: string; attempts: number; reason: string }[];
    failure: { at: string; detail: string | null } | null;
  }>;
};
export type BusinessMapCompanies = { companies: BusinessMapCompany[]; automaticCollection: boolean; scheduledAnalysis: boolean; generation: Record<Feature, boolean> };
export type DirectoryCompany = { ticker: string; name: string; exchange: string; cik: string; classes: string[]; layers: Record<Layer, boolean> };
export type BusinessMapDirectory = { total: number; page: number; pages: number; rows: DirectoryCompany[] };
export type CompanyTokenUsage = {
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  callsWithoutTokens: number;
};
export type BusinessMapUsage = {
  ticker: string;
  firstAt: string | null;
  lastAt: string | null;
  layers: Record<Layer, CompanyTokenUsage>;
  unassigned: CompanyTokenUsage;
};
export type IssuerSuggestion = { ticker: string; name: string; exchange: string };
export type BusinessMapCharts = {
  ticker: string;
  status: CompleteFlowPublication["status"];
  reasons: CompleteFlowPublication["reasons"];
  profit: PublicBusinessFlow | null;
  capital: PublicCapitalStructure | null;
};
