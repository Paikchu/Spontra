import { boundedModelIO } from "../../../ai/model-io.ts";
import { createDeepSeekWebProvider } from "../../../ai/web-search/deepseek.ts";
import { stripInstructions } from "../../../ai/web-search/read-page.ts";
import { resolveDeepSeekSearchKey } from "../../../ai/web-search/research-search.ts";
import { type SearchHit, WebSearchError } from "../../../ai/web-search/types.ts";
import { publicUrl } from "../../../ai/web-search/validation.ts";
import type { AnalysisEnv } from "../../../operations.ts";

type Domain = { host: string; path_prefix: string };
type Company = Domain & { company_name: string };
export type NewsOfficial = {
  kind: "company" | "regulator"; title: string; url: string; publishedAt: string; text: string;
};

// Exact publishers and document sections only. Public comments, forums and other tenants are excluded.
const REGULATORS: Domain[] = [
  { host: "www.justice.gov", path_prefix: "/opa/pr/" },
  { host: "www.ftc.gov", path_prefix: "/news-events/news/press-releases/" },
  { host: "www.fda.gov", path_prefix: "/news-events/press-announcements/" },
  { host: "www.fcc.gov", path_prefix: "/document/" },
  { host: "www.cpuc.ca.gov", path_prefix: "/news-and-updates/all-news/" },
  { host: "www.bis.gov", path_prefix: "/press-release/" },
  { host: "www.commerce.gov", path_prefix: "/news/press-releases/" },
  { host: "www.faa.gov", path_prefix: "/newsroom/" },
  { host: "www.federalreserve.gov", path_prefix: "/newsevents/pressreleases/" },
  { host: "home.treasury.gov", path_prefix: "/news/press-releases/" },
  { host: "www.whitehouse.gov", path_prefix: "/presidential-actions/" },
  { host: "www.whitehouse.gov", path_prefix: "/briefings-statements/" },
  { host: "www.cpsc.gov", path_prefix: "/Recalls/" },
];
const WINDOW_MS = 7 * 24 * 3_600_000;
const MAX_TEXT = 3500;

function validDomain(row: Company): boolean {
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(row.host) || !/^\/(?:[\w.-]+\/)*$/.test(row.path_prefix)) return false;
  try {
    const address = `https://${row.host}${row.path_prefix}`;
    return publicUrl(address) === address;
  } catch { return false; }
}

function pathDay(url: URL) {
  return url.pathname.match(/(?:^|[-/])(\d{4}[-/]\d{2}[-/]\d{2})(?=[./-]|$)/)?.[1].replaceAll("/", "-");
}

function matchesIndex(day: string, indexed: string, now: number) {
  const at = Date.parse(day);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day &&
    at <= now && at >= now - WINDOW_MS && Math.abs(at - Date.parse(indexed.slice(0, 10))) <= 86_400_000;
}

