import {
  createDirectWebFetch,
  WebFetchError,
  type WebFetchCallOptions,
  type WebFetchPage,
  type WebFetchRequest,
  type WebFetchSource,
} from "agents/webfetch";
import { webFetchTool } from "agents/webfetch/pi";
import {
  WebSearchError,
  type WebSearchCallOptions,
  type WebSearchResponse,
  type WebSearchSource,
} from "agents/websearch";
import { webSearchTool } from "agents/websearch/pi";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { sha256 } from "../../lib/sha256.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { createDeepSeekWebProvider } from "../web-search/deepseek.ts";
import { EXCLUDED_HOSTS } from "../web-search/read-page.ts";
import { researchSearch, resolveDeepSeekSearchKey } from "../web-search/research-search.ts";
import { WebSearchError as SpontraWebSearchError, type SearchData } from "../web-search/types.ts";
import { isEdgarUrl, publicUrl } from "../web-search/validation.ts";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HAS_TIME_RE = /(?:T|\s)\d{1,2}:\d{2}/i;
const DIRECT_FALLBACK_CODES = new Set([
  "web_fetch_blocked",
  "web_fetch_http_error",
  "web_fetch_conversion_failed",
  "web_fetch_unsupported_content_type",
  "web_fetch_unavailable",
  "web_fetch_timeout",
]);
const BLOCKED_DIRECT_HOSTS = [
  SEC_DOMAIN,
  `*.${SEC_DOMAIN}`,
  ...EXCLUDED_HOSTS.flatMap((host) => [host, `*.${host}`]),
];
const encoder = new TextEncoder();

function isExcludedHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return EXCLUDED_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase();
  } catch {
    return false;
  }
}

export type SdkWebHitMeta = {
  title?: string;
  publishedAt: string | null;
};

export type SdkWebCounters = {
  searches: number;
  searchAttempts: number;
  webReads: number;
  readAttempts: number;
  rejectedUrls: string[];
  hitMeta?: Record<string, SdkWebHitMeta>;
};

export type StoredSdkWebPage = {
  id: string;
  url: string;
  finalUrl: string;
  title: string;
  publishedAt: string | null;
  sha256: string;
  r2Key: string | null;
  text: string;
  createdAt: number;
};

export function emptySdkWebCounters(): SdkWebCounters {
  return { searches: 0, searchAttempts: 0, webReads: 0, readAttempts: 0, rejectedUrls: [], hitMeta: {} };
}

export function normalizePublishedAt(value: string | null | undefined, preserveTime: boolean): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  if (!preserveTime || DATE_ONLY_RE.test(trimmed)) return iso.slice(0, 10);
  return HAS_TIME_RE.test(trimmed) ? iso : iso.slice(0, 10);
}

export function isPublishedAfterAsOf(
  publishedAt: string | null | undefined,
  asOf: string | null | undefined,
  strictSameDayWithoutTime = false,
): boolean {
  if (!publishedAt || !asOf) return false;
  const pubTrim = publishedAt.trim();
  const asOfTrim = asOf.trim();
  if (!pubTrim || !asOfTrim) return false;
  const pubMs = Date.parse(pubTrim);
  const cutoffMs = Date.parse(asOfTrim);
  if (!Number.isFinite(pubMs) || !Number.isFinite(cutoffMs)) return false;

  const cutoffHasTime = asOfTrim.includes("T") || HAS_TIME_RE.test(asOfTrim);
  const pubHasTime = !DATE_ONLY_RE.test(pubTrim) && HAS_TIME_RE.test(pubTrim);
  if (cutoffHasTime && pubHasTime) {
    return pubMs > cutoffMs;
  }
  const pubDay = new Date(pubMs).toISOString().slice(0, 10);
  const cutoffDay = new Date(cutoffMs).toISOString().slice(0, 10);
  if (cutoffHasTime && !pubHasTime && strictSameDayWithoutTime) {
    return pubDay >= cutoffDay;
  }
  return pubDay > cutoffDay;
}

