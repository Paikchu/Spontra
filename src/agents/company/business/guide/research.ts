import type { StudyPlan } from "./study.ts";
import { EXCLUDED_HOSTS, hostOf, readWebPage } from "../../../../ai/web-search/read-page.ts";
import { researchSearch } from "../../../../ai/web-search/research-search.ts";
import { publicUrl } from "../../../../ai/web-search/validation.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import type { TraceToolCall } from "../../../../ai/runs/article-trace-contract.ts";
import { sellsSoftware, type GuideFacts, type Evidence } from "./facts.ts";
import { issuerNames } from "../disclosures.ts";
import { excerpt } from "../../../../lib/text-excerpt.ts";

const GUIDE_EXCLUDED_HOSTS = [
  ...EXCLUDED_HOSTS,
  "gminsights.com",
  "grandviewresearch.com",
  "mordorintelligence.com",
  "fortunebusinessinsights.com",
  "marketsandmarkets.com",
  "precedenceresearch.com",
  "ainvest.com",
  "getmidas.com",
  "mitrade.com",
  "autoedgeview.com",
  "scandiweb.com",
  "marketbeat.com",
  "insidermonkey.com",
  "defenseworld.net",
  "tipranks.com",
  "zacks.com",
  "benzinga.com",
  "gurufocus.com",
  "simplywall.st",
];
const OPEN_TIER1_HOSTS = new Set([
  "reuters.com",
  "cnbc.com",
  "semianalysis.com",
  "thirdbridge.com",
  "quartr.com",
  "emarketer.com",
  "digiday.com",
  "synergyresearch.com",
  "gartner.com",
  "idc.com",
  "prnewswire.com",
  "businesswire.com",
  "g2.com",
  "trustpilot.com",
  "consumerreports.org",
]);

const HARD_PAYWALL_HOSTS = [
  "bloomberg.com",
  "ft.com",
  "wsj.com",
  "barrons.com",
  "theinformation.com",
  "economist.com",
] as const;

export const MIN_PAYWALL_EXCERPT_CHARS = 600;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isHardPaywallHost(host: string): boolean {
  return HARD_PAYWALL_HOSTS.some(d => hostMatches(host, d));
}

/** Detects web excerpts dominated by unsupported non-English scripts (e.g. Hindi, Arabic, Cyrillic, Thai, Kana, Hangul) that LLMs tend to translate instead of quoting verbatim. */
export function isUnsupportedForeignScript(text: string): boolean {
  const nonSpace = text.replace(/\s+/g, "").length;
  if (nonSpace === 0) return false;
  const foreignMatches = text.match(/[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\uAC00-\uD7AF]/g);
  const foreignCount = foreignMatches ? foreignMatches.length : 0;
  return foreignCount >= 30 && foreignCount / nonSpace > 0.15;
}

/** Scores search hits so open high-signal research & official IR pages outrank hard paywalls and localized foreign-language pages. */
export function scoreWebCandidate(url: string, baseScore: number | null | undefined): number {
  const host = hostOf(url);
  const base = Number.isFinite(baseScore) ? Number(baseScore) : 0;
  let penalty = 0;
  try {
    const pathname = new URL(url).pathname;
    if (/^\/(?:hi|ar|id|vi|th|tr|ru|pl|pt|es|fr|de|it|nl|ja|ko)(?:\/|$)/i.test(pathname)
      || /^(?:hi|ar|id|vi|th|tr|ru|pl|pt|es|fr|de|it|nl|ja|ko)\./i.test(host)) {
      penalty = -0.65;
    }
  } catch { /* ignore invalid URL */ }
  if ([...OPEN_TIER1_HOSTS].some(d => hostMatches(host, d))) return base + 0.35 + penalty;
  if (/^(?:investor|ir|newsroom|press)\./i.test(host)) return base + 0.3 + penalty;
  if (isHardPaywallHost(host)) return base - 0.25 + penalty;
  return base + penalty;
}

/** Use vocabulary present in the issuer's own disclosures. The research unit
 * is the company, even if the filing's reporting units are all regions. */