// A recently indexed page need not be a recent announcement. Accept a publisher's
// dateline or dated permalink, never the search timestamp alone.
function publicationDay(markdown: string, url: URL, indexed: string, now: number) {
  const header = markdown.slice(0, 1800).replace(/\]\([^\n)]*\)/g, "]").replace(/[*_#]/g, "");
  const month = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
  const english = new RegExp(`\\b(?:(?:${month})\\.? +([0-9]{1,2}),? +[0-9]{4}|([0-9]{1,2}) +(?:${month})\\.? +[0-9]{4})\\b`, "i");
  const permalink = pathDay(url);
  for (const line of header.split("\n").slice(0, 30)) {
    const iso = /\b\d{4}-\d{2}-\d{2}(?=T|\b)/.exec(line);
    const match = iso ?? english.exec(line);
    if (!match) continue;
    const before = line.slice(0, match.index).trim();
    if (/\b(?:updated|modified|revised)\b/i.test(before)) continue;
    const dateline = /^(?:[A-Z][A-Z .,'-]{2,}|[A-Z][A-Za-z .,'-]{1,40},)$/.test(before);
    if (before && !dateline && !/^by\b|(?:published(?: on)?|release date|for immediate release|issued|posted|[—–|:•-])$/i.test(before)) continue;
    const at = Date.parse(iso ? iso[0] : match[0].replace(".", "") + " UTC");
    if (!Number.isFinite(at)) return null;
    const day = new Date(at).toISOString().slice(0, 10);
    if (iso ? day !== iso[0] : Number(day.slice(-2)) !== Number(match[1] ?? match[2])) return null;
    return (!permalink || permalink === day) && matchesIndex(day, indexed, now) ? day : null;
  }
  return permalink && matchesIndex(permalink, indexed, now) ? permalink : null;
}

function eligible(hit: SearchHit, domains: Domain[], now: number) {
  const published = Date.parse(hit.publishedAt ?? "");
  if (!Number.isFinite(published) || published > now || published < now - WINDOW_MS || !hit.title.trim()) return false;
  const url = new URL(hit.url);
  const dated = pathDay(url);
  if (dated && !matchesIndex(dated, hit.publishedAt!, now)) return false;
  if (url.search || url.pathname.includes("%") || url.pathname.includes("//") ||
    /\/(?:redirect|goto|out|share|reprints?|syndication|forums?|comments?|community|search)(?:[./-]|$)/i.test(url.pathname) ||
    /\/(?:index\.(?:html?|php)|updates|news|newsroom|press-releases)\/?$/i.test(url.pathname)) return false;
  return domains.some(row => url.hostname === row.host && url.pathname.startsWith(row.path_prefix) &&
    url.pathname.slice(row.path_prefix.length).replaceAll("/", "").length > 0);
}

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const mentions = (text: string, term: string) => ` ${text} `.includes(` ${term} `);

function evidenceText(markdown: string, names: string[], topics: string[], ticker: string) {
  const page = markdown.slice(0, 120_000);
  if (/(?:access denied|verify you are human|enable javascript and cookies|reprinted (?:by|from|with)|originally published (?:by|on|in))/i.test(page.slice(0, 1500))) return "";
  const symbol = new RegExp(`\\b(?:NASDAQ|NYSE|Ticker|Symbol)\\s*[:\\-]?\\s*${ticker.replaceAll(".", "\\.")}\\b`, "i");
  // A quote must come from a single contiguous passage. A discarded instruction
  // creates a hard boundary, so unrelated sections cannot be spliced together.
  const blocks = page.split("\n").map(line => stripInstructions(line) === line ? line : "\0").join("\n").split("\0");
  let best = "";
  let bestScore = 0;
  for (const block of blocks) {
    for (let start = 0; start < block.length; start += MAX_TEXT / 2) {
      const text = block.slice(start, start + MAX_TEXT).trim();
      if (text.length < 100) continue;
      const normalized = normalize(text.replace(/https?:\/\/\S+/g, ""));
      const score = topics.filter(word => mentions(normalized, word)).length;
      if (score <= bestScore || score < Math.min(2, topics.length)) continue;
      if (!names.some(name => mentions(normalized, name)) && !symbol.test(text)) continue;
      best = text;
      bestScore = score;
      if (score === topics.length) return best;
    }
  }
  return best;
}

export async function newsOfficial(
  env: AnalysisEnv, ticker: string, terms: string[], now: number, runId: string, fetcher: typeof fetch,
): Promise<NewsOfficial[]> {
  const signal = AbortSignal.timeout(17_000);
  const apiKey = resolveDeepSeekSearchKey(env);
  if (!env.DB || !apiKey) throw new Error("official_news_not_configured");
  if (!/^[A-Z0-9.-]{1,16}$/.test(ticker) || !Number.isFinite(now)) return [];
  const rows = await boundedModelIO(env.DB.prepare(
    "SELECT company_name, host, path_prefix FROM portfolio_news_domains WHERE ticker = ? ORDER BY host, path_prefix LIMIT 8",
  ).bind(ticker).all<Company>(), "news-domains", 1500);
  const companies = rows.results.filter(validDomain);
  const names = [...new Set(companies.flatMap(row => row.company_name.split("|").map(normalize)).filter(name => name && name.length <= 60))];
  const words = [...new Set(terms.filter(t => /^[a-z0-9][a-z0-9 -]{1,39}$/i.test(t)).map(normalize))];
  const topics = words.filter(term => term !== normalize(ticker) && !names.includes(term) &&
    !/^(?:company|statement|press|release|says|shares?|market|news|stock|official|report|reports)$/.test(term)).slice(0, 6);
  if (!topics.length) return [];
  const alias = names.find(name => words.includes(name)) ?? names[0] ?? ticker;
  const provider = createDeepSeekWebProvider(env, apiKey, { kind: "portfolio-news", ticker, runId }, signal,
    (input, init) => fetcher(input, { ...init, redirect: "manual" }));

  async function read(kind: NewsOfficial["kind"]): Promise<NewsOfficial | null> {
    const isCompany = kind === "company";
    if (isCompany && !names.length) return null;
    const primary = companies.filter(row => normalize(row.company_name.split("|")[0]) === alias);
    const hosts = [...new Set([...primary, ...companies].map(row => row.host))].slice(0, 2);
    const domains = isCompany ? companies : REGULATORS;
    const { results } = await provider.search({
      query: [isCompany ? "" : "site:gov", alias, ...topics].join(" ").trim(),
      includeDomains: isCompany && hosts.join("").length < 50 ? hosts : undefined,
      startDate: new Date(now - WINDOW_MS).toISOString().slice(0, 10), maxResults: 12,
    });
    // At most two HEAD probes, but only one billable document fetch per route.
    const candidates = results.filter(hit => eligible(hit, domains, now)).slice(0, 2);
    let failed = false;
    for (const hit of candidates) {
      const title = stripInstructions(hit.title).replace(/\s+/g, " ").trim().slice(0, 240);
      if (!hit.publishedAt || !title || /https?:|www\.|[<>]|\]\(/i.test(title)) continue;
      try {
        const head = await fetcher(hit.url, {
          method: "HEAD", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
        });
        await head.body?.cancel();
        if (head.status === 429 || head.status >= 500) failed = true;
        if (!head.ok || head.redirected || (head.url && head.url !== hit.url) || head.headers.has("location")) continue;
      } catch {
        failed = true;
        continue;
      }
      try {
        const page = await provider.fetchContent({ url: hit.url }, true);
        const publishedAt = publicationDay(page.text, new URL(hit.url), hit.publishedAt, now);
        if (!publishedAt) return null;
        const text = evidenceText(page.text, names, topics, ticker);
        return text ? { kind, title, url: hit.url, publishedAt, text } : null;
      } catch (error) {
        if (error instanceof WebSearchError && error.code === "invalid_request") return null;
        throw error;
      }
    }
    if (failed) throw new Error("official_publisher_unavailable");
    return null;
  }

  const outputs = await Promise.allSettled([
    boundedModelIO(read("company"), "news-company", 18_000),
    boundedModelIO(read("regulator"), "news-regulator", 18_000),
  ]);
  const evidence = outputs.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
  if (!evidence.length && outputs.some(result => result.status === "rejected")) throw new Error("official_news_unavailable");
  return evidence;
}
