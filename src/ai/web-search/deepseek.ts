import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { z } from "zod";
import { aiUsageFromMetrics, recordAiUsage } from "../runs/usage.ts";
import { WebSearchError, type ContentData, type ContentRequest, type SearchData, type SearchProvider, type SearchRequest } from "./types.ts";
import { isEdgarUrl, normalizeContent, normalizeSearch, publicUrl } from "./validation.ts";

const searchResponse = z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string(), date: z.string().nullable(), rerank_score: z.number() })) });
const pageResponse = z.object({ content: z.string().min(1) });
const samePageResponse = pageResponse.extend({
  url: z.string().optional(),
  final_url: z.string().optional(),
  finalUrl: z.string().optional(),
  redirected: z.literal(false).optional(),
});
export type WebApiCall = { stage: "web-search" | "web-fetch"; durationMs: number; searchCalls: number; error?: string };

type WebApiOptions = { apiKey: string; signal?: AbortSignal; fetcher?: typeof fetch; record?: (call: WebApiCall) => Promise<void> };
export class DeepSeekWebProvider implements SearchProvider {
  readonly id = "deepseek-search-api:v1";
  private readonly options: WebApiOptions;
  constructor(options: WebApiOptions) { this.options = options; }

  private async request(kind: "search" | "fetch", body: object): Promise<unknown> {
    const started = Date.now();
    const timeout = AbortSignal.timeout(120_000);
    let error: string | undefined;
    try {
      const response = await (this.options.fetcher ?? fetch)(`https://api.deepseek.com/v1/tools/${kind}`, {
        method: "POST", headers: { authorization: `Bearer ${this.options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body), signal: this.options.signal ? AbortSignal.any([timeout, this.options.signal]) : timeout,
      });
      if (!response.ok) {
        error = `http:${response.status}`;
        throw new WebSearchError("provider_error", response.status === 408 || response.status === 429 || response.status >= 500, response.status);
      }
      return await response.json();
    } catch (cause) {
      error ??= "transport";
      throw cause;
    } finally {
      await this.options.record?.({ stage: kind === "search" ? "web-search" : "web-fetch", durationMs: Date.now() - started, searchCalls: kind === "search" ? 1 : 0, ...(error ? { error } : {}) });
    }
  }

  async search(input: SearchRequest): Promise<SearchData> {
    const r = normalizeSearch(input);
    const domainTerms = r.includeDomains?.length ? r.includeDomains.map(d => `site:${d}`).join(" OR ") : "";
    const suffix = [domainTerms, `-site:${SEC_DOMAIN}`, r.startDate ? `after:${r.startDate}` : "", r.endDate ? `before:${r.endDate}` : ""].filter(Boolean).join(" ");
    const room = 128 - [...suffix].length - 1;
    if (room < 3) throw new WebSearchError("invalid_request");
    const query = `${[...r.query].slice(0, room).join("")} ${suffix}`;
    const data = searchResponse.parse(await this.request("search", { query, count: r.maxResults, need_content: false }));
    const results: SearchData["results"] = [];
    for (const h of data.results) {
      let url: string;
      try { url = publicUrl(h.url); } catch { continue; }
      const host = new URL(url).hostname;
      const matches = (domain: string) => host === domain || host.endsWith(`.${domain}`);
      if (isEdgarUrl(url) || r.includeDomains?.length && !r.includeDomains.some(matches) || r.excludeDomains?.some(matches)) continue;
      const publishedAt = h.date && Number.isFinite(Date.parse(h.date)) ? new Date(h.date).toISOString() : null;
      if (publishedAt && (r.startDate && publishedAt.slice(0, 10) < r.startDate || r.endDate && publishedAt.slice(0, 10) > r.endDate)) continue;
      if (!results.some(x => x.url === url)) results.push({ url, title: h.title, snippet: h.snippet, publishedAt, score: h.rerank_score });
    }
    return { kind: "search", results };
  }

  async fetchContent(input: ContentRequest, requireSameUrl = false): Promise<ContentData> {
    const r = normalizeContent(input);
    if (isEdgarUrl(r.url)) throw new WebSearchError("archive_only");
    const payload = await this.request("fetch", { url: r.url });
    if (requireSameUrl) {
      const page = samePageResponse.safeParse(payload);
      if (!page.success || [page.data.url, page.data.final_url, page.data.finalUrl].some(url => url !== undefined && url !== r.url)) {
        throw new WebSearchError("invalid_request");
      }
    }
    const data = pageResponse.parse(payload);
    return { kind: "content", url: r.url, text: data.content, format: "markdown", completeness: "unverified" };
  }
}

export type WebLedgerContext = {
  kind: string;
  ticker?: string;
  runId?: string;
  userHash?: string;
  conversationId?: string;
};

export function createDeepSeekWebProvider(
  env: { DB?: D1Database },
  apiKey: string,
  ledger: WebLedgerContext,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): DeepSeekWebProvider {
  return new DeepSeekWebProvider({
    apiKey,
    signal,
    fetcher,
    record: (call) =>
      recordAiUsage(
        env,
        aiUsageFromMetrics(
          { stage: call.stage, model: "search-fetch-api", ...(call.error ? { error: call.error } : {}) },
          {
            at: new Date(Date.now() - call.durationMs).toISOString(),
            durationMs: call.durationMs,
            provider: "deepseek",
            kind: ledger.kind,
            searchCalls: call.searchCalls,
            ...(ledger.ticker ? { ticker: ledger.ticker } : {}),
            ...(ledger.runId ? { runId: ledger.runId } : {}),
            ...(ledger.userHash ? { userHash: ledger.userHash } : {}),
            ...(ledger.conversationId ? { conversationId: ledger.conversationId } : {}),
          },
        ),
      ),
  });
}
