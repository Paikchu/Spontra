import { stripInstructions } from "../../../ai/web-search/read-page.ts";
import type { PortfolioNewsItem } from "../portfolio-risk/contract.ts";

export type NewsPushContent = Pick<PortfolioNewsItem, "ticker" | "title" | "summary" | "impact" | "preview" | "research">;

// A model cannot upgrade a media-only report to a verified fact on either surface.
export function newsVerdict({ verdict, sources }: NewsPushContent["research"], compact = false) {
  if ((verdict === "confirmed" || verdict === "clarified") &&
    sources.some(s => s.kind === "filing" || s.kind === "regulator" || s.kind === "company")) {
    return verdict === "confirmed" ? "已核实" : "已澄清";
  }
  return compact ? "待确认" : "媒体报道，尚待官方确认";
}

function plain(value?: string): string {
  if (typeof value !== "string") return "";
  const text = stripInstructions(value)
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/[*_`~#]/g, "")
    .replace(/[!！]+/g, "。")
    .trim();
  // Fall back to another public field if the preview contains links, personal copy or trading instructions.
  if (/https?:|www\.|\]\(|<[^>]*>|\S+@\S+|你的|您的|持仓|仓位|持有理由|账户余额/i.test(text)) return "";
  if (/(?:立即|建议|赶紧|马上|尽快|务必)(?:买入|卖出|加仓|减仓|清仓|抄底)|速看|必看|重磅/.test(text)) return "";
  return text;
}

function shorten(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const start = chars.slice(0, limit - 1).join("");
  const sentence = start.match(/^.*[。？！；]/u)?.[0];
  if (sentence) return sentence;
  const clause = start.match(/^(.+)[，、：]/u)?.[1];
  if (clause && clause.length >= limit / 2) return clause + "…";
  // Never turn an unfinished amount such as 1,200 into a smaller number.
  const safe = start.replace(/[\d,.]+$/u, "").trimEnd();
  return safe ? safe + "…" : "";
}

function withoutHeadline(text: string, title: string): string {
  if (!title || !text.startsWith(title)) return text;
  const rest = text.slice(title.length);
  if (!rest || /^[。，：:]/u.test(rest)) return rest.replace(/^[\s。，：:]+/u, "");
  return text;
}

// Only public research fields may appear here. Never use the private thread bubbles as a preview.
export function newsAlert(news: NewsPushContent) {
  if (!/^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(news?.ticker) ||
      !["confirmed", "clarified", "reported"].includes(news.research?.verdict)) return null;
  const label = newsVerdict(news.research, true);
  const { ticker, preview } = news;
  const headline = plain(preview?.title) || plain(news.title);
  const title = headline.replace(/。+$/u, "");
  const subject = title.startsWith(ticker) && /^[\s·｜|：:]/u.test(title.slice(ticker.length))
    ? title.slice(ticker.length).replace(/^[\s·｜|：:]+/u, "") : title;
  const shortTitle = shorten(subject, 22);
  const body = [preview?.body, news.summary, news.impact, news.research.watchFor]
    .map(plain)
    .map(text => shorten(withoutHeadline(withoutHeadline(text, title), subject), 76))
    .find(Boolean);
  if (!shortTitle && !body) return null;
  return {
    title: `${ticker} · ${label}` + (shortTitle ? "｜" + shortTitle : ""),
    body: body || newsVerdict(news.research),
  };
}
