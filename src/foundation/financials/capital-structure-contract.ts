export type CapitalSource = { accession: string; url: string; filedAt: string; form: string };

// Captions and inline filing tags can name the same instrument differently.
export const RESTRICTED_FUNDS = /\brestricted[- ]?(?:cash|funds)|(?:And|Equivalents)RestrictedCash|受限(?:资金|现金)/i;
export const NON_CASH_INVESTMENT = /non[- ]?marketable|equity[- ]?(?:securities|investments)|long[- ]?term[- ]?investments|(?:securities|investments)[, -]*non[- ]?current|non[- ]?current[- ]?(?:marketable[- ]?)?(?:securities|investments)|非(?:流通|上市|公开交易)证券|股权投资|权益证券/i;

export type AssetGroup = "cash" | "receivables" | "inventory" | "productive" | "leaseAssets" | "intangibles" | "investments" | "other";
export type LiabilityGroup = "debt" | "leases" | "customerAdvances" | "payables" | "deferredTax" | "other";
export type EquityGroup = "paidIn" | "retained" | "otherEquity" | "noncontrolling" | "redeemable";
export type OperatingGroup = "netIncome" | "nonCash" | "workingCapital" | "other";
export type InvestingGroup = "capex" | "acquisitions" | "investments" | "other";
export type FinancingGroup = "debtIssued" | "debtRepaid" | "equityIssued" | "buybacks" | "dividends" | "leasePrincipal" | "other";
export type SupplementalGroup = "interestPaid" | "taxesPaid" | "unpaidCapex" | "leaseAssetsObtained" | "other";

export type CapitalLine<G extends string> = { id: string; label: string; concept: string; group: G; value: string };

export type BalanceSheet = {
  asOf: string;
  currency: string;
  assets: CapitalLine<AssetGroup>[];
  liabilities: CapitalLine<LiabilityGroup>[];
  equity: CapitalLine<EquityGroup>[];
  totals: { assets: string; liabilities: string; equity: string; currentAssets: string | null; currentLiabilities: string | null };
  source: CapitalSource;
};

export type CashFlowSection<G extends string> = { total: string; lines: CapitalLine<G>[] | null };

export type CashFlowStatement = {
  periodStart: string;
  periodEnd: string;
  currency: string;
  basis: "reported" | "derived";
  formula?: string;
  operating: CashFlowSection<OperatingGroup>;
  investing: CashFlowSection<InvestingGroup>;
  financing: CashFlowSection<FinancingGroup>;
  fxEffect: string | null;
  netChange: string;
  supplemental: CapitalLine<SupplementalGroup>[];
  sources: CapitalSource[];
};

export type RpoBucket = { start: string | null; months: number | null; share: string | null; amount: string | null };

export type RpoDisclosure = { asOf: string; currency: string; total: string; buckets: RpoBucket[]; source: CapitalSource };

export type ScheduleKind = "debtMaturities" | "leasePaymentsDue" | "purchaseObligations";

export type ScheduleBucket = { from: number; to: number | null; amount: string };

export type CapitalSchedule = { kind: ScheduleKind; asOf: string; currency: string; total: string | null; buckets: ScheduleBucket[]; source: CapitalSource };

export type CapitalQuarter = {
  periodEnd: string;
  rpo?: RpoDisclosure | null;
  schedules?: CapitalSchedule[];
  balanceSheet: BalanceSheet | null;
  cashFlow: CashFlowStatement | null;
  yearToDate: CashFlowStatement | null;
};

export type PublicCapitalStructure = { schemaVersion: "capital-structure.v1"; ticker: string; quarters: CapitalQuarter[] };

export type CapitalFiling = {
  version: string;
  source: CapitalSource;
  rpo?: RpoDisclosure | null;
  schedules?: CapitalSchedule[];
  balanceSheet: BalanceSheet | null;
  cashFlow: CashFlowStatement | null;
  issues: string[];
};
