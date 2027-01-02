import { z } from "zod";
import { parseModelJson, SecModelOutputError } from "../../../../ai/model-stream.ts";
import { publicUrl } from "../../../../ai/web-search/validation.ts";
import { stripInstructions } from "../../../../ai/web-search/read-page.ts";
import type { NewsEvidence, NewsFinding } from "../../news-contract.ts";
import type { SourceDocument } from "../business/evidence.ts";
import type { ResearchWebSnapshot } from "../types.ts";
import type { NewsContext } from "./index.ts";
import { assessDevelopment, freshnessSchema } from "./freshness.ts";

const draft = z.object({
  verdict: z.enum(["confirmed", "clarified", "reported", "unverified", "unchanged"]),
  title: z.string().optional(),
  summary: z.string().trim().min(1),
  freshness: freshnessSchema.optional().catch(undefined),
  change: z.string().optional().catch(undefined),
  preview: z.object({ title: z.string(), body: z.string() }).optional().catch(undefined),
  story: z.object({
    subject: z.string().trim().min(2).max(96),
    scope: z.enum(["issuer", "shared"]).optional().catch(undefined),
    milestone: z.string().trim().min(2).max(96),
  }).optional().catch(undefined),
  impact: z.string().optional(),
  watchFor: z.string().optional(),
  severity: z.enum(["high", "watch"]).catch("watch"),
  sources: z.array(z.unknown()).catch([]),
  participants: z.array(z.unknown()).catch([]),
});
const participant = z.object({
  ticker: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.-]{0,15}$/),
  role: z.string().trim().min(1),
});
const citation = z.union([
  z.string().transform((id) => ({ id, quote: "" })),
  z.object({ id: z.string(), quote: z.string().catch("") }),
]);

function clean(value: string | undefined, max: number): string {
  return stripInstructions(value ?? "")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim()
    .slice(0, max);
}

function webKind(url: string, context: NewsContext): NewsEvidence["kind"] {
  const u = new URL(url);
  if (context.issuers.some((s) => s.host === u.hostname && u.pathname.startsWith(s.path_prefix))) return "company";
  if (/\.(?:gov|gov\.cn|gov\.uk)$/.test(u.hostname)) return "regulator";
  return "media";
}

/** Classifies malformed output before publication; never accepts partial JSON. */
export function newsDraftNeedsRepair(raw: string): boolean {
  try {
    const parsed = draft.safeParse(parseModelJson(raw));
    return !parsed.success || !clean(parsed.data.summary, 480);
  } catch (error) {
    if (error instanceof SecModelOutputError && error.code === "invalid_json") return true;
    throw error;
  }
}

type NewsWebPageLike = {
  id: string;
  url: string;
  finalUrl?: string;
  title: string;
  publishedAt?: string | null;
  text: string;
};

type NewsWebInput = ResearchWebSnapshot | { fetched?: Record<string, NewsWebPageLike> };

function extractNewsWebPages(web: NewsWebInput): NewsWebPageLike[] {
  if ("pages" in web && Array.isArray(web.pages) && web.pages.length > 0) return web.pages;
  if ("fetched" in web && web.fetched) return Object.values(web.fetched);
  if ("pages" in web && Array.isArray(web.pages)) return web.pages;
  return [];
}

/** Bind links to the host's source ledger. A model may omit a quote or paraphrase in its own summary. */
export function newsFinding(
  raw: string,
  fingerprint: string,
  context: NewsContext,
  web: NewsWebInput,
  filings: SourceDocument[],
  automatic = false,
): NewsFinding {
  const { lead } = context;
  const value = draft.parse(parseModelJson(raw));
  const docs = [
    ...context.passages.map((p) => ({ ...p, kind: "filing" as const })),
    ...filings.flatMap((f) => {
      const accepted = context.index.find(entry => f.id.startsWith("sec-" + entry.accession + "-"))?.date;
      return f.url && f.text.trim() ? [{ ...f, kind: "filing" as const, url: f.url, publishedAt: accepted ?? f.date ?? "" }] : [];
    }),
    ...extractNewsWebPages(web).map((p) => ({
      ...p,
      url: p.finalUrl || p.url,
      requestedUrl: p.url,
      kind: p.finalUrl ? webKind(p.finalUrl, context) : ("media" as const),
      publishedAt: p.publishedAt ?? "",
    })),
  ];
  const sources: NewsEvidence[] = [];
  for (const ref of value.sources.slice(0, 12)) {
    const parsed = citation.safeParse(ref);
    if (!parsed.success) continue;
    const { id, quote } = parsed.data;
    const doc = docs.find((d) => d.id === id || d.url === id || ("requestedUrl" in d && d.requestedUrl === id));
    if (!doc || sources.some((s) => s.url === doc.url)) continue;
    let url: string;
    try {
      url = publicUrl(doc.url);
    } catch {
      continue;
    }
    const verbatim = clean(quote, 240);
    sources.push({
      kind: doc.kind,
      title: clean(doc.title, 200) || new URL(url).hostname,
      url,
      publishedAt: doc.publishedAt,
      quote: verbatim && doc.text.replace(/\s+/g, " ").includes(verbatim) ? verbatim : "",
    });
    if (sources.length >= 5) break;
  }
  let verdict = value.verdict;
  if ((verdict === "confirmed" || verdict === "clarified") && !sources.some((s) => s.kind !== "media")) {
    verdict = "reported";
  }
  let summary = clean(value.summary, 480);
  if (!summary) throw new Error("新闻调研未返回有效结论。");
  const change = context.previous ? clean(value.change, 240) : "";
  let timing;
  if (automatic && verdict !== "unchanged" && verdict !== "unverified") {
    const result = assessDevelopment(context, docs, sources, value.freshness, value.story, change);
    if ("quiet" in result) {
      verdict = result.quiet;
      summary = (result.reason + summary).slice(0, 480);
    } else {
      timing = result.timing;
      if (timing.reported) verdict = "reported";
    }
  }
  const relevant = verdict !== "unchanged" && verdict !== "unverified";
  const participants: NonNullable<NewsFinding["participants"]> = [];
  if (relevant) {
    for (const entry of value.participants.slice(0, 24)) {
      const parsed = participant.safeParse(entry);
      if (!parsed.success || participants.some(p => p.ticker === parsed.data.ticker)) continue;
      const role = clean(parsed.data.role, 120);
      if (role) participants.push({ ticker: parsed.data.ticker, role });
    }
  }
  const preview = value.preview && relevant
    ? { title: clean(value.preview.title, 80), body: clean(value.preview.body, 180) }
    : undefined;
  return {
    eventKey: "portfolio-news:" + fingerprint,
    ticker: lead.ticker,
    sourceUrl: lead.url,
    publishedAt: lead.publishedAt,
    title: clean(value.title, 112) || "新闻进展",
    summary,
    ...(timing ? { developmentAt: timing.at, developmentSource: timing.source } : {}),
    ...(relevant && change ? { change } : {}),
    ...(participants.length ? { participants } : {}),
    ...(value.story && relevant ? { story: value.story } : {}),
    ...(preview?.title && preview.body ? { preview } : {}),
    impact: clean(value.impact, 360),
    severity: value.severity,
    research: { verdict, sources, watchFor: clean(value.watchFor, 240) },
  };
}