function normalizeUrlKey(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    parsed.hash = "";
    return parsed.href;
  } catch {
    return raw.trim();
  }
}

function toSdkSearchError(error: unknown): WebSearchError {
  if (error instanceof WebSearchError) return error;
  if (error instanceof SpontraWebSearchError) {
    const status = error.httpStatus ?? (error.code === "invalid_request" ? 400 : 502);
    const code = status === 429
      ? "web_search_rate_limited"
      : status === 401 || status === 403
        ? "web_search_unauthorized"
        : error.code === "invalid_request"
          ? "invalid_web_search_input"
          : "web_search_unavailable";
    return new WebSearchError(error.message, { status, code, retryable: error.retryable, cause: error });
  }
  return new WebSearchError(error instanceof Error ? error.message : String(error), {
    status: 502,
    code: "web_search_unavailable",
    retryable: true,
    cause: error,
  });
}

export type DeepSeekWebSearchSourceOptions = {
  env: AnalysisEnv;
  runId: string;
  ticker: string;
  kind?: string;
  asOf?: string;
  strictSameDayWithoutTime?: boolean;
  cacheScope?: string;
  cacheMaxAgeMs?: number;
  maxSearches: number;
  maxAttempts?: number;
  getCounters: () => SdkWebCounters;
  saveCounters: (next: SdkWebCounters) => Promise<void> | void;
  searchFn?: (input: { query: string; limit: number; endDate?: string; signal?: AbortSignal }) => Promise<SearchData>;
};

