export const SEC_CANONICAL_SERIES_IDS = [
  "revenue",
  "gross_profit",
  "gross_margin",
  "operating_income",
  "operating_margin",
  "net_income",
  "diluted_eps",
  "operating_cash_flow",
  "capex",
  "free_cash_flow",
  "cash",
  "debt",
  "shares",
  "rpo",
  "depreciation",
  "stock_compensation",
  "buybacks",
  "dividends",
  "equity_securities_gains",
  "interest_income",
  "interest_expense",
  "fx_gains",
  "total_assets",
  "total_liabilities",
  "equity",
  "receivables",
  "inventory",
  "long_term_debt",
] as const;

export type SecCanonicalSeriesId = typeof SEC_CANONICAL_SERIES_IDS[number];

export type HistoricalObservation = {
  observationId: string;
  seriesId: SecCanonicalSeriesId;
  metricKey: string;
  value: string;
  unit: string;
  currency?: string;
  basis: "gaap" | "derived";
  periodScope: "quarter" | "annual";
  startDate?: string;
  endDate: string;
  sourceAccession: string;
  sourceFiledAt: string;
  sourceVersion: string;
  qualityStatus: "validated_xbrl";
  xbrlConcept?: string;
  derivationFormula?: string;
};

export type SecHistorySeries = {
  seriesId: SecCanonicalSeriesId;
  quarters: HistoricalObservation[];
  annual: HistoricalObservation[];
};

export type SecHistorySnapshot = {
  registryVersion: string;
  series: SecHistorySeries[];
};

export function hashString(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
