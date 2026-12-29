import { EXCLUDED_HOSTS } from "../../../ai/web-search/read-page.ts";
import { researchSearch, researchSearchConfigured } from "../../../ai/web-search/research-search.ts";
import type { SearchHit } from "../../../ai/web-search/types.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { TranscriptDocument } from "./alpha-vantage.ts";

export type WebTranscriptRequest = {
  ticker: string;
  companyName?: string | null;
  fiscalYear: number;
  quarter: 1 | 2 | 3 | 4;
  periodEnd: string;
  filedAt: string;
};

const DAY_MS = 86_400_000;
const MAX_TRANSCRIPT_CHARS = 180_000;
const ORDINALS = ["first", "second", "third", "fourth"] as const;
const RECAP = /\b(?:earnings|conference)[-_\s]+call[-_\s]+(?:highlights?|summary|recap)\b/i;
const MARKER_PATTERNS: RegExp[] = [
  /\boperator\b/i,
  /question[-\s]and[-\s]answer|\bq\s*&\s*a\s*(?:session|portion)?\b/i,
  /prepared\s+remarks|opening\s+remarks/i,
  /\bchief\s+executive\s+officer\b|\bceo\b/i,
  /\bchief\s+financial\s+officer\b|\bcfo\b/i,
  /\binvestor\s+relations\b/i,
  /welcome\s+to\s+[\s\S]{0,60}earnings\s+(?:call|conference)/i,
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanCompanyLabel(name: string | null | undefined, ticker: string): string {
  const cleaned = (name ?? "")
    .replace(/,?\s+(?:incorporated|inc\.?|corporation|corp\.?|company|co\.?|limited|ltd\.?|llc|l\.p\.|n\.v\.|s\.a\.|plc)\s*$/i, "")
    .trim();
  return cleaned || ticker;
}

function shiftIsoDate(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate.slice(0, 10);
  return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

function scoreHit(hit: SearchHit, req: WebTranscriptRequest): number {
  const hay = `${hit.url} ${hit.title} ${hit.snippet}`.toLowerCase();
  const qTag = `q${req.quarter}`;
  const yr = String(req.fiscalYear);
  let score = hit.score ?? 0;
  if (/\btranscript\b/i.test(hit.title)) score += 4;
  if (/\btranscript\b|prepared[-_\s]?remarks|earnings[-_\s]?call/.test(hay)) score += 3;
  if (/q4cdn|investor\.|fool\.com|insidermonkey|roic\.ai|alphaspread|quartr|mlq\.ai|gurufocus|investing\.com|seekingalpha|marketscreener/.test(hay)) score += 2;
  if (/(?:^|[./])(?:ir|investors?|investor[-_]relations)[./]/i.test(hit.url)) score += 5;
  if (hay.includes(req.ticker.toLowerCase())) score += 1.5;
  if (hay.includes(qTag) || hay.includes(`${ORDINALS[req.quarter - 1]!} quarter`)) score += 1.5;
  if (hay.includes(yr)) score += 1.5;
  if (/stock[-_\s]price|quote|chart|forecast|prediction|live[-_\s]blog/.test(hay) && !/transcript/.test(hay)) score -= 3;
  return score;
}

function isExcludedUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return EXCLUDED_HOSTS.some(excluded => host === excluded || host.endsWith(`.${excluded}`));
  } catch {
    return true;
  }
}

