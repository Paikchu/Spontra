import { stripInstructions } from "../../../ai/web-search/read-page.ts";
import type { PortfolioNewsItem } from "../portfolio-risk/contract.ts";

type NewsSymbol = Pick<PortfolioNewsItem, "ticker" | "research">;
export type NewsPushContent = Pick<PortfolioNewsItem, "ticker" | "title" | "summary" | "impact" | "preview" | "research"> & {
  related?: readonly NewsSymbol[];
};

// Verification labels belong to the private briefing, not the notification.
export function newsVerdict({ verdict, sources }: NewsPushContent["research"]) {
  if ((verdict === "confirmed" || verdict === "clarified") &&
    sources.some(s => s.kind === "filing" || s.kind === "regulator" || s.kind === "company")) {
    return verdict === "confirmed" ? "已核实" : "已澄清";
  }
  return "媒体报道，尚待官方确认";
}

// Old previews and summary fallbacks can contain review labels or separate notes.
// Remove the whole review clause rather than deleting a negation from a claim.
function withoutReview(text: string): string {
  const clean = text
    .replace(/^(?:媒体报道[，,]\s*)?[【（[(]?(?:已核实|已澄清|已确认|待核实|待核查|(?:仍|尚)?待(?:官方|公司)?确认|未经(?:官方|公司)?证实)(?:[】）)\]]|[：:｜|·，,。\s]|$)[：:｜|·，,。\s]*/u, "")
    .replace(/[（(【](?:待确认|待核实|已核实|已澄清|未经证实|未获官方确认)[）)】]/gu, "")
    .replace(/(^|[，,；;。])([^，,；;。]+)/gu, (part, separator, clause: string) => {
      const words = clause.trim();
      // “尚未确认收入” is a transaction detail, not a verification label.
      if (/(?:待(?:官方|公司)?(?:确认|核实|核查)|已确认|已核实|已澄清|未(?:获|得到|经)?(?:公司|官方)?(?:确认|证实|核实))$/u.test(words)
          || /^(?:公司|官方)(?:尚|仍)?未披露$/u.test(words)) {
        return separator === "。" ? "。" : "";
      }
      return part;
    })
    .replace(/。+/gu, "。")
    .replace(/^[，,；;。\s]+|[，,；;\s]+$/gu, "");
  // If a non-standard status note remains, try another public field instead.
  if (/待(?:官方|公司)?(?:确认|核实|核查)|已核实|已澄清|未获(?:官方|公司)?确认|尚无(?:官方|公司)确认|未见(?:官方|公司)公告/u.test(clean)) return "";
  return /^(?:媒体报道|据报道|据悉)。?$/u.test(clean) ? "" : clean;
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

function eligibleNews(item: NewsSymbol) {
  return typeof item?.ticker === "string" && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(item.ticker) &&
    ["confirmed", "clarified", "reported"].includes(item.research?.verdict);
}

function tickerLabel(news: NewsPushContent) {
  const symbols = new Set([news.ticker]);
  for (const item of news.related ?? []) if (eligibleNews(item)) symbols.add(item.ticker);
  const label = [...symbols].join("、");
  return symbols.size > 1 && (symbols.size > 3 || label.length > 15)
    ? `${news.ticker}等${symbols.size}只` : label;
}

// Only public research fields may appear here. Never use the private thread bubbles as a preview.
export function newsAlert(news: NewsPushContent) {
  if (!eligibleNews(news)) return null;
  const { ticker, preview } = news;
  const label = tickerLabel(news);
  const subject = [preview?.title, news.title].map(plain).map(text => {
    const title = text.startsWith(ticker) && /^[\s·｜|：:]/u.test(text.slice(ticker.length))
      ? text.slice(ticker.length).replace(/^[\s·｜|：:]+/u, "") : text;
    return withoutReview(title).replace(/。+$/u, "");
  }).find(Boolean) ?? "";
  const shortTitle = shorten(subject, label === ticker ? 22 : Math.min(22, 33 - label.length));
  const body = [preview?.body, news.summary, news.impact, news.research.watchFor]
    .map(plain)
    .map(text => shorten(withoutHeadline(withoutReview(text), subject), 76))
    .find(Boolean);
  if (!shortTitle && !body) return null;
  return {
    title: shortTitle ? `${label}｜${shortTitle}` : label,
    body: body || "点开查看事件背景和可能影响。",
  };
}