export function researchQuestions(facts: Pick<GuideFacts, "company" | "evidence">) {
  const name = (issuerNames(facts.company).at(-1) ?? facts.company).slice(0, 38);
  const text = facts.evidence.map(x => x.text).join(" ");
  const questions = [
    "customer loyalty pricing power fees competition switching costs",
    "market share competitors pricing pressure demand industry outlook",
    "artificial intelligence disruption new entrants customer adoption",
    "regulator antitrust risks supplier customer bargaining power",
  ];
  if (sellsSoftware(text)) questions.push("AI agents replacing software seats usage pricing renewals retention");
  const industries: Array<[RegExp, string]> = [
    [/\b(?:sellers|merchants|marketplace|online stores)\b/i, "shopping AI agents advertising sellers fees competing marketplaces"],
    [/\b(?:delivery|fulfillment|fulfilment|retail stores)\b/i, "delivery fulfillment logistics network costs membership loyalty"],
    [/\b(?:cloud|data centers?|compute infrastructure)\b/i, "cloud market share AI infrastructure capacity utilization competitors"],
    [/\b(?:semiconductors?|wafers?|foundries)\b/i, "semiconductor inventory export controls customer custom chips cycle"],
    [/\b(?:clinical trials|therapies|drug candidates)\b/i, "patent expiry pipeline clinical efficacy reimbursement competitors"],
    [/\b(?:net interest income|credit losses)\b/i, "deposit competition credit quality margin pressure underwriting cycle"],
  ];
  return [...questions, ...industries.filter(([re]) => re.test(text)).map(([,q]) => q)]
    .map(q => (name + " " + q).slice(0, 103));
}

/** Keep a full, explicit news dateline before excerpt selection drops it.
 * An undated page is still useful context, never evidence of a change over time. */