export function createDeepSeekWebSearchSource(options: DeepSeekWebSearchSourceOptions): WebSearchSource {
  const maxAttempts = options.maxAttempts ?? (options.maxSearches > 0 ? options.maxSearches + Math.min(options.maxSearches, 6) : 0);
  const preserveTime = Boolean(options.asOf && (options.asOf.includes("T") || HAS_TIME_RE.test(options.asOf)));

  return {
    async search(request, callOptions?: WebSearchCallOptions): Promise<WebSearchResponse> {
      const counters = options.getCounters();
      if (options.maxSearches <= 0) {
        throw new WebSearchError("本次研究未启用联网搜索，请基于 /workspace/in 中的已挂载资料完成分析。", {
          status: 403,
          code: "web_search_unauthorized",
          retryable: false,
        });
      }
      if (counters.searches >= options.maxSearches) {
        throw new WebSearchError(`联网搜索次数已达上限（${options.maxSearches} 次），请基于已有资料继续完成分析。`, {
          status: 429,
          code: "web_search_rate_limited",
          retryable: false,
        });
      }
      if (counters.searchAttempts >= maxAttempts) {
        throw new WebSearchError(`联网搜索尝试次数已达上限（${maxAttempts} 次），请基于已有资料继续完成分析。`, {
          status: 429,
          code: "web_search_rate_limited",
          retryable: false,
        });
      }

      const started = Date.now();
      const attemptCounters: SdkWebCounters = { ...counters, searchAttempts: counters.searchAttempts + 1 };
      await options.saveCounters(attemptCounters);

      const limit = Math.max(1, Math.min(10, request.limit ?? 8));
      const endDate = options.asOf ? options.asOf.slice(0, 10) : undefined;
      const cacheScope = options.cacheScope ?? `sdk:${options.ticker.toUpperCase()}`;
      const cacheMaxAgeMs = options.cacheMaxAgeMs ?? 24 * 60 * 60_000;
      try {
        const excludeDomains = [SEC_DOMAIN, ...EXCLUDED_HOSTS];
        const data = options.searchFn
          ? await options.searchFn({ query: request.query, limit, endDate, signal: callOptions?.signal })
          : await (async () => {
              const searchReq = { query: request.query, maxResults: limit, excludeDomains, ...(endDate ? { endDate } : {}) };
              if (options.env.DB) {
                const service = researchSearch(options.env, { runId: options.runId, kind: options.kind ?? "web-sdk" });
                const result = await service.search(searchReq, {
                  scope: cacheScope,
                  maxAgeMs: cacheMaxAgeMs,
                  ...(options.asOf ? { asOf: options.asOf } : {}),
                });
                return result.data;
              }
              const apiKey = resolveDeepSeekSearchKey(options.env);
              if (!apiKey) throw new Error("research_search_not_configured");
              return createDeepSeekWebProvider(
                options.env,
                apiKey,
                { kind: options.kind ?? "web-sdk", runId: options.runId, ticker: options.ticker },
                callOptions?.signal,
              ).search(searchReq);
            })();

        const rejected = new Set(attemptCounters.rejectedUrls);
        const hitMetaEntries = Object.entries(attemptCounters.hitMeta ?? {});
        const hitMetaMap = new Map<string, SdkWebHitMeta>(hitMetaEntries);
        const items: WebSearchResponse["items"] = [];
        for (const hit of data.results) {
          if (isEdgarUrl(hit.url) || isExcludedHost(hit.url)) continue;
          const normalizedDate = normalizePublishedAt(hit.publishedAt, preserveTime);
          if (isPublishedAfterAsOf(normalizedDate, options.asOf, options.strictSameDayWithoutTime)) {
            rejected.add(normalizeUrlKey(hit.url));
            continue;
          }
          const urlKey = normalizeUrlKey(hit.url);
          hitMetaMap.set(urlKey, {
            ...(hit.title ? { title: hit.title.slice(0, 200) } : {}),
            publishedAt: normalizedDate,
          });
          items.push({
            url: hit.url,
            title: hit.title,
            description: hit.snippet,
            ...(normalizedDate ? { lastModifiedDate: normalizedDate } : {}),
          });
        }

        const trimmedMeta = Object.fromEntries([...hitMetaMap.entries()].slice(-200));
        const nextCounters: SdkWebCounters = {
          ...attemptCounters,
          searches: attemptCounters.searches + 1,
          rejectedUrls: [...rejected].slice(-200),
          hitMeta: trimmedMeta,
        };
        await options.saveCounters(nextCounters);
        return {
          items,
          metadata: {
            query: request.query,
            requestId: `ds_${options.runId}_${nextCounters.searchAttempts}`,
            latencyMs: Math.max(0, Date.now() - started),
          },
        };
      } catch (error) {
        throw toSdkSearchError(error);
      }
    },
  };
}

export type DeepSeekWebFetchSourceOptions = {
  env: AnalysisEnv;
  runId: string;
  ticker: string;
  kind?: string;
  asOf?: string;
  strictSameDayWithoutTime?: boolean;
  maxReads: number;
  maxAttempts?: number;
  getCounters: () => SdkWebCounters;
  saveCounters: (next: SdkWebCounters) => Promise<void> | void;
  getCachedPage?: (url: string) => StoredSdkWebPage | null;
  onPageStored: (page: StoredSdkWebPage, counters: SdkWebCounters) => Promise<void> | void;
  directSource?: WebFetchSource | null;
  fallbackFetch?: (url: string, signal?: AbortSignal) => Promise<{ url: string; finalUrl?: string; text: string; title?: string }>;
};

