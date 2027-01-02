import { sha256 } from "../../lib/sha256.ts";
import { WebSearchError, type CachePolicy, type ContentData, type ContentRequest, type Retrieval,
  type RetrievalData, type SearchData, type SearchProvider, type SearchRequest } from "./types.ts";
import type { D1R2SearchStore, StoredResult } from "./store.ts";
import { isEdgarUrl, normalizeContent, normalizeSearch } from "./validation.ts";
const MINUTE = 60_000;
export class WebSearchService {
  private readonly provider: SearchProvider;
  private readonly store: D1R2SearchStore;
  private readonly now: () => number;
  constructor(provider: SearchProvider, store: D1R2SearchStore, now: () => number = Date.now) {
    this.provider = provider; this.store = store; this.now = now;
  }
  async search(request: SearchRequest, policy: CachePolicy): Promise<Retrieval<SearchData>> {
    const normalized = normalizeSearch(request);
    const found = await this.retrieve("search", normalized, policy, () => this.provider.search(normalized));
    return { ...found, data: { ...found.data, results: found.data.results.filter(hit => !isEdgarUrl(hit.url)) } };
  }
  async fetchContent(request: ContentRequest, policy: CachePolicy): Promise<Retrieval<ContentData>> {
    const normalized = normalizeContent(request);
    if (isEdgarUrl(normalized.url)) throw new WebSearchError("archive_only");
    return this.retrieve("content", normalized, policy, () => this.provider.fetchContent(normalized));
  }
  private async retrieve<T extends RetrievalData>(kind: T["kind"], request: unknown, policy: CachePolicy,
    fetchData: () => Promise<T>): Promise<Retrieval<T>> {
    if (!policy || typeof policy.scope !== "string" || !policy.scope.trim() || policy.scope.length > 256)
      throw new WebSearchError("invalid_request");
    const maxAge = policy.maxAgeMs ?? (kind === "search" ? 60 * MINUTE : 24 * 60 * MINUTE);
    if (!Number.isFinite(maxAge) || maxAge < 0 || maxAge > 30 * 24 * 60 * MINUTE)
      throw new WebSearchError("invalid_request");
    const provider = kind === "content" ? this.provider.contentId ?? this.provider.id : this.provider.id;
    const key = await sha256(JSON.stringify({ version: 1, provider, scope: policy.scope, kind, request }));
    const wrap = (stored: StoredResult, cache: "hit" | "miss"): Retrieval<T> => ({
      data: stored.data as T, provider, fetchedAt: new Date(stored.fetchedAt).toISOString(),
      expiresAt: new Date(stored.expiresAt).toISOString(), cacheKey: key, cache,
    });
    const cutoffMs = policy.asOf
      ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(policy.asOf.trim()) ? `${policy.asOf.trim()}T23:59:59.999Z` : policy.asOf.trim())
      : NaN;
    const usable = (stored: StoredResult | null): stored is StoredResult => maxAge > 0 && !!stored &&
      stored.data.kind === kind && stored.expiresAt > this.now() && stored.fetchedAt <= this.now() &&
      this.now() - stored.fetchedAt <= maxAge &&
      (!Number.isFinite(cutoffMs) || stored.fetchedAt <= cutoffMs);
    const prior = await this.store.read(key);
    if (!policy.refresh && usable(prior)) return wrap(prior, "hit");
    const owner = crypto.randomUUID();
    if (!await this.store.claim(key, owner, this.now(), this.now() + 2 * MINUTE))
      throw new WebSearchError("busy", true);
    let published = false;
    try {
      const current = await this.store.read(key);
      if (usable(current) && (!policy.refresh || current.fetchedAt > (prior?.fetchedAt ?? -1)))
        return wrap(current, "hit");
      const data = await fetchData();
      const fetchedAt = this.now();
      const ttl = data.kind === "search" && !data.results.length ? Math.min(maxAge, 5 * MINUTE) : maxAge;
      const stored = { data, fetchedAt, expiresAt: fetchedAt + ttl };
      if (!await this.store.publish(key, owner, this.now, stored)) throw new WebSearchError("lease_lost", true);
      published = true;
      return wrap(stored, "miss");
    } finally {
      if (!published) await this.store.release(key, owner);
    }
  }
}
