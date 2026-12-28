import { z } from "zod";
import { isFreshNews, type NewsEvidence, type NewsFinding } from "../../news-contract.ts";
import type { NewsContext } from "./index.ts";

export const freshnessSchema = z.object({
  sourceId: z.string().trim().min(1).max(4096),
  basis: z.enum(["disclosure", "first_report"]),
  excerpt: z.string().trim().max(300).optional(),
});

type Material = Pick<NewsEvidence, "kind" | "publishedAt" | "url"> & { id: string; text: string };
const timestamp = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

// A reprint can have a fresh feed timestamp while its subject is years old.
// Require a verifiable first-report or contemporaneous disclosure in the actual
// body/excerpt, not merely a newly indexed headline or an upcoming effective date.
function firstReport(text: string, excerpt: string | undefined, publishedAt: string): boolean {
  const fold = (s: string) => s.replace(/\s+/gu, " ").trim().toLowerCase();
  const statement = fold(excerpt ?? "");
  if (statement.length < 8 || !fold(text).includes(statement)) return false;
  if (
    /\b(?:last (?:year|month|week)|earlier this (?:year|month)|previously|retrospective|recap|revisiting|yesterday|ago)\b|去年|上月|上周|此前|回顾|回顧|昨日|昨天|天前/u.test(
      statement,
    )
  )
    return false;
  const date = publishedAt.slice(0, 10);
  for (const m of statement.matchAll(/\b(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/gu)) {
    if ([m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-") < date) return false;
  }
  for (const m of statement.matchAll(
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4}\b/gu,
  )) {
    if (Date.parse(m[0] + " UTC") < Date.parse(date)) return false;
  }
  // An article can quote an earlier scoop ("first reported on Friday"). Its
  // feed timestamp dates the reprint and must not be reused for that earlier report.
  if (/\bfirst (?:reported|disclosed|revealed) (?:on|in|last|by)\b|首(?:次)?(?:披露|报道)于/u.test(statement)) return false;
  return (
    /^(?:exclusive|breaking news)\s*[:-]|\b(?:exclusively reported|first (?:reported|disclosed|revealed)|just announced|has learned)\b|快讯|独家(?:报道|获悉)|首次(?:披露|报道)/u.test(
      statement,
    ) ||
    (/\b(?:today|this morning|this afternoon|this evening)\b|今日|今天|刚刚/u.test(statement) &&
      /\b(?:announced|confirmed|said|signed|filed|agreed|reported|approved|disclosed|issued|ruled|revealed|launched|unveiled|ordered|awarded)\b|宣布|披露|发布|公布|签署|获批|批准|裁定|决定|撤回|澄清/u.test(
        statement,
      ))
  );
}

type Timing = { at: string; source: string; reported: boolean };
type Assessment = { timing: Timing } | { quiet: "unchanged" | "unverified"; reason: string };

export function assessDevelopment(
  context: NewsContext,
  docs: Material[],
  sources: NewsEvidence[],
  proof: z.infer<typeof freshnessSchema> | undefined,
  story: NewsFinding["story"],
  change: string,
): Assessment {
  const { lead, previous } = context;
  const missing = { quiet: "unverified", reason: "没有足够依据确定本次进展的首次公开时间。" } as const;
  const repeat = { quiet: "unchanged", reason: "没有可核对的实质性新进展。" } as const;
  if (!proof) return missing;
  if (previous) {
    const key = (value: string) =>
      value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
    if (
      !story ||
      key(change).length < 4 ||
      !key(story.milestone) ||
      /^(?:无|没有|并无|未见)(?:任何|实质性?)?(?:变化|新进展|增量)/.test(change) ||
      (previous.story && key(story.milestone) === key(previous.story.milestone))
    )
      return repeat;
  }

  const reported = proof.basis === "first_report";
  const article = proof.sourceId === "article";
  const origin = article
    ? { url: lead.url, publishedAt: lead.publishedAt, text: lead.summary, kind: "media" }
    : docs.find((d) => (d.id === proof.sourceId || d.url === proof.sourceId) && sources.some((s) => s.url === d.url));
  if (!origin?.text.trim() || (!reported && origin.kind === "media")) return missing;
  const raw = origin.publishedAt;
  const asOf = Date.parse(context.asOf);
  if (!timestamp.safeParse(raw).success || !Number.isFinite(asOf)) return missing;
  const ms = Date.parse(raw);
  if (ms > asOf || Date.parse(lead.publishedAt) > asOf) return missing;
  if (!isFreshNews({ publishedAt: lead.publishedAt, developmentAt: raw }, asOf)) {
    return { quiet: "unchanged", reason: "本次报道或所述进展已超出最近 24 小时。" };
  }
  if (reported && !firstReport(origin.text, proof.excerpt, raw)) return missing;
  if (previous?.developmentAt && ms <= Date.parse(previous.developmentAt)) return repeat;
  // Date-only records keep their precision. Their conservative lower bound for
  // the age check above is midnight UTC, not the moment we retrieved the page.
  return {
    timing: {
      at: raw.length === 10 ? raw : new Date(ms).toISOString(),
      source: origin.url,
      reported,
    },
  };
}
