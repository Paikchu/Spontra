import type { DisclosureArchiveEnv } from "../../../../foundation/financials/data/disclosure-audit.ts";
import { nodeText, parseMarkup } from "../../../../foundation/financials/runtime/disclosure-extraction.ts";
import { edgarArchiveCik } from "../../../../foundation/sec-archive/sec-sources.ts";
import { cacheKeyPrefixRange } from "../../../../foundation/storage/sec-cache.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { MergedFilingEntry } from "../quarter-merge.ts";

const months = "january february march april may june july august september october november december".split(" ");
const day = 86_400_000;

function readDate(text: string): string | null {
  const match = /^([A-Za-z]+) (\d{1,2}),? (20\d{2})$/.exec(text);
  if (!match) return null;
  const month = months.indexOf(match[1]!.toLowerCase());
  if (month < 0) return null;
  const date = new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
  return date.getUTCMonth() === month ? date.toISOString().slice(0,10) : null;
}

/** Some older SEC records are missing the Items index. Require the primary
 * document itself to name both the announcement day and the quarter it covered. */
export function announcementInReport(html: string, filedAt: string): { end: string; announcement: string } | null {
  const body = nodeText(parseMarkup(html).root, { blocks:true, documentTextMode:true }).replace(/\s+/g," ");
  for (const section of body.split(/\bitem\s+2\.02\b/i).slice(1)) {
    const text = section.slice(0,740).split(/\bitem\s+\d+\.\d+\b/i)[0]!;
    const on = /\bon ([a-z]+ \d{1,2},? 20\d{2})\b/i.exec(text);
    if (!on) continue;
    const statement = text.slice(on.index, on.index+520);
    if (/preliminary|restatement|guidance only/i.test(statement) || !/\b(issued|reported|announced|released)\b/i.test(statement)
      || !/\bresults\b/i.test(statement) || !/\b(?:quarter|three months)\b/i.test(statement)) continue;
    const ended = /\bended ([a-z]+ \d{1,2},? 20\d{2})\b/i.exec(statement);
    const end = ended && readDate(ended[1]!), announcement = readDate(on[1]!);
    if (end && announcement && end <= announcement && announcement <= filedAt
      && Date.parse(filedAt) - Date.parse(end) <= 120 * day) return { end, announcement };
  }
  return null;
}

type Candidate = { accession: string; date: string; url: string; key: string; hash: string };

/** Historical feed reads are bounded and archive-only. Neither collection nor
 * report generation is started here. A failed read leaves the formal filing date. */
export async function archivedReleaseDates(env: DisclosureArchiveEnv, ticker: string, page: MergedFilingEntry[]) {
  const targets = page.flatMap(({filing,reportBundle: bundle,isEarningsReport}) => {
    if (!isEarningsReport || !bundle || !Number(filing.cik)
      || !bundle.sources.some(s => /^(10-Q|10-K)$/.test(s.form))
      || bundle.sources.some(s => s.disclosureKind === "earnings-release" && /^(8-K|6-K)$/.test(s.form))) return [];
    return [{ end:bundle.periodEnd, through:filing.filingDate, cik:Number(filing.cik) }];
  });
  const days = new Map<string,string>();
  if (!targets.length) return days;
  const range = cacheKeyPrefixRange("sec:disclosure-audit:v1:" + ticker + ":");
  const {results} = await env.DB.prepare(
    "SELECT json_extract(payload,'$.source.accessionNumber') accession,json_extract(payload,'$.source.filedAt') date," +
    "json_extract(payload,'$.source.documentUrl') url,json_extract(payload,'$.rawKey') key,json_extract(payload,'$.contentSha256') hash " +
    "FROM sec_cache WHERE cache_key>=? AND cache_key<? AND json_extract(payload,'$.source.ticker')=? " +
    "AND json_extract(payload,'$.source.form')='8-K' AND json_extract(payload,'$.sourceBytes') BETWEEN 1 AND 196608 " +
    "AND EXISTS (SELECT 1 FROM json_each(?) p WHERE json_extract(payload,'$.source.filedAt') " +
    "BETWEEN json_extract(p.value,'$.end') AND json_extract(p.value,'$.through')) ORDER BY date DESC,accession DESC LIMIT 12")
    .bind(...range,ticker,JSON.stringify(targets)).all<Candidate>();
  await Promise.all(results.map(async row => {
    try {
      const cik = edgarArchiveCik(row.url);
      if (!cik || !targets.some(t => t.cik === cik) || !row.key.startsWith("financial-disclosures/")
        || !row.url.includes("/" + row.accession.replaceAll("-","") + "/")
        || !row.key.endsWith("/" + ticker + "/" + row.accession + "/" + await sha256(row.url) + "/" + row.hash + "/source.html")) return;
      const object = await env.SEC_FILINGS.get(row.key);
      if (!object) return;
      const html = await object.text();
      if (await sha256(html) !== row.hash) return;
      const match = announcementInReport(html,row.date);
      if (!match || !targets.some(t => t.cik === cik && t.end === match.end && row.date <= t.through)) return;
      const seen = days.get(match.end);
      if (!seen || match.announcement < seen) days.set(match.end,match.announcement);
    } catch { /* This optional source must not delay publication of a readable report. */ }
  }));
  return days;
}
