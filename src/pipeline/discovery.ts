import { isOfferingForm, isProspectusSupplement, isProxyForm } from "../foundation/sec-filings/sec-events/events-runtime.ts";
import { issuerDirectory, refreshListings } from "../lib/catalog/issuer-directory.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../foundation/sec-archive/sec-sources.ts";
import { edgarListings } from "../foundation/sec-archive/index.ts";
import { archivedForm, collectedForm, reportedForm } from "./filing-forms.ts";
import type { AnalysisEnv } from "../operations.ts";
import { D1SecRepository } from "../foundation/sec-filings/sec/d1.ts";
import { knownCik } from "./identity.ts";
import { outboxStatement } from "./outbox.ts";
import { scopeTickers } from "./router.ts";
import { scheduledAnalysisPauses } from "./scheduled-analysis.ts";
import { requestFilingMaterial } from "../foundation/filing-material/index.ts";

import { discoveryStateKey, type DiscoveryState } from "../foundation/sec-archive/discovery-state.ts";
export { discoveryStateKey, type DiscoveryState, type DiscoveredFiling, type CollectableFiling } from "../foundation/sec-archive/discovery-state.ts";

const ANNOUNCED = (form: string) => /^(?:10-[QK]|20-F|40-F|6-K|8-K|4)(?:\/A)?$/.test(form) || isOfferingForm(form) || isProxyForm(form);
const REMEMBERED = 200;

const COLLECTED = (f: { form: string; items: string }) => collectedForm(f.form, f.items);
const CURRENT = (f: { form: string }) => archivedForm(f.form);


type Filing = { accession: string; form: string; items: string; filingDate: string; reportDate: string; primaryDocument: string; acceptedAt?: string };

function recentFilings(payload: unknown): Filing[] {
  const recent = (payload as { filings?: { recent?: Record<string, unknown[]> } } | null)?.filings?.recent;
  if (!recent || !Array.isArray(recent.accessionNumber)) return [];
  const column = (name: string, i: number) => String((recent[name] as unknown[] | undefined)?.[i] ?? "");
  return recent.accessionNumber.map((_, i) => ({
    accession: column("accessionNumber", i), form: column("form", i), items: column("items", i), filingDate: column("filingDate", i),
    reportDate: column("reportDate", i), primaryDocument: column("primaryDocument", i), acceptedAt: column("acceptanceDateTime", i) || undefined,
  })).filter(f => /^\d{10}-\d{2}-\d{6}$/.test(f.accession));
}

function annualForm(payload: unknown): string | null {
  const forms = (payload as { filings?: { recent?: { form?: unknown[] } } } | null)?.filings?.recent?.form;
  const form = Array.isArray(forms) ? forms.map(String).find(f => /^(?:10-K|20-F|40-F)(?:\/A)?$/.test(f)) : undefined;
  return form ? form.replace(/\/A$/, "") : null;
}

