import type { UserAgentIsolationSpec } from "../types.ts";

export const PORTFOLIO_RISK_ISOLATION: UserAgentIsolationSpec = {
  scope: "per_user",
  identitySource: "cloudflare_access_jwt_sub",
  persistenceModel: "per_user_isolated_store",
  crossUserSharingAllowed: false,
};

export type PortfolioPosition = {
  ticker: string;
  assetType: "equity" | "option" | "cash";
  quantity: number;
  marketValue: number;
  currency: string;
  beta: number | null;
};

export type ExposureBreakdown = {
  grossExposure: number;
  netExposure: number;
  sectorWeights: Record<string, number>;
  factorExposures: Record<string, number>;
};

export type StressTestResult = {
  scenarioId: string;
  label: string;
  estimatedDrawdownPct: number;
  marginUtilizationAfterShock: number | null;
};

export type MarginBufferStatus = {
  equity: number;
  maintenanceRequirement: number;
  excessLiquidity: number;
  status: "healthy" | "watch" | "breach";
};

export type PortfolioRiskSnapshot = {
  schemaVersion: "user-portfolio-risk.v1";
  userId: string;
  asOf: string;
  status: "ready" | "unavailable" | "planned";
  positions: PortfolioPosition[];
  exposure: ExposureBreakdown;
  margin: MarginBufferStatus | null;
  stressTests: StressTestResult[];
};
