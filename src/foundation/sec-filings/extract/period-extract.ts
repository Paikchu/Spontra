import { STATEMENT_ANALYSIS_VERSION } from "../../financials/statement-analysis-contract.ts";
import { readFindingFundamentals, type FindingData } from "../../../lib/findings-runtime.ts";
import { isSecUrl } from "../../sec-archive/sec-sources.ts";
import { requireDb } from "../../../core.ts";
import { readMapDerived } from "../../financials/data/derived.ts";
import { readCompletePublicationForTicker } from "../../financials/data/publication.ts";
import { buildLedger, type LedgerSource, type Ledger } from "./ledger.ts";
import { getSecFundamentals } from "../../financials/fundamentals/sec-fundamentals.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { sha256 } from "../../../lib/sha256.ts";
import { D1SecRepository } from "../sec/d1.ts";

export const EXTRACT_VERSION = "period-extract.v1";
export const EXTRACT_INPUT_VERSION = `${EXTRACT_VERSION}:${STATEMENT_ANALYSIS_VERSION}:full-data.v1`;
export const periodExtractKey = (ticker: string) => `period-extract:v1:${ticker}`;

export type PeriodExtract = { schemaVersion: "period-extract.v1"; ticker: string; periodEnd: string; generatedAt: string; data: FindingData; ledger: Ledger; fingerprint: string };

export function extractFingerprint(ticker: string, periodEnd: string, data: FindingData, ledger: Ledger) {
  // The ledger is a subset. Corrections to older lines or their sources must
  // refresh the stored data even when the summary does not change.
  return sha256(JSON.stringify({
    version: EXTRACT_INPUT_VERSION, ticker, periodEnd, data: { ...data, history: data.history?.quarters ?? null }, ledger,
  }));
}

export async function buildPeriodExtract(env: AnalysisEnv, ticker: string, now = new Date()): Promise<PeriodExtract | null> {
  const db = requireDb(env);
  const publication = await readCompletePublicationForTicker(db, ticker);
  const flow = publication.status === "ready" ? publication.flow : null;
  const newest = [...flow?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  if (!flow || !newest) return null;
  const snapshot = await readMapDerived(db, flow);
  if (!snapshot) return null;
  const quarters = [...new Map([...(snapshot.reports?.quarters ?? []), ...flow.quarters].map(q => [q.periodEnd, q])).values()];
  const { capital, release } = snapshot;
  const fundamentals = await getSecFundamentals(db, { ticker, periodCount: 12, release }).then(r => readFindingFundamentals(r, ticker)).catch(() => null);
  const data: FindingData = { quarters, history: publication.history ?? null, capital, fundamentals, ...(release ? { release } : {}) };
  const sources = new Map<string, LedgerSource>();
  for (const q of quarters) for (const s of q.sources) if (isSecUrl(s.url) && !sources.has(s.id)) sources.set(s.id, { id: s.id, title: s.title, url: s.url, kind: "sec", publishedAt: s.publishedAt ?? null });
  if (release) sources.set(release.accession, { id: release.accession, title: release.form + " earnings release", url: release.url, kind: "sec", publishedAt: release.filedAt });
  const ledger = buildLedger(data, newest.periodEnd, [...sources.values()].slice(0, 40));
  const fingerprint = await extractFingerprint(ticker, newest.periodEnd, data, ledger);
  return { schemaVersion: EXTRACT_VERSION, ticker, periodEnd: newest.periodEnd, generatedAt: now.toISOString(), data, ledger, fingerprint };
}

export async function readPeriodExtract(db: D1Database, ticker: string): Promise<PeriodExtract | null> {
  const stored = (await new D1SecRepository(db).getCache<PeriodExtract>(periodExtractKey(ticker)).catch(() => null))?.payload;
  return stored?.schemaVersion === EXTRACT_VERSION && stored.ticker === ticker ? stored : null;
}
