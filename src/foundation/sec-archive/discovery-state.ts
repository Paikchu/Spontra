export const DISCOVERY_STATE_PREFIX = "sec:discovery:v1:";
export const discoveryStateKey = (ticker: string) => `${DISCOVERY_STATE_PREFIX}${ticker}`;

export type CollectableFiling = {
  accession: string;
  form: string;
  filedAt: string;
  reportDate: string | null;
  url: string;
};

export type DiscoveredFiling = {
  accession: string;
  form: string;
  items: string;
  filingDate: string;
  reportDate: string;
  document: string;
  acceptedAt?: string;
};

export type DiscoveryState = {
  cik: string;
  accessions: string[];
  activityV1?: boolean;
  briefPage?: string;
  baselinePending?: boolean;
  checkedAt: string;
  collectable?: string[];
  collected?: CollectableFiling[];
  fiscalYearEnd?: string | null;
  name?: string | null;
  annualForm?: string | null;
  current?: DiscoveredFiling[];
};