const HEADER_ANCHOR = /^#{1,4}\s*(?:DATE|CALL PARTICIPANTS|PARTICIPANTS|TAKEAWAYS|PREPARED REMARKS|PRESENTATION|FULL (?:CONFERENCE )?CALL TRANSCRIPT|EARNINGS CALL TRANSCRIPT|CONFERENCE CALL PARTICIPANTS)\b/im;
const SPEAKER_OPEN_ANCHOR = /^(?:\*\*|#{1,4}\s*)?(?:Operator|Prepared Remarks|Call Participants|Presentation)\s*(?:\*\*)?\s*:/im;
const NAV_CHROME_SIGNALS = /Accessibility|Skip to|Arrow up|Arrow down|Free Article|Explore Premium|Image source:|Sign in|Log in|Create a free account/i;

export function cleanWebTranscriptText(rawText: string): string {
  let text = rawText.replace(/\r\n/g, "\n").trim();
  let frontmatterTitle = "";
  const fmMatch = /^---\n([\s\S]*?)\n---\s*/.exec(text);
  if (fmMatch) {
    const titleMatch = /^title:\s*(.+)$/im.exec(fmMatch[1]!);
    if (titleMatch) {
      frontmatterTitle = titleMatch[1]!.trim().replace(/^["']|["']$/g, "");
    }
    text = text.slice(fmMatch[0].length).trimStart();
  }

  text = text.replace(/\n*```json\s*\{[\s\S]*?"@context"[\s\S]*?```\s*$/i, "").trimEnd();

  const halfAt = Math.floor(text.length * 0.5);
  const footerMatch = /\n#{1,3}\s*(?:Read Next|Related Articles|Stocks Mentioned|Recommended Articles|Premium Investing Services|More from|Should you invest)\b/i.exec(text.slice(halfAt));
  if (footerMatch) {
    text = text.slice(0, halfAt + footerMatch.index).trimEnd();
  }

  const headSlice = text.slice(0, 6000);
  const headerHit = HEADER_ANCHOR.exec(headSlice);
  const speakerHit = SPEAKER_OPEN_ANCHOR.exec(headSlice);
  const anchorIndex = [headerHit?.index, speakerHit?.index]
    .filter((idx): idx is number => typeof idx === "number" && idx > 0)
    .sort((a, b) => a - b)[0];
  if (anchorIndex !== undefined) {
    const prefix = headSlice.slice(0, anchorIndex);
    const linkCount = prefix.match(/\]\(https?:\/\//g)?.length ?? 0;
    if (linkCount >= 3 || NAV_CHROME_SIGNALS.test(prefix)) {
      text = text.slice(anchorIndex).trimStart();
      if (frontmatterTitle && !text.startsWith(`# ${frontmatterTitle}`)) {
        text = `# ${frontmatterTitle}\n\n${text}`;
      }
    }
  }

  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function isTranscriptExcerpt(text: string) {
  if (RECAP.test(text.slice(0, 4000))) return true;
  const ended = /(?:concludes?|concluding|end of)[^\n.]{0,60}(?:call|conference|presentation|session)|(?:may|can) now disconnect|thank you for (?:attending|participating|joining us today)/i.test(text.slice(-1800));
  if (ended) return false;
  if (text.length < 10_000) return true;

  // Some previews contain several speakers and thousands of words but
  // never reach the Q&A announced in the opening. Ignore URL query strings.
  const announced = /\b(?:question[-\s]and[-\s]answer|q\s*&\s*a)\b/i.test(text.slice(0, 4000));
  return announced && !/\?(?:\s|$)|\b(?:first|next|final|last) question (?:comes |is )?from\b/i.test(text.slice(4000));
}

export function validateWebTranscript(rawText: string, req: WebTranscriptRequest): string | null {
  const text = cleanWebTranscriptText(rawText);
  if (text.length < 2500 || isTranscriptExcerpt(text)) return null;

  const head = text.slice(0, 4000);
  const paywallHits = (head.match(/verify you are human|captcha|access denied|subscribe to (?:unlock|read|continue)|create a free account|sign in to (?:read|continue)|enable javascript/gi) ?? []).length;
  if (paywallHits >= 2 && text.length < 10_000) return null;

  const companyName = cleanCompanyLabel(req.companyName, req.ticker);
  const firstWord = companyName.split(/\s+/).find(w => w.length >= 3) ?? "";
  const hasEntity = new RegExp(`\\b${escapeRegex(req.ticker)}\\b`, "i").test(text)
    || (firstWord ? new RegExp(`\\b${escapeRegex(firstWord)}\\b`, "i").test(text) : false);
  if (!hasEntity) return null;

  const ordinal = ORDINALS[req.quarter - 1]!;
  const hasQuarter = new RegExp(`\\bq${req.quarter}\\b|${ordinal}\\s+quarter`, "i").test(text);
  const yearShort = String(req.fiscalYear).slice(2);
  const hasYear = new RegExp(`\\b${req.fiscalYear}\\b|\\bFY${yearShort}\\b|\\b'${yearShort}\\b`, "i").test(text);
  if (!hasQuarter || !hasYear) return null;

  const markerHits = MARKER_PATTERNS.filter(pattern => pattern.test(text)).length;
  const speakerMatches = text.match(/^(?:\*\*|#{1,4}\s*)?[A-Z][A-Za-z.'\- ]{2,42}(?:\s*(?:—|--|-|,)\s*[A-Za-z0-9 &.,/'-]{2,60})?(?:\*\*)?\s*:\s*\S/gm);
  const speakerTurns = speakerMatches?.length ?? 0;

  if (text.length < 5000 && !(markerHits >= 3 && /prepared\s+remarks|presentation/i.test(text))) {
    return null;
  }
  // An article can name the CEO and CFO, quote guidance and summarise Q&A.
  // Require actual dialogue or a transcript with a recognisable call opening.
  const callOpening = /\boperator\b[\s\S]{0,300}\b(?:welcome|good morning|good afternoon|stand(?:ing)? by|thank you)\b|\bwelcome (?:to|everyone)[\s\S]{0,160}\b(?:earnings|conference) call\b/i.test(text);
  const labelled = /\b(?:transcript|prepared remarks|presentation)\b/i.test(text);
  if (speakerTurns < 6 && !(labelled && callOpening && markerHits >= 2)) return null;
  if (paywallHits >= 1 && speakerTurns < 6 && markerHits < 3) return null;

  return text.slice(0, MAX_TRANSCRIPT_CHARS);
}

export class WebTranscriptProvider {
  private readonly env: AnalysisEnv;
  constructor(env: AnalysisEnv) {
    this.env = env;
  }

  async fetch(req: WebTranscriptRequest): Promise<TranscriptDocument | null> {
    if (!researchSearchConfigured(this.env)) return null;
    const search = researchSearch(this.env, { runId: `transcript-${req.ticker}-${req.periodEnd}`, kind: "transcript" });
    const companyLabel = cleanCompanyLabel(req.companyName, req.ticker);
    const today = new Date().toISOString().slice(0, 10);
    const startDate = shiftIsoDate(req.periodEnd, -7);
    const rawEnd = shiftIsoDate(req.filedAt || req.periodEnd, 45);
    const endDate = rawEnd < startDate ? today : rawEnd > today ? today : rawEnd;
    const cachePolicy = { scope: `spontra:transcript:${req.ticker}`, maxAgeMs: 24 * 60 * 60_000 };

    const queries = [
      `${companyLabel} ${req.ticker} Q${req.quarter} ${req.fiscalYear} earnings call transcript`,
      `${companyLabel} ${req.ticker} Q${req.quarter} ${req.fiscalYear} conference call prepared remarks Q&A transcript`,
    ];

    const candidates = new Map<string, SearchHit>();
    for (const query of queries) {
      try {
        const res = await search.search({
          query,
          maxResults: 6,
          ...(startDate <= endDate ? { startDate, endDate } : {}),
        }, cachePolicy);
        for (const hit of res.data.results) {
          if (isExcludedUrl(hit.url) || RECAP.test(hit.title) || RECAP.test(hit.url)) continue;
          if (!candidates.has(hit.url)) candidates.set(hit.url, hit);
        }
      } catch {
        continue;
      }
    }

    const ranked = [...candidates.values()]
      .map(hit => ({ hit, score: scoreHit(hit, req) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    for (const { hit } of ranked) {
      try {
        const page = await search.fetchContent({ url: hit.url, depth: "advanced" }, cachePolicy);
        const validated = validateWebTranscript(page.data.text, req);
        if (!validated) continue;
        return {
          title: `${req.ticker} Q${req.quarter} FY${req.fiscalYear} earnings call transcript`,
          url: page.data.finalUrl ?? hit.url,
          text: validated,
        };
      } catch {
        continue;
      }
    }

    return null;
  }
}
