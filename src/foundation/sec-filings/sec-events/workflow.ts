import { acceptanceTime, newestDisclosure } from "../sec/chronology.ts";
import type { CompanyEvent, EventExhibit, EventForm, EventsPublication, InsiderTransaction } from "./events-contract.ts";
import { annotateEvent, eventImportance, classifyEvent, EVENT_FORMS, filingDocumentTitle, indexPrimaryDescription, isInsiderForm, isOfferingForm, isProxyForm, parseItems, readEventsPublication } from "./events-runtime.ts";
import type { SecCronEnv } from "../../../core.ts";
import { knownCik } from "../../../pipeline/identity.ts";
import { outboxStatement } from "../../../pipeline/outbox.ts";
import { D1SecRepository, filingIndexInsert } from "../sec/d1.ts";
import { edgarListings } from "../../sec-archive/index.ts";
import { disclosureAuditPrefix } from "../../financials/data/disclosure-audit.ts";
import { cacheKeyPrefixRange } from "../../storage/sec-cache.ts";
import { parseSecSubmissions, type SecFilingFeed } from "../sec/sec.ts";
import { parseSecArchiveDocumentUrl, secArchiveDocumentUrl, secArchiveRoot } from "../../sec-archive/sec-sources.ts";
import { form4XmlUrl, normalizeCik, parseForm4 } from "./form4.ts";
import { eventsCacheKey, exhibitsCacheKey, insiderCacheKey } from "./read.ts";

type EventsSweepEnv = Pick<SecCronEnv, "DB" | "SEC_DATA_TICKERS" | "SEC_AI_TICKERS" | "SEC_AI_ENABLED"> & { SEC_USER_AGENT: string; EVENTS_ENABLED?: string };

const REFRESH_MS = 6 * 60 * 60_000;
const WINDOW_MONTHS = 24;
const LIMITS = { insiderReads: 8, exhibitReads: 6, currentReports: 80, insiderFilings: 160, offerings: 20, proxies: 6 };
const LISTED_FORMS = new Set<string>(EVENT_FORMS);

export type RawEventFiling = {
  form: EventForm; accessionNumber: string; filingDate: string; acceptedAt?: string; reportDate: string; items: string; description: string; primaryDocument: string; archiveRoot: string;
};

const asRecord = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const asArray = (v: unknown): unknown[] => Array.isArray(v) ? v : [];

function parseEventSubmissions(payload: unknown, cikNumber: number, now: Date): RawEventFiling[] {
  const recent = asRecord(asRecord(asRecord(payload)?.filings)?.recent);
  if (!recent) return [];
  const column = (name: string) => asArray(recent[name]);
  const accessions = column("accessionNumber"), forms = column("form"), filingDates = column("filingDate"), reportDates = column("reportDate");
  const accepted = column("acceptanceDateTime");
  const primaries = column("primaryDocument"), descriptions = column("primaryDocDescription"), items = column("items");
  const cutoff = new Date(now); cutoff.setUTCMonth(cutoff.getUTCMonth() - WINDOW_MONTHS);
  const floor = cutoff.toISOString().slice(0, 10);
  const filings: RawEventFiling[] = [];
  for (let i = 0; i < accessions.length; i++) {
    const form = String(forms[i] ?? "") as EventForm, accessionNumber = String(accessions[i] ?? ""), filingDate = String(filingDates[i] ?? "");
    if (!LISTED_FORMS.has(form) || !accessionNumber || !/^\d{4}-\d{2}-\d{2}$/.test(filingDate) || filingDate < floor) continue;
    filings.push({
      form, accessionNumber, filingDate, acceptedAt: acceptanceTime(accepted[i]), reportDate: String(reportDates[i] ?? ""), items: String(items[i] ?? ""), description: String(descriptions[i] ?? ""),
      primaryDocument: String(primaries[i] ?? ""), archiveRoot: secArchiveRoot(cikNumber, accessionNumber),
    });
  }
  filings.sort(newestDisclosure);
  const insider = filings.filter(f => isInsiderForm(f.form)).slice(0, LIMITS.insiderFilings);
  const offerings = filings.filter(f => isOfferingForm(f.form)).slice(0, LIMITS.offerings);
  const proxies = filings.filter(f => isProxyForm(f.form)).slice(0, LIMITS.proxies);
  const current = filings.filter(f => /^(?:8|6)-K/.test(f.form)).slice(0, LIMITS.currentReports);
  return [...current, ...offerings, ...proxies, ...insider].sort(newestDisclosure);
}