export async function runSecDiscovery(env: AnalysisEnv, now = new Date(), fetcher: typeof fetch = fetch) {
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const listings = edgarListings(env, { fetcher });
  const pauses = await scheduledAnalysisPauses(db);
  const result = { paused: [] as string[], checked: 0, discovered: [] as string[], baseline: [] as string[], bootstrapped: [] as string[], unknown: [] as string[], failed: [] as string[] };
  let directory: Promise<Record<string, string>> | null = null;
  const ciks = () => directory ??= issuerDirectory(db, listings, now).then(entries => Object.fromEntries(entries.filter(e => e[3]).map(e => [e[0], e[3]])));
  await Promise.all([ciks().catch(() => undefined), refreshListings(db, fetcher, now).catch(() => undefined)]);
  for (const ticker of await scopeTickers(env, "map")) {
    const announcing = pauses.pausedAt(ticker) === null;
    if (!announcing) result.paused.push(ticker);
    let cik = await knownCik(db, ticker);
    let bootstrap = false;
    if (!cik) {
      const listed = await ciks().then(d => ({ cik: d[ticker] ?? null, read: true })).catch(() => ({ cik: null, read: false }));
      cik = listed.cik; bootstrap = cik !== null;
      if (!cik && listed.read) await repository.setCache(`sec:financial-discovery-failure:v1:${ticker}`, { reason: "SEC_ISSUER_NOT_FOUND" }, now.toISOString()).catch(() => undefined);
    }
    if (!cik) { result.unknown.push(ticker); continue; }
    try {
      const submissions = await listings.submissions(cik) as { fiscalYearEnd?: unknown; name?: unknown } | null;
      const filings = recentFilings(submissions);
      if (!filings.length) throw new Error("EMPTY_SUBMISSIONS");
      const previous = (await repository.getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;
      const at = now.toISOString();
      const known = new Set(previous?.accessions ?? []);
      const remembered = filings.slice(0, REMEMBERED);
      const fresh = previous && !previous.baselinePending && announcing ? remembered.filter(f => !known.has(f.accession) && ANNOUNCED(f.form)) : [];
      for (const filing of fresh) {
        const root = secArchiveRoot(Number(cik), filing.accession);
        await requestFilingMaterial(env, { ticker, accession: filing.accession, cik,
          form: filing.form, filedAt: filing.filingDate, reportDate: filing.reportDate,
          items: filing.items, ...(filing.acceptedAt ? {acceptedAt:filing.acceptedAt} : {}),
          companyName: typeof submissions?.name === "string" ? submissions.name : ticker,
          primaryDocument: filing.primaryDocument, documentUrl: secArchiveDocumentUrl(root, filing.primaryDocument),
          indexUrl: secArchiveDocumentUrl(root, `${filing.accession}-index.htm`) });
      }
      const collectable = filings.filter(COLLECTED).slice(0, 20);
      const collected = collectable.filter(f => /^[\w.-]+\.html?$/i.test(f.primaryDocument)).map(f => ({ accession: f.accession, form: f.form, filedAt: f.filingDate,
        reportDate: /^\d{4}-\d{2}-\d{2}$/.test(f.reportDate) ? f.reportDate : null,
        url: secArchiveDocumentUrl(secArchiveRoot(Number(cik), f.accession), f.primaryDocument) }));
      await db.batch([
        db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
          .bind(discoveryStateKey(ticker), JSON.stringify({ cik, accessions: announcing ? remembered.map(f => f.accession) : previous?.accessions ?? [], baselinePending: !announcing && (!previous || previous.baselinePending === true), checkedAt: at, collectable: collectable.map(f => f.accession), collected,
            fiscalYearEnd: typeof submissions?.fiscalYearEnd === "string" && /^\d{4}$/.test(submissions.fiscalYearEnd) ? submissions.fiscalYearEnd : null,
            name: typeof submissions?.name === "string" && submissions.name.trim() ? submissions.name.trim() : null, annualForm: annualForm(submissions),
            current: [...filings.filter(f => reportedForm(f.form)).slice(0, 40), ...filings.filter(f => isProspectusSupplement(f.form)).slice(0, 40)].map(f => ({ accession: f.accession, form: f.form, items: f.items, filingDate: f.filingDate, reportDate: f.reportDate, document: f.primaryDocument, acceptedAt: f.acceptedAt })) } satisfies DiscoveryState), at),
        ...fresh.filter(f=>reportedForm(f.form)).map(f=>db.prepare(
          "INSERT OR IGNORE INTO filing_analyses(ticker,accession_number,form,filed_at,profile,status,updated_at) " +
          "SELECT ?,?,?,?,?, 'registered',? WHERE NOT EXISTS (SELECT 1 FROM sec_filing_summaries WHERE ticker=? AND accession_number=?) " +
          "AND NOT EXISTS (SELECT 1 FROM sec_cache c,json_each(c.payload) a WHERE c.cache_key=? AND a.value=?)")
          .bind(ticker,f.accession,f.form,f.filingDate,/^(?:8-K|6-K)/.test(f.form)?"current":"periodic",at,ticker,f.accession,"filing-cutover:v1:"+ticker,f.accession)),
        ...fresh.reverse().map(f => outboxStatement(db, { type: "filing.discovered", ticker, cik, detail: { form: f.form, items: f.items, accession: f.accession } }, at)),
        ...(bootstrap && announcing ? [outboxStatement(db, { type: "company.added", ticker, cik }, at), outboxStatement(db, { type: "collection.requested", ticker, cik }, at)] : []),
        ...(announcing && (!previous || previous.baselinePending || !previous.current) && filings.some(CURRENT) ? [outboxStatement(db, { type: "archive.requested", ticker, cik }, at)] : []),
      ]);
      if (bootstrap && announcing) result.bootstrapped.push(ticker);
      if (!previous) result.baseline.push(ticker);
      result.discovered.push(...fresh.map(f => `${ticker}:${f.form}:${f.accession}`));
      result.checked++;
    } catch (error) {
      console.error(JSON.stringify({ event: "sec-discovery", ticker, error: error instanceof Error ? error.message : String(error) }));
      result.failed.push(ticker);
    }
  }
  if (!result.checked && result.failed.length) throw new Error(`SEC discovery read no company (${result.failed.length} failed)`);
  return result;
}
