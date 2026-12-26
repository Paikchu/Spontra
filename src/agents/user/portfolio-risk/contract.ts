export type PortfolioAssetType = "equity" | "etf" | "option" | "cash" | "crypto" | "bond" | "other";

export type PortfolioNewsEvidence = {
  kind: "filing" | "company" | "regulator";
  title: string;
  url: string;
  publishedAt: string;
  quote: string;
};

export type PortfolioNewsItem = {
  eventKey: string;
  ticker: string;
  title: string;
  summary: string;
  impact: string;
  publishedAt: string;
  sourceUrl: string;
  severity: "watch" | "high";
  research: {
    verdict: "confirmed" | "clarified" | "unverified" | "unchanged";
    watchFor: string;
    sources: PortfolioNewsEvidence[];
  };
};

export type PortfolioNewsStatus = {
  enabled: boolean;
  state: "disabled" | "waiting" | "running" | "ok" | "partial" | "error";
  message: string;
  checkedAt: string | null;
  checkedCount: number;
  totalCount: number;
  items: PortfolioNewsItem[];
};

export type PortfolioCurrencyAmount = {
  currency: string;
  amount: number;
};

export type PortfolioBuyingPowerEntry = {
  currency: string;
  amount: number;
  basis: string | null;
};

export type PortfolioPartialFailure = {
  scope: "connections" | "accounts" | "balances" | "positions" | "orders" | "transactions";
  accountId: string | null;
  accountName: string | null;
  message: string;
};

export type PortfolioOptionDetails = {
  underlyingTicker: string;
  optionType: "call" | "put";
  strikePrice: number | null;
  expirationDate: string;
  multiplier: number;
  notionalValue: number;
};

export type PortfolioResearchLink = {
  covered: boolean;
  valuationVerdict: string | null;
  valuationStatus: string | null;
  pricePosition: "below" | "within" | "above" | null;
  gapToBasePct: number | null;
  fairValueLow: number | null;
  fairValueBase: number | null;
  fairValueHigh: number | null;
  latestFilingForm: string | null;
  latestFilingDate: string | null;
  recentEventTitle: string | null;
};

export type PortfolioPosition = {
  positionId: string;
  accountId: string;
  accountName: string;
  brokerageName: string;
  ticker: string;
  displaySymbol: string;
  description: string | null;
  assetType: PortfolioAssetType;
  quantity: number;
  price: number | null;
  costBasis: number | null;
  marketValue: number;
  estimatedBaseMarketValue: number;
  unrealizedPnl: number | null;
  unrealizedPnlPct: number | null;
  dayPnl?: number | null;
  dayChangePct?: number | null;
  weightPct: number;
  currency: string;
  fxRateToBase: number;
  sector: string | null;
  beta: number | null;
  cashEquivalent: boolean;
  optionDetails: PortfolioOptionDetails | null;
  researchLink: PortfolioResearchLink | null;
};

export type UnderlyingExposure = {
  ticker: string;
  equityValue: number;
  optionMarketValue: number;
  optionNotionalExposure: number;
  combinedValue: number;
  weightPct: number;
  covered: boolean;
};

export type ExposureBreakdown = {
  netEquity: number;
  grossExposure: number;
  netExposure: number;
  longExposure: number;
  shortExposure: number;
  cashTotal: number;
  cashWeightPct: number;
  dayPnl?: number | null;
  dayChangePct?: number | null;
  optionPremiumValue: number;
  optionNotional: number;
  top1WeightPct: number;
  top5WeightPct: number;
  hhi: number;
  sectorWeights: Record<string, number>;
  assetClassWeights: Record<string, number>;
  currencyWeights: Record<string, number>;
  factorExposures: Record<string, number>;
  underlyingExposures: UnderlyingExposure[];
};

export type StressTestResult = {
  scenarioId: string;
  label: string;
  estimatedDrawdownPct: number;
  estimatedPnl: number;
  marginUtilizationAfterShock: number | null;
};

export type MarginBufferStatus = {
  equity: number;
  marginDebt: number;
  buyingPower: number | null;
  maintenanceRequirement: number;
  excessLiquidity: number;
  leverageRatio: number;
  basis: "broker_reported" | "estimated_reg_t" | "cash_only";
  status: "healthy" | "watch" | "breach";
};

export type PortfolioRiskSnapshot = {
  schemaVersion: "user-portfolio-risk.v1";
  snapshotId: string;
  userId: string;
  baseCurrency: string;
  /** Absent on legacy snapshots. An empty list means all applied conversions had a reference rate. */
  fxFallbackCurrencies?: string[];
  asOf: string;
  status: "ready" | "unavailable" | "planned";
  positions: PortfolioPosition[];
  exposure: ExposureBreakdown;
  margin: MarginBufferStatus | null;
  stressTests: StressTestResult[];
};

export type PortfolioConnectionSummary = {
  connectionId: string;
  brokerageSlug: string;
  brokerageName: string;
  logoUrl: string | null;
  connectionType: string;
  disabled: boolean;
  disabledDate: string | null;
  accountsCount: number;
};