export function dateline(text: string): string | null {
  const match = text.slice(0, 850).match(/(?:^|\n)(?:(?:[\p{Lu}][\p{L}. -]{1,45}), [A-Z]{2}, |(?:Published|Updated)[: ]+)?(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (20\d{2})(?=$|[ \n–—-])/u);
  if (!match) return null;
  const month = "January February March April May June July August September October November December".split(" ").indexOf(match[1]!);
  const date = new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
  return Number.isFinite(+date) && date.getUTCDate() === Number(match[2]) ? date.toISOString().slice(0,10) : null;
}

export async function readResearch(env: AnalysisEnv, facts: GuideFacts, runId: string, tools: TraceToolCall[], plan?: StudyPlan) {
  const service = researchSearch(env, { runId, kind: "business-guide" });
  const policy = { scope: "business-guide:" + facts.ticker, maxAgeMs: 7 * 86400000 };
  const enduring = new Set(plan?.products.map(p => p.query) ?? []);
  const queries = [...new Set([...(plan?.products.map(p => p.query) ?? []),
    ...(plan?.questions.map(q => q.query) ?? []),
    facts.company + " investor earnings call transcript strategy products customers",
    facts.company + " careers engineering product development",
    ...researchQuestions(facts)])].slice(0, 18);
  const since = new Date(Date.parse(facts.asOf) - 365 * 86400000).toISOString().slice(0, 10);
  const searches = await Promise.all(queries.map(async query => {
    const at = Date.now();
    let count = 0;
    try {
      const search = await service.search({ query, maxResults: 7, excludeDomains: GUIDE_EXCLUDED_HOSTS, ...(enduring.has(query) ? {} : { startDate: since }) }, policy);
      const hits = search.data.results.flatMap(hit => {
        if (!hit.title.trim() || (hit.publishedAt && ((!enduring.has(query) && hit.publishedAt.slice(0,10) < since) || hit.publishedAt.slice(0,10) > facts.asOf))) return [];
        let url: string;
        try { url = publicUrl(hit.url); } catch { return []; }
        const host = hostOf(url);
        if (GUIDE_EXCLUDED_HOSTS.some(d => hostMatches(host,d))) return [];
        return [{ query, hit: { ...hit, url }, host, score: scoreWebCandidate(url, hit.score) }];
      });
      count = hits.length;
      return hits.sort((a,b) => b.score - a.score);
    } catch { return []; }
    finally {
      tools.push({ name: "web_search", args: query, observation: count + " results", error: !count,
        durationMs: Date.now() - at, startedAt: new Date(at).toISOString(), concurrent: true });
    }
  }));
  const visited = new Set<string>();
  const hosts = new Map<string, number>();
  const pages: Evidence[] = [];
  // Interleave questions so no product or single press office can fill the reading list.
  for (let pass = 0; pass < 7 && visited.size < 32 && pages.length < 20; pass++) {
    for (const hits of searches) {
      const item = hits[pass];
      if (!item || visited.has(item.hit.url) || (hosts.get(item.host) ?? 0) >= (enduring.has(item.query) ? 8 : 3)) continue;
      const { query, hit, host } = item;
      visited.add(hit.url);
      const at = Date.now();
      const terms = query.toLowerCase().split(/\s+/).filter(word => word.length > 2);
      let sourceDate: string | null = null;
      const read = await readWebPage(env, facts.ticker, hit, terms, new Date().toISOString(), async url => {
        const { data } = await service.fetchContent({ url }, policy);
        sourceDate = dateline(data.text);
        return data;
      });
      const body = read?.record.excerpt.trim() ?? "";
      const useful = !!read && body.length >= (isHardPaywallHost(host) ? MIN_PAYWALL_EXCERPT_CHARS : 220)
        && !isUnsupportedForeignScript(body);
      tools.push({ name: "read_web_page", args: hit.url, observation: useful ? hit.title : "No usable body",
        durationMs: Date.now() - at, startedAt: new Date(at).toISOString(), error: !useful });
      if (useful && read) {
        const { title, url, id } = read.record;
        const publishedAt = read.record.publishedAt ?? sourceDate;
        if (publishedAt && (publishedAt > facts.asOf || (!enduring.has(query) && publishedAt < since))) continue;
        const focused = excerpt(body.replace(/\n/g, "\n\n"), terms, 6000);
        const text = focused.length >= 600 ? focused : body.slice(0, 6000);
        pages.push({ id: "W" + (pages.length + 1), title, url, text, category: "research",
          date: publishedAt ?? facts.asOf, locator: (publishedAt ? host : host + " · 日期为查阅日") + " · " + id });
        hosts.set(host, (hosts.get(host) ?? 0) + 1);
      }
      if (visited.size >= 32 || pages.length >= 20) break;
    }
  }
  pages.push(...await currentDecisions(env, facts, pages, runId, tools));
  if (pages.length < 2 || new Set(pages.map(p => hostOf(p.url))).size < 2) throw Error("Company research needs readable web evidence from different hosts");
  return pages;
}

/** A proposal can turn into a decision between the source date and the
 * report. Follow the regulator and distinguish publication from retrieval. */
export function regulatorQueries(company: string, pages: Evidence[]) {
  const text = pages.map(p => p.title + " " + p.text).join(" ");
  const name = (issuerNames(company).at(-1) ?? company).slice(0, 30);
  const authorities: Array<[RegExp, string, string]> = [
    [/gatekeeper|Digital Markets Act|European Commission/i, "ec.europa.eu", /cloud/i.test(text) ? "cloud DMA gatekeeper decision" : "DMA competition decision"],
    [/Federal Trade Commission|\bFTC\b/i, "ftc.gov", "case order competition"],
    [/Department of Justice|\bDOJ\b/i, "justice.gov", "antitrust decision"],
    [/Food and Drug Administration|\bFDA\b/i, "fda.gov", "approval decision safety"],
    [/Competition and Markets Authority|\bCMA\b/i, "gov.uk", "competition decision"],
  ];
  return authorities.filter(([re]) => re.test(text)).slice(0, 2)
    .map(([,domain, terms]) => ({ domain, query: name + " " + terms }));
}

export async function currentDecisions(env: AnalysisEnv, facts: GuideFacts, pages: Evidence[], runId: string, tools: TraceToolCall[]) {
  const search = researchSearch(env, { runId, kind: "business-guide" });
  const policy = { scope: "business-guide:" + facts.ticker, maxAgeMs: 86400000 };
  const startDate = new Date(Date.parse(facts.asOf) - 365 * 86400000).toISOString().slice(0, 10);
  const results: Evidence[] = [];
  for (const { domain, query } of regulatorQueries(facts.company, pages)) {
    const at = Date.now();
    let found = "";
    try {
      const hits = (await search.search({ query, includeDomains: [domain], maxResults: 8, startDate }, policy)).data.results;
      const dated = hits.filter(h => hostMatches(hostOf(h.url), domain) && h.publishedAt &&
        h.publishedAt.slice(0,10) >= startDate && h.publishedAt.slice(0,10) <= facts.asOf)
        .sort((a,b) => b.publishedAt!.localeCompare(a.publishedAt!));
      for (const hit of dated.slice(0,3)) {
        if (pages.some(p => p.url === hit.url)) { found = hit.url; break; }
        const terms = query.split(" ").map(w => w.toLowerCase());
        const read = await readWebPage(env, facts.ticker, { ...hit, url: publicUrl(hit.url) }, terms, new Date().toISOString(),
          async url => (await search.fetchContent({ url }, policy)).data);
        if (!read?.record.publishedAt || read.record.excerpt.length < 200) continue;
        const r = read.record;
        const issuer = terms[0]!.split(".")[0]!;
        if (!issuer || ![r.title,r.excerpt].some(s => s.toLowerCase().includes(issuer))) continue;
        results.push({ id: "W" + (pages.length + results.length + 1), title: r.title, url: r.url, date: r.publishedAt!,
          category: "research", locator: domain + " · " + r.id, text: r.excerpt.slice(0, 4600) });
        found = r.url;
        break;
      }
    } catch { /* Without a primary source the draft must qualify the procedural status. */ }
    tools.push({ name: "regulator_check", args: domain + " " + query, observation: found || "No dated official update verified",
      durationMs: Date.now() - at, startedAt: new Date(at).toISOString(), error: !found });
  }
  return results;
}
