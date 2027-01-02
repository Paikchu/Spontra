export interface SearchRequest {
  query: string;
  maxResults?: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  startDate?: string;
  endDate?: string;
}
export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string | null;
  score: number | null;
}
export interface SearchData { kind: "search"; results: SearchHit[] }
export interface ContentRequest { url: string; depth?: "basic" | "advanced" }
export interface ContentData {
  kind: "content";
  url: string;
  /** Set only when the reader observed the final destination of the returned body. */
  finalUrl?: string;
  text: string;
  format: "markdown";
  completeness: "unverified";
}
export type RetrievalData = SearchData | ContentData;
export interface SearchProvider {
  id: string;
  contentId?: string;
  search(request: SearchRequest): Promise<SearchData>;
  fetchContent(request: ContentRequest): Promise<ContentData>;
}
export interface Retrieval<T extends RetrievalData> {
  data: T;
  provider: string;
  fetchedAt: string;
  expiresAt: string;
  cache: "hit" | "miss";
  cacheKey: string;
}
export interface CachePolicy {
  scope: string;
  maxAgeMs?: number;
  refresh?: boolean;
  /** Optional point-in-time cutoff; cached results fetched after this instant are ignored. */
  asOf?: string;
}
export class WebSearchError extends Error {
  readonly code: "invalid_request" | "provider_error" | "busy" | "lease_lost" | "archive_only";
  readonly retryable: boolean;
  readonly httpStatus?: number;
  constructor(code: WebSearchError["code"], retryable = false, httpStatus?: number) {
    super(`Web search: ${code}${httpStatus === undefined ? "" : ` (HTTP ${httpStatus})`}`);
    this.name = "WebSearchError";
    this.code = code;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
  }
}