export function parseExhibitIndex(html: string, archiveRoot: string): EventExhibit[] {
  const out: EventExhibit[] = [];
  const row = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;
  while ((match = row.exec(html))) {
    const cells = [...match[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(c => c[1]);
    if (cells.length < 4) continue;
    const type = cells[3].replace(/<[^>]+>/g, "").trim().toUpperCase();
    if (!/^EX-(?!101)\d+(?:\.\d+)?$/.test(type)) continue;
    const href = /href="([^"]+)"/i.exec(cells[2])?.[1];
    if (!href) continue;
    const file = href.split("/").pop() ?? "";
    const title = cells[1].replace(/<[^>]+>/g, "").trim() || type;
    out.push({ type, title: title.slice(0, 200), url: secArchiveDocumentUrl(archiveRoot, file) });
  }
  return out.slice(0, 30);
}

export type InsiderCacheEntry = InsiderTransaction | { unreadable: true } | { otherIssuer: string };

function sameIssuer(insider: Pick<InsiderTransaction, "issuerCik">, companyCik: string | number): boolean {
  return !insider.issuerCik || normalizeCik(insider.issuerCik) === normalizeCik(companyCik);
}

type Fetcher = typeof fetch;
export const secAccessPaused = (error: unknown) => error instanceof Error && error.message === "SEC_ACCESS_PAUSED";

async function indexFilings(db: D1Database, ticker: string, cik: string, submissions: unknown,
  listings: ReturnType<typeof edgarListings>, at: string, causeId: string | null = null): Promise<number> {
  // Frequent event filings must not push archived statements out of the
  // issuer index. Only use EDGAR's primary document, never an exhibit URL.
  const [first, last] = cacheKeyPrefixRange(disclosureAuditPrefix(ticker));
  const unindexed = await db.prepare(`
    SELECT DISTINCT json_extract(a.payload,'$.source.accessionNumber') accession,
      json_extract(a.payload,'$.source.filedAt') filed
    FROM sec_cache a WHERE a.cache_key>=? AND a.cache_key<?
      AND json_extract(a.payload,'$.source.form') IN ('10-Q','10-K','20-F','40-F','10-Q/A','10-K/A','20-F/A','40-F/A')
      AND json_extract(a.payload,'$.rawKey') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM sec_filings f WHERE f.filing_id=json_extract(a.payload,'$.source.accessionNumber'))
  `).bind(first, last).all<{ accession: string; filed: string }>();
  const missing = new Map(unindexed.results.map(r => [r.accession, r.filed]));
  const company = { ticker, cik, cikNumber: Number(cik), name: ticker };
  const recent = parseSecSubmissions(submissions, company, Number.MAX_SAFE_INTEGER);
  const filings = recent.filter((f, i) => missing.delete(f.accessionNumber) || i < 40);
  for (const file of asArray(asRecord(asRecord(submissions)?.filings)?.files)) {
    if (!missing.size) break;
    const page = asRecord(file);
    if (!page || typeof page.name !== "string") continue;
    const from = String(page.filingFrom ?? ""), to = String(page.filingTo ?? "");
    if (![...missing.values()].some(date => date >= from && date <= to)) continue;
    try {
      const columns = await listings.submissions(cik, page.name);
      const older = parseSecSubmissions({ filings: { recent: columns } }, company, Number.MAX_SAFE_INTEGER);
      for (const filing of older) if (missing.delete(filing.accessionNumber)) filings.push(filing);
    } catch (error) {
      if (secAccessPaused(error)) throw error;
      console.warn("Historical SEC page unavailable", { ticker, page: page.name });
    }
  }
  if (!filings.length) return 0;
  const known = new Map((await db.prepare("SELECT accession_number a, accepted_at FROM sec_filings WHERE ticker = ? AND accession_number IN (SELECT value FROM json_each(?))")
    .bind(ticker, JSON.stringify(filings.map(f => f.accessionNumber))).all<{ a: string; accepted_at: string | null }>()).results.map(r => [r.a, r.accepted_at]));
  const fresh = filings.filter(f => !known.has(f.accessionNumber));
  const missingTimes = filings.filter(f => f.acceptedAt && known.has(f.accessionNumber) && !known.get(f.accessionNumber));
  if (!fresh.length && !missingTimes.length) return 0;
  await db.batch([
    ...fresh.map(filing => { const { sql, values } = filingIndexInsert(filing); return db.prepare(sql).bind(...values); }),
    ...missingTimes.map(f => db.prepare(
      "UPDATE sec_filings SET accepted_at=? WHERE ticker=? AND accession_number=? AND filing_date=? AND COALESCE(accepted_at,'')=''",
    ).bind(f.acceptedAt, ticker, f.accessionNumber, f.filingDate)),
    outboxStatement(db, { type: "filings.indexed", ticker, cik, causeId }, at),
  ]);
  return fresh.length;
}