function extractPublishedAtFromPage(page: WebFetchPage, preserveTime: boolean): string | null {
  const headerVal = page.headers?.["x-published-at"] ?? page.headers?.["article-published-time"];
  const fromHeader = normalizePublishedAt(headerVal, preserveTime);
  if (fromHeader) return fromHeader;
  const head = page.content.slice(0, 8_000);
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|og:published_time|pubdate|publish[-_]?date|parsely-pub-date|DC\.date\.issued)["'][^>]+content=["']([^"']{8,40})["']/i,
    /<meta[^>]+content=["']([^"']{8,40})["'][^>]+(?:property|name)=["'](?:article:published_time|og:published_time|pubdate|publish[-_]?date|parsely-pub-date|DC\.date\.issued)["']/i,
    /"datePublished"\s*:\s*"([^"]{8,40})"/i,
    /^(?:published(?:_at|\s+at)?|date)\s*:\s*["']?(\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?)["']?$/im,
  ];
  for (const re of patterns) {
    const match = re.exec(head)?.[1];
    const parsed = normalizePublishedAt(match, preserveTime);
    if (parsed) return parsed;
  }
  return null;
}

function toFallbackPage(
  requestedUrl: string,
  data: { url: string; finalUrl?: string; text: string; title?: string },
): WebFetchPage {
  const content = data.text.trim();
  const finalUrl = data.finalUrl || data.url || requestedUrl;
  return {
    url: requestedUrl,
    finalUrl,
    status: 200,
    contentType: "text/markdown",
    via: "converted",
    content,
    totalChars: content.length,
    ...(data.title ? { title: data.title } : {}),
    headers: {},
    bytes: encoder.encode(content).byteLength,
    redirects: [],
  };
}

function cachedToWebFetchPage(cached: StoredSdkWebPage, requestedUrl: string): WebFetchPage {
  return {
    url: requestedUrl,
    finalUrl: cached.finalUrl || cached.url,
    status: 200,
    contentType: "text/markdown",
    via: "converted",
    content: cached.text,
    totalChars: cached.text.length,
    title: cached.title,
    headers: {},
    bytes: encoder.encode(cached.text).byteLength,
    redirects: [],
  };
}

