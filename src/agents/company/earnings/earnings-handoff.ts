import { z } from "zod";
import type { MaterialRef, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { SecFiling } from "./sec/sec.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { earningsPeriod, resolveEarningsPeriod } from "./expectations.ts";

export const followupSchema = z.object({
  question: z.string().trim().min(1),
  disclosure: z.string().trim().min(1),
  source: z.string().min(1),
});
export type EarningsQuestion = z.infer<typeof followupSchema>;
export type EarningsHandoff = {
  accession: string;
  material: MaterialRef;
  version: number | null;
  hash: string;
  period: string;
  questions: EarningsQuestion[];
};

const SIX_K_EARNINGS_SIGNAL =
  /results of operations|financial results|earnings release|three months ended|quarter ended|half[-\s]year results|selected financial/i;

function isEarningsReleaseCandidate(filing: SecFiling, material: MaterialSnapshot): boolean {
  if (/^8-K(?:\/A)?$/.test(filing.form)) {
    const items = (filing.items || material.filing.items || "").trim();
    return items
      ? /(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(items)
      : material.blocks.some(
          (b) =>
            b.filename === material.filing.primaryDocument &&
            /^\s*item\s+2\.02\b/i.test(b.title + " " + (b.readingText ?? b.text ?? "")),
        );
  }
  if (/^6-K(?:\/A)?$/.test(filing.form)) {
    return material.blocks.some((b) => {
      const docType = material.documents.find((d) => d.id === b.documentId)?.type ?? "";
      return (
        (/^EX-99/i.test(docType) || b.filename === material.filing.primaryDocument) &&
        SIX_K_EARNINGS_SIGNAL.test(b.title + " " + (b.readingText ?? b.text ?? ""))
      );
    });
  }
  return false;
}

export function earningsReleasePeriod(filing: SecFiling, material: MaterialSnapshot): string | null {
  return isEarningsReleaseCandidate(filing, material) ? (earningsPeriod(material) ?? null) : null;
}

export async function resolveEarningsReleasePeriod(
  env: AnalysisEnv,
  filing: SecFiling,
  material: MaterialSnapshot,
): Promise<string | null> {
  if (/^8-K(?:\/A)?$/.test(filing.form)) {
    const items = (filing.items || material.filing.items || "").trim();
    if (items && !/(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(items)) return null;
  } else if (!/^6-K(?:\/A)?$/.test(filing.form)) {
    return null;
  }
  const sync = earningsReleasePeriod(filing, material);
  if (sync) return sync;
  if (!isEarningsReleaseCandidate(filing, material)) {
    // Check older EX-99 disclosures with out-of-line text.
    const hasEx99 = material.documents.some((d) => /^EX-99/i.test(d.type));
    if (!hasEx99 && !/^6-K(?:\/A)?$/.test(filing.form)) return null;
  }
  return resolveEarningsPeriod(env, material);
}

const prefix = (cik: string, period: string) => `filing-earnings-questions:v1:${Number(cik)}:${period}:`;

/** Commit these questions in the same batch as a real, approved release.
 * An unpublished draft can never become a later filing's source. */
export function releaseQuestions(db: D1Database, filing: SecFiling, data: EarningsHandoff, publishedAt: string) {
  if (
    !/^(?:8-K|6-K)(?:\/A)?$/.test(filing.form) ||
    !Number(filing.cik) ||
    !data.questions.length ||
    data.material.ticker !== filing.ticker ||
    data.material.accession !== filing.accessionNumber ||
    data.accession !== filing.accessionNumber ||
    !data.version
  )
    return [];
  return [
    db
      .prepare(
        "INSERT INTO sec_cache (cache_key,payload,fetched_at) VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at",
      )
      .bind(
        prefix(filing.cik, data.period) + data.accession,
        JSON.stringify({
          ...data,
          ticker: filing.ticker,
          filedAt: filing.filingDate,
          acceptedAt: filing.acceptedAt ?? null,
        }),
        publishedAt,
      ),
  ];
}

export async function latestEarningsHandoff(env: AnalysisEnv, filing: SecFiling): Promise<EarningsHandoff | null> {
  if (!/^(?:10-[QK]|20-F|40-F)(?:\/A)?$/.test(filing.form) || !filing.reportDate) return null;
  const key = prefix(filing.cik, filing.reportDate);
  const row = await env
    .DB!.prepare(
      `SELECT c.payload FROM sec_cache c
    JOIN analysis_artifacts a ON a.artifact_id='filing-report:'||?||':'||json_extract(c.payload,'$.accession')
    AND a.published_version=json_extract(c.payload,'$.version') AND a.published_hash=json_extract(c.payload,'$.hash')
    WHERE c.cache_key>=? AND c.cache_key<? AND json_extract(c.payload,'$.ticker')=?
      AND julianday(a.published_at)<julianday(?)
      AND (json_extract(c.payload,'$.filedAt')<? OR
        (json_extract(c.payload,'$.filedAt')=? AND julianday(json_extract(c.payload,'$.acceptedAt')) < julianday(?)))
    ORDER BY json_extract(c.payload,'$.filedAt') DESC,json_extract(c.payload,'$.acceptedAt') DESC,c.fetched_at DESC,c.cache_key DESC LIMIT 1`,
    )
    .bind(
      filing.ticker,
      key,
      key + "\uffff",
      filing.ticker,
      filing.acceptedAt || filing.filingDate,
      filing.filingDate,
      filing.filingDate,
      filing.acceptedAt ?? "",
    )
    .first<{ payload: string }>();
  if (!row) return null;
  const { accession, material, version, hash, period, questions } = JSON.parse(row.payload) as EarningsHandoff;
  return period === filing.reportDate &&
    material?.ticker === filing.ticker &&
    material.accession === accession &&
    questions?.length
    ? { accession, material, version, hash, period, questions }
    : null;
}
