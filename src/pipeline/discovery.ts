import { isEarningsFiling } from "../foundation/sec-filings/sec/sec.ts";
import { acceptanceTime } from "../foundation/sec-filings/sec/chronology.ts";
import { isProspectusSupplement } from "../foundation/sec-filings/sec-events/events-runtime.ts";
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

const REMEMBERED = 200;

const COLLECTED = (f: { form: string; items: string }) => collectedForm(f.form, f.items);
const CURRENT = (f: { form: string }) => archivedForm(f.form);


type Filing = { accession: string; form: string; items: string; filingDate: string; reportDate: string; primaryDocument: string; acceptedAt?: string };

function recentFilings(payload: unknown): Filing[] {
  const recent = (payload as { filings?: { recent?: Record<string, unknown[]> } } | null)?.filings?.recent;
  if (!recent || !Array.isArray(recent.accessionNumber)) return [];
  const column = (name: string, i: number) => String((recent[name] as unknown[] | undefined)?.[i] ?? "");
  return recent.accessionNumber.map((_, i) => ({
    accession: column("accessionNumber", i), form: column("form", i).trim(), items: column("items", i), filingDate: column("filingDate", i),
    reportDate: column("reportDate", i), primaryDocument: column("primaryDocument", i).replace(/^xsl[\w.-]+\//i, ""), acceptedAt: column("acceptanceDateTime", i) || undefined,
  })).filter(f => /^\d{10}-\d{2}-\d{6}$/.test(f.accession));
}

function annualForm(payload: unknown): string | null {
  const forms = (payload as { filings?: { recent?: { form?: unknown[] } } } | null)?.filings?.recent?.form;
  const form = Array.isArray(forms) ? forms.map(String).find(f => /^(?:10-K|20-F|40-F)(?:\/A)?$/.test(f)) : undefined;
  return form ? form.replace(/\/A$/, "") : null;
}

export async function runSecDiscovery(env: AnalysisEnv, now = new Date(), fetcher: typeof fetch = fetch, options: { activityOnly?: boolean } = {}) {
  const db = env.DB!;
  const repository = new D1SecRepository(db);
  const listings = edgarListings(env, { fetcher });
  const pauses = await scheduledAnalysisPauses(db);
  const result = { paused: [] as string[], checked: 0, discovered: [] as string[], baseline: [] as string[], bootstrapped: [] as string[], unknown: [] as string[], failed: [] as string[] };
  let directory: Promise<Record<string, string>> | null = null;
  const ciks = () => directory ??= issuerDirectory(db, listings, now).then(entries => Object.fromEntries(entries.filter(e => e[3]).map(e => [e[0], e[3]])));
  if (!options.activityOnly) await Promise.all([ciks().catch(() => undefined), refreshListings(db, fetcher, now).catch(() => undefined)]);
  for (const ticker of await scopeTickers(env, options.activityOnly ? "filings" : "map")) {
    const announcing = pauses.pausedAt(ticker) === null;
    if (!announcing) result.paused.push(ticker);
    let cik = await knownCik(db, ticker);
    if (options.activityOnly && (!announcing || !cik)) continue;
    let bootstrap = false;
    if (!cik) {
      const listed = await ciks().then(d => ({ cik: d[ticker] ?? null, read: true })).catch(() => ({ cik: null, read: false }));
      cik = listed.cik; bootstrap = cik !== null;
      if (!cik && listed.read) await repository.setCache(`sec:financial-discovery-failure:v1:${ticker}`, { reason: "SEC_ISSUER_NOT_FOUND" }, now.toISOString()).catch(() => undefined);
    }
    if (!cik) { result.unknown.push(ticker); continue; }
    try {
      const submissions = await listings.submissions(cik) as { fiscalYearEnd?: unknown; name?: unknown; filings?: {files?: {name?: string}[]} } | null;
      const filings = recentFilings(submissions);
      if (!filings.length) throw new Error("EMPTY_SUBMISSIONS");
      const previous = (await repository.getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;
      const at = now.toISOString();
      if (previous && previous.checkedAt > at) continue;
      const known = new Set(previous?.accessions ?? []);
      const remembered = filings.slice(0, REMEMBERED);
      // Bridge a burst larger than the normal discovery window.
      const overlap = filings.findIndex(f => known.has(f.accession));
      const candidates = overlap >= REMEMBERED ? filings.slice(0, overlap) : remembered;
      const fresh = previous && !previous.baselinePending && announcing ? candidates.filter(f => !known.has(f.accession) && f.form && f.form.length <= 64) : [];
      // Seed recent notices once on upgrade, without sending historical alerts.
      const seed = announcing && !previous?.activityV1 ? remembered.filter(f =>
        f.form && !fresh.includes(f) && (!isEarningsFiling(f) || /^6-K/.test(f.form)) &&
        Date.parse(f.acceptedAt || f.filingDate) >= now.getTime() - 48 * 3600_000) : [];
      if (options.activityOnly && (!previous || !fresh.length)) {
        result.checked++;
        continue;
      }
      const activity = [];
      const history: Filing[] = [];
      let historyPage = previous?.briefPage;
      const scope = env.SEC_BRIEF_BACKFILL?.split(",").map(s => s.trim().toUpperCase()) ?? [];
      if (announcing && !options.activityOnly && (scope.includes(ticker) || scope.includes("*"))) {
        // The existing ledger is also the cursor. Never restart a historical publication.
        const tracked = await db.prepare(`SELECT accession id FROM sec_activity WHERE ticker=?
          UNION SELECT accession_number id FROM research_current_publications WHERE ticker=? AND skill_id='earnings'`)
          .bind(ticker,ticker).all<{id:string}>();
        const skip = new Set([...tracked.results.map(r=>r.id), ...fresh.map(f=>f.accession), ...seed.map(f=>f.accession)]);
        const visible = (await repository.getCache<{events?:{id:string}[]}>(`events:v1:${ticker}`))?.payload.events ?? [];
        const front = new Set(visible.map(e=>e.id));
        const backlog = filings.filter(f=>f.form && f.form.length<=64 && !skip.has(f.accession));
        backlog.sort((a,b)=>Number(front.has(b.accession))-Number(front.has(a.accession)));
        history.push(...backlog.slice(0,3));
        if (!history.length) {
          const pages = (submissions?.filings?.files ?? []).flatMap(file =>
            typeof file.name === "string" && /^CIK\d+-submissions-\d+\.json$/.test(file.name) ? [file.name] : []);
          const current = historyPage && pages.includes(historyPage) ? historyPage : pages[0];
          if (current && historyPage !== "done") {
            try {
              const older = recentFilings({filings:{recent: await listings.submissions(cik,current)}});
              const batch = older.filter(f=>f.form && f.form.length<=64 && !skip.has(f.accession));
              history.push(...batch.slice(0,3));
              historyPage = batch.length>3 ? current : pages[pages.indexOf(current)+1] ?? "done";
            } catch {
              console.warn("SEC history page deferred",ticker,current);
            }
          }
        }
      }
      for (const filing of [...fresh, ...seed, ...history]) {
        const root = secArchiveRoot(Number(cik), filing.accession);
        const primaryDocument = /^[\w.-]+$/.test(filing.primaryDocument) && !/^\.{1,2}$/.test(filing.primaryDocument)
          ? filing.primaryDocument : filing.accession + ".txt";
        const material = { ticker, accession: filing.accession, cik,
          form: filing.form, filedAt: filing.filingDate, reportDate: filing.reportDate,
          items: filing.items, acceptedAt: acceptanceTime(filing.acceptedAt),
          companyName: typeof submissions?.name === "string" ? submissions.name : ticker,
          primaryDocument, documentUrl: secArchiveDocumentUrl(root, primaryDocument),
          indexUrl: secArchiveDocumentUrl(root, filing.accession + "-index.htm") };
        // A failed request leaves a durable row. The repair scan below retries it independently.
        try { await requestFilingMaterial(env, material); }
        catch { console.warn("SEC material request deferred",ticker,filing.accession); }
        activity.push(db.prepare(`INSERT OR IGNORE INTO sec_activity
          (ticker, accession, filing, filed_at, accepted_at, financial, notify, historical)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(ticker, filing.accession, JSON.stringify(material), filing.filingDate,
          material.acceptedAt ?? null, Number(/^(10-Q|10-K|20-F|40-F)$/.test(filing.form)), Number(fresh.includes(filing)), Number(history.includes(filing))));
      }
      if (announcing && !options.activityOnly) {
        const missing = await db.prepare(`SELECT a.filing FROM sec_activity a LEFT JOIN sec_cache m
          ON m.cache_key='filing-material:state:v1:'||a.ticker||':'||a.accession
          WHERE a.ticker=? AND a.summary IS NULL AND m.cache_key IS NULL ORDER BY a.historical,a.filed_at DESC LIMIT 3`)
          .bind(ticker).all<{filing:string}>();
        for (const row of missing.results) await requestFilingMaterial(env, JSON.parse(row.filing)).catch(()=>null);
      }
      const collectable = filings.filter(COLLECTED).slice(0, 20);
      const collected = collectable.filter(f => /^[\w.-]+\.html?$/i.test(f.primaryDocument)).map(f => ({ accession: f.accession, form: f.form, filedAt: f.filingDate,
        reportDate: /^\d{4}-\d{2}-\d{2}$/.test(f.reportDate) ? f.reportDate : null,
        url: secArchiveDocumentUrl(secArchiveRoot(Number(cik), f.accession), f.primaryDocument) }));
      // Only fall back after the dedicated financial run has actually failed.
      // Leave cancelled, manual, in-flight and previously published work alone.
      const fallback = db.prepare(`UPDATE sec_activity SET fallback=1
        WHERE ticker=? AND financial=1 AND fallback=0 AND summary IS NULL
        AND NOT EXISTS (SELECT 1 FROM research_current_publications c
          WHERE c.subject_key='earnings:'||sec_activity.ticker||':'||sec_activity.accession)
        AND (SELECT r.status='failed' AND r.trigger_mode='auto' FROM research_runs r
          WHERE r.subject_key='earnings:'||sec_activity.ticker||':'||sec_activity.accession
          ORDER BY r.created_at DESC LIMIT 1)`).bind(ticker);
      await db.batch([
        ...activity,
        ...(announcing ? [fallback, outboxStatement(db, { type: "activity.indexed", ticker, cik }, at,
          { sql: "changes()>0", binds: [] })] : []),
        ...(activity.length ? [outboxStatement(db, { type: "activity.indexed", ticker, cik }, at)] : []),
        db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
          .bind(discoveryStateKey(ticker), JSON.stringify({ cik, briefPage: historyPage, activityV1: announcing || previous?.activityV1, accessions: announcing ? remembered.map(f => f.accession) : previous?.accessions ?? [], baselinePending: !announcing && (!previous || previous.baselinePending === true), checkedAt: at, collectable: collectable.map(f => f.accession), collected,
            fiscalYearEnd: typeof submissions?.fiscalYearEnd === "string" && /^\d{4}$/.test(submissions.fiscalYearEnd) ? submissions.fiscalYearEnd : null,
            name: typeof submissions?.name === "string" && submissions.name.trim() ? submissions.name.trim() : null, annualForm: annualForm(submissions),
            current: [...filings.filter(f => reportedForm(f.form)).slice(0, 40), ...filings.filter(f => isProspectusSupplement(f.form)).slice(0, 40)].map(f => ({ accession: f.accession, form: f.form, items: f.items, filingDate: f.filingDate, reportDate: f.reportDate, document: f.primaryDocument, acceptedAt: f.acceptedAt })) } satisfies DiscoveryState), at),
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
      if (error instanceof Error && error.message === "SEC_ACCESS_PAUSED") break;
    }
  }
  if (!result.checked && result.failed.length) throw new Error(`SEC discovery read no company (${result.failed.length} failed)`);
  return result;
}