async function archiveWebEvidence(env: AnalysisEnv, digest: string, text: string): Promise<string | null> {
  if (!env.SEC_FILINGS) return null;
  const key = `public-research/evidence/${digest}.txt`;
  try {
    await env.SEC_FILINGS.put(key, text, { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
    return key;
  } catch (error) {
    console.warn(JSON.stringify({ event: "web-evidence-r2-failed", key, error: String(error).slice(0, 200) }));
    return null;
  }
}

export function createDeepSeekWebFetchSource(options: DeepSeekWebFetchSourceOptions): WebFetchSource {
  const maxAttempts = options.maxAttempts ?? (options.maxReads > 0 ? options.maxReads + Math.min(options.maxReads, 8) : 0);
  const preserveTime = Boolean(options.asOf && (options.asOf.includes("T") || HAS_TIME_RE.test(options.asOf)));
  const directSource: WebFetchSource | null =
    options.directSource !== undefined
      ? options.directSource
      : createDirectWebFetch({
          binding: options.env.AI as unknown as Parameters<typeof createDirectWebFetch>[0]["binding"],
          blockedHosts: BLOCKED_DIRECT_HOSTS,
          maxBytes: 5_000_000,
          maxRedirects: 5,
          userAgent: "SpontraResearch/1.0",
        });

  return {
    async fetch(request: WebFetchRequest, callOptions?: WebFetchCallOptions): Promise<WebFetchPage> {
      let cleanUrl: string;
      try {
        cleanUrl = normalizeUrlKey(publicUrl(request.url));
      } catch {
        throw new WebFetchError("仅允许抓取公开的 http/https 网址。", {
          status: 400,
          code: "invalid_web_fetch_input",
          retryable: false,
          url: request.url,
        });
      }
      if (isEdgarUrl(cleanUrl)) {
        throw new WebFetchError("SEC 原始申报请直接从 /workspace/in/filing/ 或 /workspace/in/prior-filings/ 读取，禁止通过网页抓取访问。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }
      if (isExcludedHost(cleanUrl)) {
        throw new WebFetchError("该站点不在允许抓取的公开研究来源范围内。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }

      const counters = options.getCounters();
      const urlKey = normalizeUrlKey(cleanUrl);
      if (counters.rejectedUrls.includes(urlKey)) {
        throw new WebFetchError("该网页发布时间晚于本次研究数据截止时点，不可抓取或引用。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }

      const cached = options.getCachedPage?.(cleanUrl);
      if (cached) {
        const cachedFinalKey = normalizeUrlKey(cached.finalUrl || cached.url);
        if (
          counters.rejectedUrls.includes(cachedFinalKey)
          || isPublishedAfterAsOf(cached.publishedAt, options.asOf, options.strictSameDayWithoutTime)
        ) {
          throw new WebFetchError("该网页发布时间晚于本次研究数据截止时点，不可抓取或引用。", {
            status: 403,
            code: "web_fetch_disallowed_url",
            retryable: false,
            url: cleanUrl,
          });
        }
        return cachedToWebFetchPage(cached, cleanUrl);
      }

      if (options.maxReads <= 0) {
        throw new WebFetchError("本次研究未启用联网阅读，请基于 /workspace/in 中的已挂载资料完成分析。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }
      if (counters.webReads >= options.maxReads) {
        throw new WebFetchError(`网页阅读次数已达上限（${options.maxReads} 篇），请基于已读资料继续完成分析。`, {
          status: 429,
          code: "web_fetch_unavailable",
          retryable: false,
          url: cleanUrl,
        });
      }
      if (counters.readAttempts >= maxAttempts) {
        throw new WebFetchError(`网页抓取尝试次数已达上限（${maxAttempts} 次），请基于已读资料继续完成分析。`, {
          status: 429,
          code: "web_fetch_unavailable",
          retryable: false,
          url: cleanUrl,
        });
      }

      const attemptCounters: SdkWebCounters = { ...counters, readAttempts: counters.readAttempts + 1 };
      await options.saveCounters(attemptCounters);

      let page: WebFetchPage | null = null;
      let verifiedFinalUrl = "";
      let directError: unknown = null;

      if (directSource) {
        try {
          page = await directSource.fetch({ url: cleanUrl, format: request.format ?? "auto" }, callOptions);
          if (isEdgarUrl(page.finalUrl) || isExcludedHost(page.finalUrl)) {
            throw new WebFetchError("网页重定向到了受限域名，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_redirect",
              retryable: false,
              url: page.finalUrl,
            });
          }
          if (attemptCounters.rejectedUrls.includes(normalizeUrlKey(page.finalUrl || cleanUrl))) {
            throw new WebFetchError("网页重定向到了晚于研究截止时点的页面，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_redirect",
              retryable: false,
              url: page.finalUrl,
            });
          }
          // Treat empty or 4xx/5xx direct responses as fallback-eligible.
          if (page.status >= 400 || page.content.trim().length < 80) {
            directError = new WebFetchError(`Direct fetch returned status ${page.status} with insufficient body`, {
              status: page.status >= 400 ? page.status : 502,
              code: page.status >= 400 ? "web_fetch_http_error" : "web_fetch_blocked",
              retryable: true,
              url: page.finalUrl,
            });
            page = null;
          } else {
            verifiedFinalUrl = normalizeUrlKey(page.finalUrl || cleanUrl);
          }
        } catch (error) {
          if (error instanceof WebFetchError && !DIRECT_FALLBACK_CODES.has(error.code)) {
            throw error;
          }
          directError = error;
        }
      }

      if (!page) {
        try {
          const fallbackData = options.fallbackFetch
            ? await options.fallbackFetch(cleanUrl, callOptions?.signal)
            : await (async () => {
                const apiKey = resolveDeepSeekSearchKey(options.env);
                if (!apiKey) {
                  throw directError ?? new WebFetchError("DeepSeek Fetch API key 未配置。", {
                    status: 503,
                    code: "web_fetch_unavailable",
                    retryable: false,
                    url: cleanUrl,
                  });
                }
                const data = await createDeepSeekWebProvider(
                  options.env,
                  apiKey,
                  { kind: options.kind ?? "web-sdk", runId: options.runId, ticker: options.ticker },
                  callOptions?.signal,
                ).fetchContent({ url: cleanUrl, depth: "advanced" });
                return { url: data.url || cleanUrl, finalUrl: data.finalUrl, text: data.text };
              })();
          const checkTarget = fallbackData.finalUrl || fallbackData.url;
          if (isEdgarUrl(checkTarget) || isExcludedHost(checkTarget)) {
            throw new WebFetchError("目标网址指向受限域名，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_url",
              retryable: false,
              url: checkTarget,
            });
          }
          if (attemptCounters.rejectedUrls.includes(normalizeUrlKey(checkTarget))) {
            throw new WebFetchError("网页重定向到了晚于研究截止时点的页面，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_redirect",
              retryable: false,
              url: checkTarget,
            });
          }
          verifiedFinalUrl = fallbackData.finalUrl ? normalizeUrlKey(fallbackData.finalUrl) : "";
          page = toFallbackPage(cleanUrl, fallbackData);
        } catch (error) {
          if (error instanceof WebFetchError) throw error;
          throw new WebFetchError(error instanceof Error ? error.message : String(error), {
            status: 502,
            code: "web_fetch_unavailable",
            retryable: true,
            url: cleanUrl,
            cause: error,
          });
        }
      }

      const trimmedText = page.content.trim();
      const hitMeta = attemptCounters.hitMeta?.[urlKey];
      const displayUrl = verifiedFinalUrl || cleanUrl;
      const inheritedPublishedAt = hitMeta?.publishedAt && sameHost(cleanUrl, displayUrl) ? hitMeta.publishedAt : null;
      const extractedPublishedAt = extractPublishedAtFromPage(page, preserveTime);
      const publishedAt = inheritedPublishedAt ?? extractedPublishedAt;
      if (isPublishedAfterAsOf(publishedAt, options.asOf, options.strictSameDayWithoutTime)) {
        const rejected = new Set(attemptCounters.rejectedUrls);
        rejected.add(urlKey);
        if (verifiedFinalUrl) rejected.add(verifiedFinalUrl);
        await options.saveCounters({ ...attemptCounters, rejectedUrls: [...rejected].slice(-200) });
        throw new WebFetchError("该网页发布时间晚于本次研究数据截止时点，不可抓取或引用。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: displayUrl,
        });
      }
      const [contentDigest, urlDigest] = await Promise.all([sha256(trimmedText), sha256(cleanUrl)]);
      const r2Key = await archiveWebEvidence(options.env, contentDigest, trimmedText);
      const title = (page.title?.trim() || hitMeta?.title?.trim() || new URL(displayUrl).hostname).slice(0, 200);
      const stored: StoredSdkWebPage = {
        id: `w${urlDigest.slice(0, 16)}`,
        url: cleanUrl,
        finalUrl: verifiedFinalUrl,
        title,
        publishedAt,
        sha256: contentDigest,
        r2Key,
        text: trimmedText.slice(0, 60_000),
        createdAt: Date.now(),
      };
      const nextCounters: SdkWebCounters = { ...attemptCounters, webReads: attemptCounters.webReads + 1 };
      await options.onPageStored(stored, nextCounters);
      return page;
    },
  };
}

export function createResearchSdkWebTools(resolve: () => Promise<{ search: WebSearchSource; fetch: WebFetchSource }>): ToolRegistration[] {
  const lazySearch: WebSearchSource = {
    async search(request, callOptions) {
      const { search } = await resolve();
      return search.search(request, callOptions);
    },
  };
  const lazyFetch: WebFetchSource = {
    async fetch(request, callOptions) {
      const { fetch } = await resolve();
      return fetch.fetch(request, callOptions);
    },
  };
  return [
    webSearchTool({
      source: lazySearch,
      limit: 8,
      timeoutMs: 30_000,
      description: "通过 DeepSeek Search 搜索公开财经与公司资料（自动排除 SEC 域名并遵守研究数据截止时点）。搜索摘要仅作线索，需用 web_fetch 读取正文核实。",
    }),
    webFetchTool({
      source: lazyFetch,
      pageChars: 20_000,
      timeoutMs: 30_000,
      description: "读取公开网页正文（自动转 Markdown 并支持 offset 分页续读）。禁止用于 SEC 原始申报，申报请直接读取 /workspace/in/filing/ 与 /workspace/in/prior-filings/。",
    }),
  ];
}

export type UserChatSdkWebContext = {
  env: AnalysisEnv;
  userHash: string;
  conversationId: string;
};

export type UserChatSdkWebOptions = {
  getContext: () => UserChatSdkWebContext;
  directSource?: WebFetchSource;
  searchFn?: (input: { query: string; limit: number; signal?: AbortSignal }) => Promise<SearchData>;
  fallbackFetch?: (url: string, signal?: AbortSignal) => Promise<{ url: string; finalUrl?: string; text: string }>;
};

export function createUserChatSdkWebSearchSource(options: UserChatSdkWebOptions): WebSearchSource {
  return {
    async search(request, callOptions?: WebSearchCallOptions): Promise<WebSearchResponse> {
      const started = Date.now();
      const limit = Math.max(1, Math.min(8, request.limit ?? 6));
      const { env, userHash, conversationId } = options.getContext();
      try {
        const data = options.searchFn
          ? await options.searchFn({ query: request.query, limit, signal: callOptions?.signal })
          : await (async () => {
              const apiKey = resolveDeepSeekSearchKey(env);
              if (!apiKey) {
                throw new WebSearchError("DeepSeek official API key is not configured for web search.", {
                  status: 503,
                  code: "web_search_unauthorized",
                  retryable: false,
                });
              }
              return createDeepSeekWebProvider(
                env,
                apiKey,
                { kind: "user-chat", userHash, conversationId },
                callOptions?.signal,
              ).search({
                query: request.query,
                maxResults: limit,
                excludeDomains: [SEC_DOMAIN, ...EXCLUDED_HOSTS],
              });
            })();

        const items: WebSearchResponse["items"] = [];
        for (const hit of data.results) {
          if (isEdgarUrl(hit.url) || isExcludedHost(hit.url)) continue;
          const normalizedDate = normalizePublishedAt(hit.publishedAt, false);
          items.push({
            url: hit.url,
            title: hit.title,
            description: hit.snippet,
            ...(normalizedDate ? { lastModifiedDate: normalizedDate } : {}),
          });
        }
        return {
          items,
          metadata: {
            query: request.query,
            requestId: `uc_${conversationId}_${started}`,
            latencyMs: Math.max(0, Date.now() - started),
          },
        };
      } catch (error) {
        throw toSdkSearchError(error);
      }
    },
  };
}

export function createUserChatSdkWebFetchSource(options: UserChatSdkWebOptions): WebFetchSource {
  return {
    async fetch(request: WebFetchRequest, callOptions?: WebFetchCallOptions): Promise<WebFetchPage> {
      let cleanUrl: string;
      try {
        cleanUrl = normalizeUrlKey(publicUrl(request.url));
      } catch (error) {
        throw new WebFetchError(error instanceof Error ? error.message : "仅允许读取公开的 HTTPS/HTTP 网页。", {
          status: 400,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: request.url,
        });
      }
      if (isEdgarUrl(cleanUrl)) {
        throw new WebFetchError("SEC EDGAR 申报文件请使用 read_sec_filing 工具读取，禁止通过 web_fetch 抓取。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }
      if (isExcludedHost(cleanUrl)) {
        throw new WebFetchError("该域名不支持抓取。", {
          status: 403,
          code: "web_fetch_disallowed_url",
          retryable: false,
          url: cleanUrl,
        });
      }

      const { env, userHash, conversationId } = options.getContext();
      const directSource =
        options.directSource ??
        (env?.AI
          ? createDirectWebFetch({
              binding: env.AI as Parameters<typeof createDirectWebFetch>[0]["binding"],
              blockedHosts: BLOCKED_DIRECT_HOSTS,
              maxBytes: 5_000_000,
              maxRedirects: 5,
              userAgent: "SpontraAssistant/1.0",
            })
          : null);

      let page: WebFetchPage | null = null;
      let directError: unknown = null;

      if (directSource) {
        try {
          page = await directSource.fetch({ url: cleanUrl, format: request.format ?? "auto" }, callOptions);
          if (isEdgarUrl(page.finalUrl) || isExcludedHost(page.finalUrl)) {
            throw new WebFetchError("网页重定向到了受限域名，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_redirect",
              retryable: false,
              url: page.finalUrl,
            });
          }
          if (page.status >= 400 || page.content.trim().length < 80) {
            directError = new WebFetchError(`Direct fetch returned status ${page.status} with insufficient body`, {
              status: page.status >= 400 ? page.status : 502,
              code: page.status >= 400 ? "web_fetch_http_error" : "web_fetch_blocked",
              retryable: true,
              url: page.finalUrl,
            });
            page = null;
          }
        } catch (error) {
          if (error instanceof WebFetchError && !DIRECT_FALLBACK_CODES.has(error.code)) {
            throw error;
          }
          directError = error;
        }
      }

      if (!page) {
        try {
          const fallbackData = options.fallbackFetch
            ? await options.fallbackFetch(cleanUrl, callOptions?.signal)
            : await (async () => {
                const apiKey = resolveDeepSeekSearchKey(env);
                if (!apiKey) {
                  throw directError ?? new WebFetchError("DeepSeek official API key is not configured for web fetch.", {
                    status: 503,
                    code: "web_fetch_unavailable",
                    retryable: false,
                    url: cleanUrl,
                  });
                }
                const data = await createDeepSeekWebProvider(
                  env,
                  apiKey,
                  { kind: "user-chat", userHash, conversationId },
                  callOptions?.signal,
                ).fetchContent({ url: cleanUrl });
                return { url: data.url || cleanUrl, finalUrl: data.finalUrl, text: data.text };
              })();
          const checkTarget = fallbackData.finalUrl || fallbackData.url;
          if (isEdgarUrl(checkTarget) || isExcludedHost(checkTarget)) {
            throw new WebFetchError("目标网址指向受限域名，已拦截。", {
              status: 403,
              code: "web_fetch_disallowed_url",
              retryable: false,
              url: checkTarget,
            });
          }
          page = toFallbackPage(cleanUrl, fallbackData);
        } catch (error) {
          if (error instanceof WebFetchError) throw error;
          throw new WebFetchError(error instanceof Error ? error.message : String(error), {
            status: 502,
            code: "web_fetch_unavailable",
            retryable: true,
            url: cleanUrl,
            cause: error,
          });
        }
      }

      return page;
    },
  };
}

export function createUserChatSdkWebTools(options: UserChatSdkWebOptions): ToolRegistration[] {
  return [
    webSearchTool({
      source: createUserChatSdkWebSearchSource(options),
      limit: 8,
      timeoutMs: 30_000,
      description:
        "Search the live web via DeepSeek Search for real-time financial news, market moves, earnings commentary, macro releases, and industry developments. Never use for SEC EDGAR filings (use read_sec_filing instead).",
    }),
    webFetchTool({
      source: createUserChatSdkWebFetchSource(options),
      pageChars: 12_000,
      timeoutMs: 30_000,
      description:
        "Fetch full Markdown/text content of a public financial news or article URL (supports offset pagination for long pages). Never use for SEC EDGAR filings (use read_sec_filing instead).",
    }),
  ];
}
