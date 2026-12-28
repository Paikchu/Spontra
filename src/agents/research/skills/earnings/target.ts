import { readFilingMaterialState, requestFilingMaterial } from "../../../../foundation/filing-material/store.ts";
import { D1SecRepository } from "../../../../foundation/sec-filings/index.ts";
import { sha256 } from "../../../../lib/sha256.ts";

export class EarningsInputError extends Error {}

export async function earningsTarget(db: D1Database, ticker: string, accession?: string | null) {
  const repo = new D1SecRepository(db);
  const filing = accession
    ? await repo.getPublicFiling(ticker, accession)
    : await repo.latestEarningsReport(ticker);
  if (!filing) return null;

  const env = { DB: db };
  const material = await readFilingMaterialState(env, ticker, filing.accessionNumber)
    ?? await requestFilingMaterial(env, {
      ticker, cik: filing.cik, accession: filing.accessionNumber, form: filing.form,
      filedAt: filing.filingDate, acceptedAt: filing.acceptedAt, reportDate: filing.reportDate,
      items: filing.items, companyName: filing.companyName, primaryDocument: filing.primaryDocument,
      documentUrl: filing.documentUrl, indexUrl: filing.indexUrl,
    });
  if (material.status !== "ready") return { filing, status: material.status, fingerprint: null };
  const transcript = await db.prepare(
    `SELECT id, content FROM company_transcripts
     WHERE ticker = ? AND status = 'ready' AND content IS NOT NULL
       AND (accession = ? OR (period_end = ? AND period_end <> ''))
     ORDER BY CASE WHEN accession = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
  ).bind(ticker, filing.accessionNumber, filing.reportDate || null, filing.accessionNumber).first<{ id: string; content: string }>();
  const fingerprint = await sha256(JSON.stringify({
    skill: "earnings", ticker, accession: filing.accessionNumber,
    materialVersion: material.ref.version, transcriptId: transcript?.id ?? null,
    ...(transcript ? { transcriptHash: await sha256(transcript.content) } : {}),
  }));
  return { filing, status: material.status, fingerprint };
}
