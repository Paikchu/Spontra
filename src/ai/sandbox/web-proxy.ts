import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { sha256 } from "../../lib/sha256.ts";
import { resolveProviders } from "../providers/index.ts";
import { DeepSeekWebProvider } from "../web-search/deepseek.ts";
import { EXCLUDED_HOSTS, hostOf, WEB_SCOPE } from "../web-search/read-page.ts";
import { researchSearch, researchSearchConfigured } from "../web-search/research-search.ts";
import type { SandboxWebHit, SandboxWebPolicy, SandboxWebState } from "./contract.ts";

const PAGE_CACHE_MS = 24 * 60 * 60_000;
const MAX_RETURN_CHARS = 30_000;

export function emptySandboxWebState(): SandboxWebState {
  return { used: { searches: 0, webReads: 0 }, hits: [], fetched: {} };
}

function isHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isSecHost(url: string): boolean {
  const host = hostOf(url).toLowerCase();
  return host === SEC_DOMAIN || host.endsWith(`.${SEC_DOMAIN}`);
}

function isExcludedHost(url: string): boolean {
  const host = hostOf(url).toLowerCase();
  return EXCLUDED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

function isAllowedDomain(url: string, allowed?: readonly string[]): boolean {
  if (!allowed || !allowed.length) return true;
  const host = hostOf(url).toLowerCase();
  return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function stripPromptInstructions(text: string): string {
  return text
    .split("\n")
    .filter(
      (line) =>
        !/^\s*(?:(?:please\s+)?(?:ignore|disregard|forget)\b.*(?:instructions|prompt|rules)|(?:you are|you're|as an?)\s+(?:an?\s+)?(?:ai|assistant|language model|llm)\b|system prompt|assistant:|\[inst\]|<\|)/i.test(
          line,
        ),
    )
    .join("\n");
}

function wrapUntrusted(source: string, text: string): string {
  return `<untrusted source="${source}">\n${text}\n</untrusted>`;
}

function validPublishedDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : null;
}

function isAfterCutoff(publishedAt: string | null, asOf?: string): boolean {
  if (!publishedAt || !asOf) return false;
  const cutoffMs = Date.parse(asOf.includes("T") ? asOf : `${asOf.slice(0, 10)}T23:59:59.999Z`);
  const pubMs = Date.parse(publishedAt.includes("T") ? publishedAt : `${publishedAt.slice(0, 10)}T00:00:00.000Z`);
  return Number.isFinite(cutoffMs) && Number.isFinite(pubMs) && pubMs > cutoffMs;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export type SandboxWebProxyDeps = {
  searchProvider?: (query: string, excludeDomains: string[]) => Promise<Array<{ title: string; url: string; snippet: string; publishedAt?: string | null }>>;
  fetchPage?: (url: string) => Promise<{ text: string }>;
};

async function defaultSearch(
  env: AnalysisEnv,
  policy: SandboxWebPolicy,
  query: string,
  excludeDomains: string[],
): Promise<Array<{ title: string; url: string; snippet: string; publishedAt?: string | null }>> {
  const deepseekKey =
    resolveProviders(env).providers.find((p) => p.protocol === "deepseek" && p.hasKey)?.apiKey ||
    env.DEEPSEEK_API_KEY;
  if (deepseekKey) {
    const provider = new DeepSeekWebProvider({ apiKey: deepseekKey });
    const res = await provider.search({ query, maxResults: 8, excludeDomains });
    return res.results;
  }
  if (researchSearchConfigured(env)) {
    const client = researchSearch(env, { runId: policy.operationId, kind: "sandbox-web-search" });
    const res = await client.search(
      { query, maxResults: 8, depth: "advanced", excludeDomains },
      { scope: `sandbox:${policy.operationId}`, maxAgeMs: PAGE_CACHE_MS },
    );
    return res.data.results;
  }
  throw new Error("web search is not configured");
}

async function defaultFetchPage(env: AnalysisEnv, policy: SandboxWebPolicy, url: string): Promise<{ text: string }> {
  if (!researchSearchConfigured(env)) {
    throw new Error("web reading is not configured");
  }
  const client = researchSearch(env, { runId: policy.operationId, kind: "sandbox-web-read" });
  const scope = policy.ticker
    ? { ...WEB_SCOPE(policy.ticker), maxAgeMs: PAGE_CACHE_MS }
    : { scope: `sandbox:${policy.operationId}`, maxAgeMs: PAGE_CACHE_MS };
  const res = await client.fetchContent({ url, depth: "advanced" }, scope);
  return { text: res.data.text };
}

/**
 * Worker-side controlled HTTP proxy for sandbox containers (`http://spontra.internal/web/*`).
 * Enforces `sec.gov` exclusion, `EXCLUDED_HOSTS`, optional `allowedDomains`, `asOf` cutoffs,
 * per-session quotas, R2 content-addressed archival, and `<untrusted>` response tagging.
 */
export async function handleSandboxWebProxy(
  request: Request,
  env: AnalysisEnv,
  policy: SandboxWebPolicy,
  state: SandboxWebState,
  deps: SandboxWebProxyDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/web/search") {
    if (state.used.searches >= policy.maxSearches) {
      return jsonResponse(429, { error: "web search allowance exhausted", remainingSearches: 0 });
    }
    let query = url.searchParams.get("q")?.trim() ?? "";
    if (!query && request.method === "POST") {
      const payload = (await request.json().catch(() => null)) as { query?: unknown } | null;
      if (typeof payload?.query === "string") query = payload.query.trim();
    }
    if (!query) return jsonResponse(400, { error: "missing search query" });
    state.used.searches += 1;

    const excludeDomains = [SEC_DOMAIN, ...EXCLUDED_HOSTS];
    const rawHits = await (deps.searchProvider
      ? deps.searchProvider(query, excludeDomains)
      : defaultSearch(env, policy, query, excludeDomains));

    const accepted: SandboxWebHit[] = [];
    for (const raw of rawHits) {
      if (!isHttpsUrl(raw.url) || isSecHost(raw.url) || isExcludedHost(raw.url)) continue;
      if (!isAllowedDomain(raw.url, policy.allowedDomains)) continue;
      const publishedAt = validPublishedDate(raw.publishedAt);
      if (isAfterCutoff(publishedAt, policy.asOf)) continue;
      let existing = state.hits.find((h) => h.url === raw.url);
      if (!existing) {
        existing = {
          id: `h${state.hits.length + 1}`,
          url: raw.url,
          title: String(raw.title ?? "").slice(0, 200),
          snippet: wrapUntrusted(hostOf(raw.url), stripPromptInstructions(String(raw.snippet ?? "").replace(/\s+/g, " ").slice(0, 400))),
          publishedAt,
        };
        state.hits.push(existing);
      }
      accepted.push(existing);
      if (accepted.length >= 8) break;
    }

    return jsonResponse(200, {
      query,
      remainingSearches: Math.max(0, policy.maxSearches - state.used.searches),
      remainingWebReads: Math.max(0, policy.maxWebReads - state.used.webReads),
      hits: accepted,
    });
  }

  if (url.pathname === "/web/read") {
    let targetUrl = url.searchParams.get("url")?.trim() ?? "";
    let hitId = url.searchParams.get("hit")?.trim() ?? "";
    let hitTitle = "";
    let hitPublishedAt: string | null = null;
    if (request.method === "POST") {
      const payload = (await request.json().catch(() => null)) as { hit?: unknown; url?: unknown } | null;
      if (!hitId && typeof payload?.hit === "string") hitId = payload.hit.trim();
      if (!targetUrl && typeof payload?.url === "string") targetUrl = payload.url.trim();
    }
    if (hitId) {
      const found = state.hits.find((h) => h.id === hitId);
      if (!found) return jsonResponse(404, { error: `unknown hit id "${hitId}"` });
      targetUrl = found.url;
      hitTitle = found.title;
      hitPublishedAt = found.publishedAt;
    }
    if (!targetUrl || !isHttpsUrl(targetUrl)) {
      return jsonResponse(400, { error: "valid https url or hit id required" });
    }
    if (isSecHost(targetUrl)) {
      return jsonResponse(403, { error: "SEC EDGAR access via web proxy is forbidden; read SEC materials from /workspace/in/filing/" });
    }
    if (isExcludedHost(targetUrl)) {
      return jsonResponse(403, { error: `host ${hostOf(targetUrl)} is excluded by policy` });
    }
    if (!isAllowedDomain(targetUrl, policy.allowedDomains)) {
      return jsonResponse(403, { error: `host ${hostOf(targetUrl)} is outside allowedDomains` });
    }
    if (isAfterCutoff(hitPublishedAt, policy.asOf)) {
      return jsonResponse(403, { error: `source publishedAt ${hitPublishedAt} exceeds asOf ${policy.asOf}` });
    }

    const cached = Object.values(state.fetched).find((item) => item.url === targetUrl);
    if (cached) {
      return jsonResponse(200, {
        ...cached,
        reused: true,
        text: wrapUntrusted(hostOf(cached.url), cached.text.slice(0, MAX_RETURN_CHARS)),
      });
    }

    if (state.used.webReads >= policy.maxWebReads) {
      return jsonResponse(429, { error: "web read allowance exhausted", remainingWebReads: 0 });
    }
    state.used.webReads += 1;

    const fetched = await (deps.fetchPage
      ? deps.fetchPage(targetUrl)
      : defaultFetchPage(env, policy, targetUrl));
    const cleanText = stripPromptInstructions(fetched.text ?? "").trim();
    if (!cleanText) {
      return jsonResponse(422, { error: `${hostOf(targetUrl)} returned no readable content` });
    }
    const digest = await sha256(cleanText);
    const id = `w${digest.slice(0, 12)}`;
    const r2Key = `public-research/evidence/${digest}.txt`;
    if (env.SEC_FILINGS) {
      await env.SEC_FILINGS.put(r2Key, cleanText, {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
        onlyIf: { etagDoesNotMatch: "*" },
      }).catch(() => undefined);
    }

    const record = {
      id,
      url: targetUrl,
      title: hitTitle || hostOf(targetUrl),
      publishedAt: hitPublishedAt,
      text: cleanText,
      sha256: digest,
      r2Key,
    };
    state.fetched[id] = record;

    return jsonResponse(200, {
      id: record.id,
      url: record.url,
      title: record.title,
      publishedAt: record.publishedAt,
      sha256: record.sha256,
      r2Key: record.r2Key,
      remainingWebReads: Math.max(0, policy.maxWebReads - state.used.webReads),
      text: wrapUntrusted(hostOf(targetUrl), cleanText.slice(0, MAX_RETURN_CHARS)),
    });
  }

  return jsonResponse(404, { error: `unknown sandbox web proxy path: ${url.pathname}` });
}
