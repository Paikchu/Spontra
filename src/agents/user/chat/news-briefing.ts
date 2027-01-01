import { stripInstructions } from "../../../ai/web-search/read-page.ts";
import { publicUrl } from "../../../ai/web-search/validation.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import type { NewsFinding } from "../../research/news-contract.ts";
import type { PortfolioNewsImpact, PortfolioNewsItem } from "../portfolio-risk/contract.ts";
import type { readNewsCoverage } from "../portfolio-risk/news-coverage.ts";
import { isNewsUpdate, newsHoldingContext } from "../portfolio-risk/news-personalization.ts";
import type { UserRiskGuardrail } from "./contract.ts";
import { readInvestmentThesis } from "./investment-thesis.ts";
import { newsVerdict, type NewsPushContent } from "./news-push.ts";
import { sameNewsEvent } from "./news-duplicates.ts";

export type NewsCoverage = NonNullable<Awaited<ReturnType<typeof readNewsCoverage>>>;

function newsText(value: string, limit: number): string {
  if (typeof value !== "string") return "";
  return stripInstructions(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, limit);
}

function inlineText(value: string): string {
  return value.replace(/[\\`*_[\]<>~&!]/g, "\\$&");
}

function newsSourceLink(label: string, rawUrl: string, publishedAt?: string): string | null {
  if (typeof rawUrl !== "string"
      || rawUrl.length > 4096 || /[\s\p{Cc}\p{Cf}\\<>]/u.test(rawUrl)) return null;
  let source: URL;
  try {
    source = new URL(publicUrl(rawUrl));
  } catch {
    return null;
  }
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(source.hostname)) return null;
  const link = source.href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/&/g, "&amp;");
  const reference = `[${label} · ${source.hostname}](${link})`;
  if (!publishedAt) return reference;
  const published = Date.parse(publishedAt);
  if (!Number.isFinite(published) || published > Date.now()) return null;
  const time = /^\d{4}-\d{2}-\d{2}$/.test(publishedAt)
    ? publishedAt
    : "北京时间 " + new Date(published + 8 * 60 * 60_000).toISOString().slice(0, 16).replace("T", " ");
  return `${reference} · ${time}`;
}

export type NewsCompany = Pick<NewsFinding, "eventKey" | "ticker" | "title" | "summary" | "story" | "publishedAt" | "impact" | "developmentAt" | "change"> & {
  eventEvidence?: true;
  verdict: string;
  correction: boolean;
  watchFor: string;
  sources: string[];
  report: string;
  legacyImpact?: string;
};

export function newsCompany(item: PortfolioNewsImpact): NewsCompany | null {
  const { ticker, eventKey, research, publishedAt, story } = item;
  const title = newsText(item.title, 112);
  const summary = newsText(item.summary, 480);
  const report = newsSourceLink("报道", item.sourceUrl, publishedAt);
  if (!isNewsUpdate(item) || !title || !summary || !publishedAt || !report ||
      !/^[A-Z0-9.-]{1,16}$/.test(ticker) || !Array.isArray(research.sources)) return null;

  const labels = { filing: "监管申报", company: "公司公告", regulator: "监管公告", media: "媒体报道" };
  const sources: string[] = [];
  for (const source of research.sources) {
    if (!source || !Object.hasOwn(labels, source.kind)) return null;
    const link = newsSourceLink(labels[source.kind], source.url, source.publishedAt);
    if (!link) return null;
    if (!sources.includes(link)) sources.push(link);
  }
  return {
    ticker, eventKey, story, publishedAt, title, summary, sources, eventEvidence: item.eventEvidence,
    developmentAt: item.developmentAt, change: newsText(item.change ?? "", 240),
    verdict: newsVerdict(research), correction: research.verdict === "clarified",
    impact: newsText(item.impact, 360),
    watchFor: newsText(research.watchFor, 240),
    report: research.sources.some(s => s.url === item.sourceUrl) ? "" : report,
  };
}

// Only the monitor may group findings from the same public source. Recheck the
// individual positions at delivery; the original lead may already have been sold.
export function newsForHoldings(
  event: PortfolioNewsItem, coverage: NewsCoverage,
): { companies: NewsCompany[]; push: NewsPushContent } | null {
  if (!/^portfolio-news:[a-f0-9]{64}$/.test(event.eventKey)) return null;
  const companies: NewsCompany[] = [];
  const eligible: NewsFinding[] = [];
  for (const item of [event, ...(Array.isArray(event.related) ? event.related : [])]) {
    if (!item || item.eventKey !== event.eventKey || item.sourceUrl !== event.sourceUrl ||
        !coverage.tickers.includes(item.ticker) || companies.some(c => c.ticker === item.ticker)) continue;
    const part = newsCompany(item);
    if (!part) continue;
    companies.push(part);
    eligible.push(item);
  }
  if (!companies.length) return null;
  const [{ ticker, title, summary, impact, preview, research }, ...others] = eligible;
  const related = others.map(item => ({ ticker: item.ticker, research: item.research }));
  return { companies, push: { ticker, title, summary, impact, preview, research, related } };
}

export function createNewsTables(db: SqlStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_news_companies (
    event_key TEXT PRIMARY KEY REFERENCES user_briefings(event_key) ON DELETE CASCADE,
    companies_json TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS user_news_aliases (
    source_key TEXT PRIMARY KEY,
    event_key TEXT NOT NULL REFERENCES user_briefings(event_key) ON DELETE CASCADE
  )`);
}

export function saveNewsCompanies(db: SqlStorage, key: string, companies: NewsCompany[]) {
  db.exec(`INSERT INTO user_news_companies(event_key,companies_json) VALUES (?,?)
    ON CONFLICT(event_key) DO UPDATE SET companies_json=excluded.companies_json`, key, JSON.stringify(companies));
  for (const source of new Set(companies.map(c => c.eventKey))) {
    if (source !== key) db.exec("INSERT OR IGNORE INTO user_news_aliases VALUES (?,?)", source, key);
  }
}

type PastBriefing = {
  event_key: string; briefing_id: string; thread_item_id: string; ticker: string; created_at: string;
  title: string; summary: string; headline: string | null; correction: number | null;
  subject: string | null; milestone: string | null; companies_json: string | null;
};

function legacyCompany(row: PastBriefing): NewsCompany {
  const verdict = row.title.split(" · ")[1] ?? "";
  return {
    eventKey: row.event_key, ticker: row.ticker, publishedAt: row.created_at,
    title: row.headline ?? row.title.replace(/^[^·]+ · [^·]+ · /, ""), summary: row.summary,
    verdict, correction: row.correction === null ? verdict === "已澄清" : !!row.correction,
    story: row.subject && row.milestone ? { subject: row.subject, milestone: row.milestone } : undefined,
    impact: "", watchFor: "", sources: [], report: "",
  };
}

// Called inside UserAgent's synchronous write transaction. Different outlets may
// finish in either order. An exact URL receipt always wins over a semantic match.
export function findNewsBriefing(db: SqlStorage, incoming: NewsCompany[], createdAt: string) {
  const source = incoming[0].eventKey;
  // An article added at hour 23 may be retried after the original story leaves the 24-hour window.
  const key = db.exec<{event_key: string}>("SELECT event_key FROM user_news_aliases WHERE source_key=?", source)
    .toArray()[0]?.event_key ?? source;
  const since = new Date(Date.parse(createdAt) - 86_400_000).toISOString();
  const rows = db.exec<PastBriefing>(
    `SELECT b.event_key,b.briefing_id,b.thread_item_id,b.ticker,b.created_at,b.title,b.summary,
            s.headline,s.correction,s.subject,s.milestone,c.companies_json
       FROM user_briefings b LEFT JOIN user_news_stories s ON s.event_key=b.event_key
       LEFT JOIN user_news_companies c ON c.event_key=b.event_key
      WHERE (b.event_key=? OR b.created_at>=?) AND b.event_key GLOB 'portfolio-news:*'
      ORDER BY b.created_at DESC`, key, since,
  ).toArray().map(row => {
    const companies: NewsCompany[] = row.companies_json ? JSON.parse(row.companies_json) : [legacyCompany(row)];
    return { row, companies, exact: row.event_key === key };
  });
  const match = rows.find(saved => saved.exact) ?? rows.find(saved =>
    saved.companies.some(other => incoming.some(item => sameNewsEvent(item, other))));
  if (!match) return null;
  const { row, companies, exact } = match;
  if (!row.companies_json && incoming.some(c => c.ticker !== row.ticker)) {
    // A pre-upgrade briefing has no per-company snapshot. Retain its original
    // private analysis and sources when a different ticker arrives later.
    const item = db.exec<{ bubbles_json: string }>(
      "SELECT bubbles_json FROM user_thread_items WHERE item_id=?", row.thread_item_id,
    ).toArray()[0];
    if (item) {
      const [, impact, sources] = JSON.parse(item.bubbles_json);
      companies[0].legacyImpact = impact.text;
      companies[0].sources = [sources.text];
    }
  }
  return { eventKey: row.event_key, briefingId: row.briefing_id, threadItemId: row.thread_item_id, companies, exact };
}

function companyAnalysis(
  db: SqlStorage, part: NewsCompany, coverage: NewsCoverage, guardrails: UserRiskGuardrail[], multiple: boolean, commonEvidence: boolean,
) {
  const symbol = normalizeTicker(part.ticker) || part.ticker;
  const thesis = readInvestmentThesis(db, symbol, new Date(part.publishedAt).toISOString());
  const reason = thesis && newsText(thesis.text, 600);
  const limit = guardrails.find(rule => rule.enabled && rule.kind === "max_single_weight"
    && rule.ticker === symbol && Number.isFinite(rule.threshold));
  const personal = [
    inlineText(newsHoldingContext(coverage, part.ticker) ?? ""),
    limit ? `你为该标的设置的单票仓位上限为 ${limit.threshold}%。` : "",
    reason ? `你在报道前记录的持有理由是「${inlineText(reason.length > 120 ? reason.slice(0, 120) + "…" : reason)}」。` : "",
  ].filter(Boolean).join("\n");
  const impact = inlineText(part.impact);
  const next = inlineText(part.watchFor);
  if (multiple) {
    const label = commonEvidence || part.eventEvidence ? (impact || part.legacyImpact ? "可能影响" : "") : part.verdict;
    const heading = `**${part.ticker}${label ? " · " + label : ""}**`;
    if (part.legacyImpact) return heading + "\n" + part.legacyImpact;
    const lines = [
      part.eventEvidence && !commonEvidence && `事件核查 · ${part.verdict}`,
      impact, personal, next && `**接下来关注**　${next}`,
    ].filter(Boolean);
    return lines.length ? [heading, ...lines].join("\n") : "";
  }
  return [
    personal && `**与你持仓的关系**\n${personal}`,
    impact && `**可能影响**\n${impact}`,
    next && `**接下来关注**\n${next}`,
  ].filter(Boolean).join("\n\n");
}

// Keep the three stable bubble IDs used by both iOS navigation and old notifications.
export function renderNews(
  db: SqlStorage, threadId: string, companies: NewsCompany[], coverage: NewsCoverage, guardrails: UserRiskGuardrail[],
) {
  const main = companies[0];
  const multiple = companies.length > 1;
  const codes = companies.map(c => c.ticker);
  const prefix = codes.length > 3 ? main.ticker + "等" + codes.length + "只" : codes.join("、");
  const headline = multiple || main.eventEvidence ? `${prefix}｜${main.title}` : `${main.ticker} · ${main.verdict} · ${main.title}`;
  const commonEvidence = (!multiple && !!main.eventEvidence) || (multiple && companies.every(c => c.eventKey === main.eventKey && c.verdict === main.verdict
    && c.sources.join("\n") === main.sources.join("\n")));
  const disclosed = main.developmentAt && (main.developmentAt.length === 10
    ? main.developmentAt : "北京时间 " + new Date(Date.parse(main.developmentAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " "));
  const fact = [
    `**${inlineText(headline)}**`, commonEvidence ? `事件核查 · ${main.verdict}` : "",
    disclosed ? `进展披露时间 · ${disclosed}` : "",
    main.change && !main.summary.includes(main.change) ? `**本次变化**　${inlineText(main.change)}` : "",
    inlineText(main.summary),
  ].filter(Boolean).join("\n");
  const analyses = companies.map(c => companyAnalysis(db, c, coverage, guardrails, multiple, commonEvidence));
  const references = new Map<string, string[]>();
  for (const c of companies) {
    for (const source of [...c.sources, c.report].filter(Boolean)) {
      const tickers = references.get(source) ?? [];
      if (!tickers.includes(c.ticker)) tickers.push(c.ticker);
      references.set(source, tickers);
    }
  }
  const links = Array.from(references, ([link, tickers]) =>
    multiple && tickers.length < companies.length ? `${tickers.join("、")} · ${link}` : link);
  return {
    headline, summary: main.summary,
    attachments: codes.map(ticker => ({ kind: "ticker" as const, ticker, label: ticker })),
    bubbles: [
      { bubbleId: threadId + "_fact", text: fact },
      { bubbleId: threadId + "_impact", text: analyses.filter(Boolean).join("\n\n") },
      { bubbleId: threadId + "_sources", text: links.join("\n\n") },
    ],
  };
}
