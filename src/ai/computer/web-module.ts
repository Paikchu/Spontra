import type { WorkspaceModuleFunctions } from "@cloudflare/computer";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { isEdgarUrl } from "../web-search/validation.ts";
import { sha256 } from "../../lib/sha256.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { resolveProviders } from "../providers/index.ts";
import { DeepSeekWebProvider } from "../web-search/deepseek.ts";
import { EXCLUDED_HOSTS, hostOf, stripInstructions, WEB_SCOPE } from "../web-search/read-page.ts";
import { researchSearch, researchSearchConfigured } from "../web-search/research-search.ts";
import type { WorkspaceWebHit, WorkspaceWebPolicy, WorkspaceWebState } from "./contract.ts";

const PAGE_CACHE_MS = 24 * 60 * 60_000;
const MAX_RETURN_CHARS = 30_000;

// Concurrent host calls share a state. Reservations must not leak into persisted usage snapshots.
const inFlight = new WeakMap<WorkspaceWebState, WorkspaceWebState["used"]>();
function pendingFor(state: WorkspaceWebState) {
  let pending = inFlight.get(state);
  if (!pending) {
    pending = { searches: 0, webReads: 0 };
    inFlight.set(state, pending);
  }
  return pending;
}

export function emptyWorkspaceWebState(): WorkspaceWebState {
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

export const isSecHost = isEdgarUrl;

function isExcludedHost(url: string): boolean {
  const host = hostOf(url).toLowerCase();
  return EXCLUDED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

function isAllowedDomain(url: string, allowed?: readonly string[]): boolean {
  if (!allowed || !allowed.length) return true;
  const host = hostOf(url).toLowerCase();
  return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function wrapUntrusted(source: string, text: string): string {
  const safeSource = source.replace(/"/g, "&quot;");
  const safeText = text.replace(/<\/untrusted>/gi, "<\\/untrusted>");
  return `<untrusted source="${safeSource}">\n${safeText}\n</untrusted>`;
}

function validPublishedDate(value: string | null | undefined, preserveTime?: boolean): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const instant = new Date(parsed).toISOString();
  return preserveTime && /T\d\d:\d\d/i.test(value) ? instant : instant.slice(0, 10);
}

function isAfterCutoff(publishedAt: string | null, asOf?: string): boolean {
  if (!publishedAt || !asOf) return false;
  const cutoffMs = Date.parse(asOf.includes("T") ? asOf : `${asOf.slice(0, 10)}T23:59:59.999Z`);
  const pubMs = Date.parse(publishedAt.includes("T") ? publishedAt : `${publishedAt.slice(0, 10)}T00:00:00.000Z`);
  return Number.isFinite(cutoffMs) && Number.isFinite(pubMs) && pubMs > cutoffMs;
}

type PageRead = { text: string; publishedAt?: string | null; finalUrl?: string };

export type WorkspaceWebDeps = {
  searchProvider?: (query: string, excludeDomains: string[]) => Promise<Array<{ title: string; url: string; snippet: string; publishedAt?: string | null }>>;
  fetchPage?: (url: string) => Promise<PageRead>;
};

async function defaultSearch(
  env: AnalysisEnv,
  policy: WorkspaceWebPolicy,
  query: string,
  excludeDomains: string[],
): Promise<Array<{ title: string; url: string; snippet: string; publishedAt?: string | null }>> {
  const deepseekKey =
    env.DEEPSEEK_API_KEY ||
    resolveProviders(env).providers.find((p) => p.protocol === "deepseek" && p.hasKey)?.apiKey;
  if (env.DB && deepseekKey) {
    const resolvedEnv = env.DEEPSEEK_API_KEY ? env : { ...env, DEEPSEEK_API_KEY: deepseekKey };
    const client = researchSearch(resolvedEnv, { runId: policy.operationId, kind: "sandbox-web-search" });
    const res = await client.search(
      { query, maxResults: 8, excludeDomains },
      policy.cache ?? { scope: policy.ticker ? `sandbox:${policy.ticker}` : `sandbox:${policy.operationId}`, maxAgeMs: PAGE_CACHE_MS },
    );
    return res.data.results;
  }
  if (deepseekKey) {
    const provider = new DeepSeekWebProvider({ apiKey: deepseekKey });
    const res = await provider.search({ query, maxResults: 8, excludeDomains });
    return res.results;
  }
  throw new Error("web search is not configured");
}

async function defaultFetchPage(env: AnalysisEnv, policy: WorkspaceWebPolicy, url: string): Promise<PageRead> {
  if (!researchSearchConfigured(env)) {
    throw new Error("web reading is not configured");
  }
  const client = researchSearch(env, { runId: policy.operationId, kind: "sandbox-web-read" });
  const scope = policy.ticker
    ? { ...WEB_SCOPE(policy.ticker), maxAgeMs: PAGE_CACHE_MS }
    : { scope: `sandbox:${policy.operationId}`, maxAgeMs: PAGE_CACHE_MS };
  const res = await client.fetchContent({ url, depth: "advanced" }, policy.cache ?? scope);
  return { text: res.data.text, finalUrl: res.data.finalUrl, publishedAt: null };
}

export async function executeWebSearch(
  env: AnalysisEnv,
  policy: WorkspaceWebPolicy,
  state: WorkspaceWebState,
  rawQuery: string,
  deps: WorkspaceWebDeps = {},
): Promise<{
  query: string;
  remainingSearches: number;
  remainingWebReads: number;
  hits: WorkspaceWebHit[];
}> {
  const pending = pendingFor(state);
  if (state.used.searches + pending.searches >= policy.maxSearches) {
    throw new Error("web search allowance exhausted");
  }
  const query = rawQuery.trim();
  if (!query) throw new Error("missing search query");

  const excludeDomains = [SEC_DOMAIN, ...EXCLUDED_HOSTS];
  let rawHits;
  pending.searches++;
  try {
    rawHits = await (deps.searchProvider
      ? deps.searchProvider(query, excludeDomains)
      : defaultSearch(env, policy, query, excludeDomains));
  } finally {
    pending.searches--;
  }
  state.used.searches += 1;

  const accepted: WorkspaceWebHit[] = [];
  for (const raw of rawHits) {
    if (!isHttpsUrl(raw.url) || isSecHost(raw.url) || isExcludedHost(raw.url)) continue;
    if (!isAllowedDomain(raw.url, policy.allowedDomains)) continue;
    const publishedAt = validPublishedDate(raw.publishedAt, policy.preservePublishedTime);
    if (isAfterCutoff(publishedAt, policy.asOf)) continue;
    let existing = state.hits.find((h) => h.url === raw.url);
    if (!existing) {
      existing = {
        id: `h${state.hits.length + 1}`,
        url: raw.url,
        title: String(raw.title ?? "").slice(0, 200),
        snippet: wrapUntrusted(hostOf(raw.url), stripInstructions(String(raw.snippet ?? "").replace(/\s+/g, " ").slice(0, 400))),
        publishedAt,
      };
      state.hits.push(existing);
    }
    accepted.push(existing);
    if (accepted.length >= 8) break;
  }

  return {
    query,
    remainingSearches: Math.max(0, policy.maxSearches - state.used.searches - pending.searches),
    remainingWebReads: Math.max(0, policy.maxWebReads - state.used.webReads - pending.webReads),
    hits: accepted,
  };
}

function checkReadUrl(url: string, policy: WorkspaceWebPolicy) {
  if (!isHttpsUrl(url)) throw new Error("valid https url or hit id required");
  if (isSecHost(url)) {
    throw new Error("SEC archive access via web proxy is forbidden; read primary materials from /workspace/in/filing/");
  }
  if (isExcludedHost(url)) throw new Error(`host ${hostOf(url)} is excluded by policy`);
  if (!isAllowedDomain(url, policy.allowedDomains)) throw new Error(`host ${hostOf(url)} is outside allowedDomains`);
}

export async function executeWebRead(
  env: AnalysisEnv,
  policy: WorkspaceWebPolicy,
  state: WorkspaceWebState,
  hitOrUrl: string,
  deps: WorkspaceWebDeps = {},
): Promise<{
  id: string;
  url: string;
  finalUrl?: string;
  title: string;
  publishedAt: string | null;
  sha256: string;
  r2Key?: string;
  reused?: boolean;
  remainingWebReads?: number;
  text: string;
}> {
  const trimmed = hitOrUrl.trim();
  if (!trimmed) throw new Error("valid https url or hit id required");

  let targetUrl = trimmed;
  let hitTitle = "";
  let hitPublishedAt: string | null = null;
  if (/^h\d+$/i.test(trimmed)) {
    const found = state.hits.find((h) => h.id === trimmed.toLowerCase());
    if (!found) throw new Error(`unknown hit id "${trimmed}"`);
    targetUrl = found.url;
    hitTitle = found.title;
    hitPublishedAt = found.publishedAt;
  }

  checkReadUrl(targetUrl, policy);
  if (isAfterCutoff(hitPublishedAt, policy.asOf)) {
    throw new Error(`source publishedAt ${hitPublishedAt} exceeds asOf ${policy.asOf}`);
  }

  // Keep the requested link as a lookup key so a redirected hit costs one read.
  const cached = Object.values(state.fetched).find((item) => item.url === targetUrl || item.requestedUrl === targetUrl);
  if (cached) {
    checkReadUrl(cached.url, policy);
    return {
      ...cached,
      reused: true,
      text: wrapUntrusted(hostOf(cached.url), cached.text.slice(0, MAX_RETURN_CHARS)),
    };
  }

  const pending = pendingFor(state);
  if (state.used.webReads + pending.webReads >= policy.maxWebReads) {
    throw new Error("web read allowance exhausted");
  }

  let record;
  pending.webReads++;
  try {
    const fetched = await (deps.fetchPage
      ? deps.fetchPage(targetUrl)
      : defaultFetchPage(env, policy, targetUrl));
    const sourceUrl = fetched.finalUrl ?? targetUrl;
    checkReadUrl(sourceUrl, policy);
    const sameHost = new URL(sourceUrl).hostname === new URL(targetUrl).hostname;
    const resolvedPublishedAt = validPublishedDate(fetched.publishedAt, policy.preservePublishedTime) ?? (sameHost ? hitPublishedAt : null);
    if (isAfterCutoff(resolvedPublishedAt, policy.asOf)) {
      throw new Error(`source publishedAt ${resolvedPublishedAt} exceeds asOf ${policy.asOf}`);
    }
    const cleanText = stripInstructions(fetched.text ?? "").trim();
    if (!cleanText) {
      throw new Error(`${hostOf(sourceUrl)} returned no readable content`);
    }
    const digest = await sha256(cleanText);
    // Distinct URLs can serve identical content. Keep both citations while sharing the R2 object.
    const id = `w${(await sha256(targetUrl)).slice(0, 16)}`;
    const r2Key = `public-research/evidence/${digest}.txt`;
    if (env.SEC_FILINGS) {
      await env.SEC_FILINGS.put(r2Key, cleanText, {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
        onlyIf: { etagDoesNotMatch: "*" },
      }).catch(() => undefined);
    }
    record = {
      id,
      url: sourceUrl,
      ...(fetched.finalUrl ? { finalUrl: fetched.finalUrl } : {}),
      ...(sourceUrl === targetUrl ? {} : { requestedUrl: targetUrl }),
      title: (sameHost && hitTitle) || hostOf(sourceUrl),
      publishedAt: resolvedPublishedAt,
      text: cleanText.slice(0, MAX_RETURN_CHARS),
      sha256: digest,
      r2Key,
    };
    state.fetched[id] = record;
    state.used.webReads++;
  } finally {
    pending.webReads--;
  }

  return {
    ...record,
    remainingWebReads: Math.max(0, policy.maxWebReads - state.used.webReads - pending.webReads),
    text: wrapUntrusted(hostOf(record.url), record.text),
  };
}

export function createWebHostModule(
  env: AnalysisEnv,
  policy: WorkspaceWebPolicy,
  state: WorkspaceWebState,
  deps: WorkspaceWebDeps = {},
): WorkspaceModuleFunctions {
  return {
    search: async ([rawQuery]) => {
      if (typeof rawQuery !== "string") throw new Error("codemode:web.search(query) expects a string query");
      return executeWebSearch(env, policy, state, rawQuery, deps);
    },
    read: async ([rawTarget]) => {
      if (typeof rawTarget !== "string") throw new Error("codemode:web.read(hitOrUrl) expects a hit id or https URL string");
      return executeWebRead(env, policy, state, rawTarget, deps);
    },
  };
}