export async function refreshCompanyEvents(
  env: EventsSweepEnv,
  ticker: string,
  fetcher: Fetcher,
  now: Date,
  options: { forceList?: boolean; causeId?: string | null } = {},
): Promise<{ published: boolean; insiderReads: number; exhibitReads: number; pending: number; progressed: boolean }> {
  const db = env.DB;
  if (!db) throw new Error("No D1 binding");
  const repository = new D1SecRepository(db);
  const stored = await repository.getCache<unknown>(eventsCacheKey(ticker));
  const publication = stored ? readEventsPublication(stored.payload, ticker) : null;
  const feed = await repository.getCache<SecFilingFeed>(`sec:filings:${ticker}`);
  const cik = feed?.payload.company?.cik ?? feed?.payload.filings[0]?.cik ?? await knownCik(db, ticker);
  if (!cik) return { published: false, insiderReads: 0, exhibitReads: 0, pending: 0, progressed: false };
  const cikNumber = Number(cik);
  const listings = edgarListings(env, { fetcher, delayMs: 200 });
  const listDue = options.forceList || !publication || publication.pendingInsider > 0
    || now.getTime() - Date.parse(publication.checkedAt) >= REFRESH_MS;
  let raw: RawEventFiling[];
  let checkedAt = publication?.checkedAt ?? now.toISOString();
  if (listDue) {
    const submissions = await listings.submissions(cik);
    raw = parseEventSubmissions(submissions, cikNumber, now);
    await indexFilings(db, ticker, cik, submissions, listings, now.toISOString(), options.causeId ?? null);
    checkedAt = now.toISOString();
  } else {
    raw = publication!.events.map(e => ({
      form: e.form as EventForm, accessionNumber: e.id, filingDate: e.filedAt, acceptedAt: e.acceptedAt, reportDate: e.eventDate, items: e.items.join(","), description: e.description,
      ...parseSecArchiveDocumentUrl(e.documentUrl),
    }));
  }
  const previous = new Map((publication?.events ?? []).map(e => [e.id, e]));
  let insiderReads = 0, exhibitReads = 0, pendingInsider = 0, pendingExhibits = 0, saved = 0;
  const events: CompanyEvent[] = [];
  for (const filing of raw) {
    const prior = previous.get(filing.accessionNumber);
    const isInsider = isInsiderForm(filing.form);
    const archiveRoot = filing.archiveRoot;
    const documentUrl = secArchiveDocumentUrl(archiveRoot, filing.primaryDocument);
    let insider: InsiderTransaction | null = prior?.insider ?? null;
    if (isInsider && !insider) {
      const record = await repository.getCache<InsiderCacheEntry>(insiderCacheKey(ticker, filing.accessionNumber));
      const cached = record?.payload;
      if (cached && "otherIssuer" in cached) continue;
      if (cached && !("unreadable" in cached)) insider = cached;
      else if ((!record || (Date.parse(record.fetchedAt) || 0) <= now.getTime() - REFRESH_MS) && insiderReads < LIMITS.insiderReads) {
        insiderReads++;
        try {
          let parsed: InsiderTransaction | null = null;
          try { parsed = parseForm4(await listings.ownershipXml(form4XmlUrl(archiveRoot, filing.primaryDocument))); }
          catch (error) { if (secAccessPaused(error)) throw error; }
          const foreign = parsed && !sameIssuer(parsed, cikNumber);
          await repository.setCache(insiderCacheKey(ticker, filing.accessionNumber), foreign ? { otherIssuer: parsed!.issuerCik! } : parsed ?? { unreadable: true }, now.toISOString());
          saved++;
          if (foreign) continue;
          insider = parsed;
        } catch (error) { if (secAccessPaused(error)) throw error; }
      }
      if (!insider) { pendingInsider++; continue; }
    }
    if (insider && !sameIssuer(insider, cikNumber)) continue;
    let exhibits = prior?.exhibits ?? [];
    let description = filing.description;
    if (!filingDocumentTitle({ description }) && prior && filingDocumentTitle(prior)) description = prior.description;
    if (!isInsider && !exhibits.length) {
      const cached = await repository.getCache<EventExhibit[]>(exhibitsCacheKey(ticker, filing.accessionNumber));
      if (cached) exhibits = cached.payload;
      else if (exhibitReads < LIMITS.exhibitReads) {
        exhibitReads++;
        try {
          const indexHtml = await listings.filingIndex(cikNumber, filing.accessionNumber);
          exhibits = parseExhibitIndex(indexHtml, archiveRoot);
          const indexed = indexPrimaryDescription(indexHtml);
          if (indexed) description = indexed;
          await repository.setCache(exhibitsCacheKey(ticker, filing.accessionNumber), exhibits, now.toISOString());
          saved++;
        } catch (error) { if (secAccessPaused(error)) throw error; exhibits = []; pendingExhibits++; }
      } else pendingExhibits++;
    }
    const items = parseItems(filing.items);
    const eventDate = /^\d{4}-\d{2}-\d{2}$/.test(filing.reportDate) ? filing.reportDate : filing.filingDate;
    events.push(annotateEvent({
      id: filing.accessionNumber, ticker, form: filing.form, filedAt: filing.filingDate, acceptedAt: filing.acceptedAt ?? prior?.acceptedAt, eventDate, items,
      class: classifyEvent(filing.form, items, description), description: description.slice(0, 300),
      edgarUrl: secArchiveDocumentUrl(archiveRoot, `${filing.accessionNumber}-index.html`), documentUrl, exhibits, summary: null, insider,
    }));
  }
  const sortedEvents = events.sort(newestDisclosure);
  const next: EventsPublication = { schemaVersion: "events.v1", ticker, checkedAt, events: sortedEvents.map(event => ({ ...event, importance: eventImportance(event, sortedEvents) })), pendingInsider };
  await db.batch([
    db.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at")
      .bind(eventsCacheKey(ticker), JSON.stringify(next), now.toISOString()),
    outboxStatement(db, { type: "events.published", ticker, causeId: options.causeId ?? null }, now.toISOString()),
  ]);
  return { published: true, insiderReads, exhibitReads, pending: pendingInsider + pendingExhibits, progressed: saved > 0 };
}
