import type { SecFiling } from "../foundation/sec-filings/sec/sec.ts";

export type AnalysisOperations = {
  loadFiling?(ticker: string, accessionNumber: string): Promise<SecFiling | null>;
  discover(ticker: string): Promise<{ feed: unknown; filings: SecFiling[] }>;
  publishFeed(feed: unknown): Promise<void>;
};

export type WorkflowStepContextLike = { attempt: number };

export type WorkflowStepLike = {
  do<T>(name: string, callback: (context?: WorkflowStepContextLike) => Promise<T>): Promise<T>;
  waitFor?<T>(name: string, check: () => Promise<T | null>, recheck: number): Promise<T>;
};
