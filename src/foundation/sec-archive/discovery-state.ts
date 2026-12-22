export const DISCOVERY_STATE_PREFIX = "sec:discovery:v1:";
export const discoveryStateKey = (ticker: string) => `${DISCOVERY_STATE_PREFIX}${ticker}`;

/**
 * `collectable`: accessions of the filings collection reads (periodic reports, 6-Ks, earnings 8-Ks), newest first; `collected`
 * the same filings with what reading one needs, so collection depends on no other writer's index (a data-only issuer has none).
 * `fiscalYearEnd` (`MMDD`) and `name` are the issuer's as its submissions state them; EDGAR leaves the year end out for some foreign issuers.
 * `annualForm`: the form of its latest annual report ("10-K", "20-F", "40-F"), so a foreign issuer reads as one before any filing is collected.
 * `current`: the current reports and 40-Fs the `archive` task stores (pipeline/filing-forms.ts), whether or not collection reads them too.
 */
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
  baselinePending?: boolean;
  checkedAt: string;
  collectable?: string[];
  collected?: CollectableFiling[];
  fiscalYearEnd?: string | null;
  name?: string | null;
  annualForm?: string | null;
  current?: DiscoveredFiling[];
};