export type PortfolioAccountSummary = {
  accountId: string;
  connectionId: string;
  brokerageName: string;
  kind: string;
  displayName: string;
  maskedNumber: string;
  status: string | null;
  isPaper: boolean;
  cashOrMargin: "cash" | "margin" | "unknown";
  primaryCurrency: string;
  reportedNetValue: PortfolioCurrencyAmount | null;
  cashBalances: PortfolioCurrencyAmount[];
  buyingPower: PortfolioBuyingPowerEntry[] | null;
  marginLoans: PortfolioCurrencyAmount[] | null;
  estimatedBaseNetValue: number | null;
  allocationPct: number | null;
  positionsCount: number;
  balancesAsOf: string | null;
  positionsAsOf: string | null;
  recentOrdersAsOf: string | null;
  isStale: boolean;
  partialErrors: string[];
};

export type PortfolioRecentOrder = {
  orderId: string;
  accountId: string;
  accountName: string;
  brokerageName: string;
  status: string;
  action: string;
  symbol: string;
  orderType: string;
  timeInForce: string;
  totalQuantity: number | null;
  filledQuantity: number | null;
  openQuantity: number | null;
  canceledQuantity: number | null;
  executionPrice: number | null;
  limitPrice: number | null;
  stopPrice: number | null;
  currency: string | null;
  timePlaced: string | null;
  timeExecuted: string | null;
  legsCount: number;
};

export type PortfolioTransaction = {
  transactionId: string;
  accountId: string;
  accountName: string;
  brokerageName: string;
  type: string;
  date: string;
  description: string;
  symbol: string | null;
  units: number | null;
  price: number | null;
  amount: number | null;
  fee: number | null;
  currency: string | null;
  fxRate: number | null;
};

export type PortfolioMacroSignalItem = {
  signalId: string;
  category: string;
  severity: "normal" | "watch" | "alert" | "critical";
  transition: string;
  titleZh: string;
  summaryZh: string;
  whatItMeansZh: string;
  portfolioImpactZh: string;
  valuationImpactZh: string;
  portfolioStance: "defensive" | "cautious" | "neutral" | "opportunistic";
};

export type PortfolioMarketContext = {
  macroRegime: string | null;
  macroAsOf: string | null;
  liquidityRegime: string | null;
  yieldCurveStatus?: string | null;
  yieldCurveInverted?: boolean;
  curveSlope10y2yBps?: number | null;
  curveSlope10y3mBps?: number | null;
  curveInversionDays?: number | null;
  yieldCurveHeadlineZh?: string | null;
  yieldCurveWhatItMeansZh?: string | null;
  yieldCurvePortfolioImpactZh?: string | null;
  yieldCurveValuationImpactZh?: string | null;
  activeMacroSignals?: PortfolioMacroSignalItem[];
  macroStressTests?: StressTestResult[];
};

export const PORTFOLIO_CACHE_SCHEMA_VERSION = "portfolio-cache.v1" as const;

export type PortfolioCacheSource = "cache" | "stale-cache" | "live" | "unconfigured";

export type PortfolioCacheMetadata = {
  source: PortfolioCacheSource;
  syncedAt: string | null;
  expiresAt: string | null;
  stale: boolean;
  refreshing: boolean;
  ageSeconds: number | null;
  lastSyncError: string | null;
};

export type PortfolioCachedPayload = {
  schemaVersion: typeof PORTFOLIO_CACHE_SCHEMA_VERSION;
  ownerKey?: string;
  retrievedAt: string;
  baseCurrency: string;
  fxNote: string;
  partialFailures: PortfolioPartialFailure[];
  connections: PortfolioConnectionSummary[];
  accounts: PortfolioAccountSummary[];
  snapshot: PortfolioRiskSnapshot | null;
  recentOrders: PortfolioRecentOrder[];
  transactions: PortfolioTransaction[];
  transactionsTotalCount: number | null;
};

export type PortfolioDiagnosisRisk = {
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  relatedTickers: string[];
};

export type PortfolioDiagnosisAction = {
  priority: "p1" | "p2" | "p3";
  action: string;
  rationale: string;
};

export type PortfolioAiDiagnosis = {
  diagnosisId: string;
  asOf: string;
  createdAt: string;
  model: string;
  provider: string;
  riskRating: "low" | "moderate" | "elevated" | "high";
  headline: string;
  summary: string;
  topRisks: PortfolioDiagnosisRisk[];
  concentrationFindings: string[];
  optionAndMarginReview: string;
  valuationAlignmentNotes: string;
  macroRegimeAlignmentNotes?: string;
  suggestedActions: PortfolioDiagnosisAction[];
};

export type PortfolioDiagnosisSummary = {
  diagnosisId: string;
  asOf: string;
  riskRating: "low" | "moderate" | "elevated" | "high";
  headline: string;
  model: string;
  createdAt: string;
};

export type PortfolioDashboardResponse = {
  schemaVersion: "user-portfolio-dashboard.v1";
  configured: boolean;
  retrievedAt: string;
  baseCurrency: string;
  fxNote: string;
  partialFailures: PortfolioPartialFailure[];
  connections: PortfolioConnectionSummary[];
  accounts: PortfolioAccountSummary[];
  snapshot: PortfolioRiskSnapshot | null;
  recentOrders: PortfolioRecentOrder[];
  transactions: PortfolioTransaction[];
  transactionsTotalCount: number | null;
  diagnosis: PortfolioAiDiagnosis | null;
  diagnosisHistory: PortfolioDiagnosisSummary[];
  marketContext: PortfolioMarketContext;
  cache?: PortfolioCacheMetadata;
};
