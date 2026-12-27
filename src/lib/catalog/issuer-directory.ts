import type { EdgarListings } from '../../foundation/sec-archive';
import { D1SecRepository } from '../../foundation/sec-filings/sec/d1.ts';
import type { IssuerSuggestion } from '../../api/admin/types/business-map-admin.ts';
import { canonicalTicker, TICKER_PATTERN } from '../../foundation/financials/runtime/policy.ts';

export type IssuerEntry = [ticker: string, name: string, exchange: string, cik: string];
const CACHE_KEY = 'catalog:issuer-directory:v2';
const FRESH_MS = 24 * 3600_000;
let memory: { fetchedAt: string; entries: IssuerEntry[] } | null = null;

function parseIssuerDirectory(raw: unknown): IssuerEntry[] {
  const directory = raw as { fields?: unknown; data?: unknown };
  if (!Array.isArray(directory.fields) || !Array.isArray(directory.data)) throw new Error('Invalid SEC issuer directory');
  const ticker = directory.fields.indexOf('ticker'), name = directory.fields.indexOf('name'), exchange = directory.fields.indexOf('exchange'), cik = directory.fields.indexOf('cik');
  if (ticker < 0 || name < 0) throw new Error('Invalid SEC issuer directory');
  const entries: IssuerEntry[] = [];
  for (const row of directory.data as unknown[][]) {
    const symbol = canonicalTicker(String(row[ticker] ?? ''));
    if (!symbol) continue;
    const id = cik < 0 ? '' : String(row[cik] ?? '').trim();
    entries.push([symbol, String(row[name] ?? '').trim(), exchange < 0 ? '' : String(row[exchange] ?? '').trim(), /^\d{1,10}$/.test(id) && Number(id) > 0 ? id.padStart(10, '0') : '']);
  }
  return entries;
}

export async function issuerDirectory(db: D1Database, listings: Pick<EdgarListings, 'issuerDirectory'>, now = new Date()): Promise<IssuerEntry[]> {
  const fresh = (fetchedAt: string) => now.getTime() - Date.parse(fetchedAt) < FRESH_MS;
  if (memory && fresh(memory.fetchedAt)) return memory.entries;
  const repository = new D1SecRepository(db);
  const stored = await repository.getCache<IssuerEntry[]>(CACHE_KEY).catch(() => null);
  if (stored && fresh(stored.fetchedAt)) { memory = { fetchedAt: stored.fetchedAt, entries: stored.payload }; return stored.payload; }
  try {
    const entries = parseIssuerDirectory(await listings.issuerDirectory());
    const fetchedAt = now.toISOString();
    await repository.setCache(CACHE_KEY, entries, fetchedAt).catch(() => undefined);
    memory = { fetchedAt, entries };
    return entries;
  } catch (error) {
    if (stored) return stored.payload;
    if (memory) return memory.entries;
    throw error;
  }
}

export type CacheSource = D1Database | Pick<D1SecRepository, 'getCache'>;
const cacheOf = (source: CacheSource) => 'getCache' in source ? source : new D1SecRepository(source);

export async function storedIssuerDirectory(db: CacheSource, now = new Date()): Promise<IssuerEntry[]> {
  if (memory && now.getTime() - Date.parse(memory.fetchedAt) < FRESH_MS) return memory.entries;
  const stored = await cacheOf(db).getCache<IssuerEntry[]>(CACHE_KEY).catch(() => null);
  if (stored && (!memory || stored.fetchedAt > memory.fetchedAt)) memory = { fetchedAt: stored.fetchedAt, entries: stored.payload };
  return memory?.entries ?? [];
}

type DirectoryIndex = { byTicker: Map<string, IssuerEntry>; primary: Map<string, string> };
const indexes = new WeakMap<IssuerEntry[], DirectoryIndex>();
function indexOf(entries: IssuerEntry[]): DirectoryIndex {
  let index = indexes.get(entries);
  if (index) return index;
  index = { byTicker: new Map(), primary: new Map() };
  for (const entry of entries) {
    if (!index.byTicker.has(entry[0])) index.byTicker.set(entry[0], entry);
    if (entry[3] && !index.primary.has(entry[3])) index.primary.set(entry[3], entry[0]);
  }
  indexes.set(entries, index);
  return index;
}

export function listedIssuer(entries: IssuerEntry[], ticker: string): IssuerEntry | null {
  return indexOf(entries).byTicker.get(canonicalTicker(ticker)) ?? null;
}

export function primaryTicker(entries: IssuerEntry[], ticker: string): string {
  const normalized = canonicalTicker(ticker), entry = indexOf(entries).byTicker.get(normalized);
  return entry?.[3] ? indexOf(entries).primary.get(entry[3]) ?? normalized : normalized;
}

export type ListingEntry = [symbol: string, title: string, etf: boolean];
const LISTINGS_KEY = 'catalog:listings:v1';
const LISTINGS_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt';
let listingMemory: { fetchedAt: string; entries: ListingEntry[] } | null = null;

function parseListings(text: string): ListingEntry[] {
  const [header, ...rows] = text.split(/\r?\n/);
  const fields = (header ?? '').split('|');
  const symbol = fields.indexOf('Symbol'), title = fields.indexOf('Security Name'), etf = fields.indexOf('ETF'), testIssue = fields.indexOf('Test Issue');
  if (symbol < 0 || title < 0 || etf < 0) throw new Error('Invalid listing directory');
  const entries: ListingEntry[] = [];
  for (const row of rows) {
    const cells = row.split('|');
    const ticker = canonicalTicker(cells[symbol] ?? ''), name = (cells[title] ?? '').trim();
    if (!TICKER_PATTERN.test(ticker) || !name || cells[testIssue] === 'Y') continue;
    entries.push([ticker, name, cells[etf] === 'Y']);
  }
  if (entries.length < 1000) throw new Error('Invalid listing directory');
  return entries;
}

export async function refreshListings(db: D1Database, fetcher: typeof fetch = fetch, now = new Date()): Promise<void> {
  if (listingMemory && now.getTime() - Date.parse(listingMemory.fetchedAt) < FRESH_MS) return;
  const repository = new D1SecRepository(db);
  const stored = await repository.getCache<ListingEntry[]>(LISTINGS_KEY).catch(() => null);
  if (stored && now.getTime() - Date.parse(stored.fetchedAt) < FRESH_MS) {
    listingMemory = { fetchedAt: stored.fetchedAt, entries: stored.payload };
    return;
  }
  const response = await fetcher(LISTINGS_URL, { headers: { accept: 'text/plain' }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`LISTINGS_UNAVAILABLE_${response.status}`);
  const entries = parseListings(await response.text()), fetchedAt = now.toISOString();
  await repository.setCache(LISTINGS_KEY, entries, fetchedAt);
  listingMemory = { fetchedAt, entries };
}

async function storedListings(db: CacheSource, now = new Date()): Promise<ListingEntry[]> {
  if (listingMemory && now.getTime() - Date.parse(listingMemory.fetchedAt) < FRESH_MS) return listingMemory.entries;
  const stored = await cacheOf(db).getCache<ListingEntry[]>(LISTINGS_KEY).catch(() => null);
  if (stored && (!listingMemory || stored.fetchedAt > listingMemory.fetchedAt)) listingMemory = { fetchedAt: stored.fetchedAt, entries: stored.payload };
  return listingMemory?.entries ?? [];
}
const listingIndexes = new WeakMap<ListingEntry[], Map<string, ListingEntry>>();
function listing(entries: ListingEntry[], ticker: string): ListingEntry | null {
  let index = listingIndexes.get(entries);
  if (!index) { index = new Map(entries.map(e => [e[0], e])); listingIndexes.set(entries, index); }
  return index.get(canonicalTicker(ticker)) ?? null;
}

function issuerFromTitle(title: string): string {
  return title.replace(/\s+-\s+.*$/, '').replace(/\s+(?:New\s+)?(?:Class\s+[A-Z]\s+)?(?:Common Stock|Capital Stock|Ordinary Shares|American Depositary Shares?|Depositary Shares?)\b.*$/i, '').trim() || title.trim();
}

export type Security = { name: string; etf: boolean };
export async function securities(db: CacheSource): Promise<(ticker: string) => Security | null> {
  const [listings, issuers] = await Promise.all([storedListings(db).catch(() => []), storedIssuerDirectory(db).catch(() => [])]);
  return ticker => {
    const listed = listing(listings, ticker), issuer = listedIssuer(issuers, ticker);
    if (listed) return { name: issuerFromTitle(listed[1]), etf: listed[2] };
    return issuer?.[1] ? { name: issuer[1], etf: false } : null;
  };
}

export function searchIssuers(entries: IssuerEntry[], query: string, limit = 10): IssuerSuggestion[] {
  const text = query.trim().toUpperCase().replaceAll('-', '.');
  if (!text) return [];
  const words = new RegExp(`(^|[^A-Z0-9])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const ranked: Array<{ rank: number; entry: IssuerEntry }> = [];
  for (const entry of entries) {
    const [ticker, name] = entry, upper = name.toUpperCase();
    const rank = ticker === text ? 0 : ticker.startsWith(text) || upper.startsWith(text) ? 1 : words.test(upper) ? 2 : upper.includes(text) ? 3 : ticker.includes(text) ? 4 : -1;
    if (rank >= 0) ranked.push({ rank, entry });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.entry[0].length - b.entry[0].length || a.entry[0].localeCompare(b.entry[0]));
  return ranked.slice(0, limit).map(({ entry: [ticker, name, exchange] }) => ({ ticker, name, exchange }));
}

export type SecuritySuggestion = {
  ticker: string;
  name: string;
  exchange: string | null;
  isEtf: boolean;
};

function rankSecurityMatch(ticker: string, upperName: string, text: string, words: RegExp): number {
  if (ticker === text) return 0;
  if (ticker.startsWith(text) || upperName.startsWith(text)) return 1;
  if (words.test(upperName)) return 2;
  if (upperName.includes(text)) return 3;
  if (ticker.includes(text)) return 4;
  return -1;
}

/**
 * Unified US-listed security search across both Nasdaq Trader listings (equities + ETFs)
 * and SEC EDGAR issuers (share-class aware), deduplicated by canonical ticker.
 */
export async function searchSecurities(db: CacheSource, query: string, limit = 12): Promise<SecuritySuggestion[]> {
  const text = query.trim().toUpperCase().replaceAll('-', '.');
  if (!text) return [];
  const [listings, issuers] = await Promise.all([
    storedListings(db).catch(() => [] as ListingEntry[]),
    storedIssuerDirectory(db).catch(() => [] as IssuerEntry[]),
  ]);
  const merged = new Map<string, SecuritySuggestion>();
  for (const [ticker, rawTitle, isEtf] of listings) {
    merged.set(ticker, {
      ticker,
      name: issuerFromTitle(rawTitle),
      exchange: null,
      isEtf,
    });
  }
  for (const [ticker, name, exchange] of issuers) {
    const existing = merged.get(ticker);
    if (existing) {
      if (!existing.exchange && exchange) existing.exchange = exchange;
      if (!existing.name && name) existing.name = name;
    } else {
      merged.set(ticker, {
        ticker,
        name: name || ticker,
        exchange: exchange || null,
        isEtf: false,
      });
    }
  }
  const words = new RegExp(`(^|[^A-Z0-9])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const ranked: Array<{ rank: number; item: SecuritySuggestion }> = [];
  for (const item of merged.values()) {
    const rank = rankSecurityMatch(item.ticker, item.name.toUpperCase(), text, words);
    if (rank >= 0) ranked.push({ rank, item });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.item.ticker.length - b.item.ticker.length || a.item.ticker.localeCompare(b.item.ticker));
  return ranked.slice(0, Math.min(30, Math.max(1, Math.trunc(limit)))).map((r) => r.item);
}

/**
 * Resolves a single security candidate from the stored Nasdaq/EDGAR directories without hardcoded aliases.
 * Checks exact canonical ticker first, then exact/prefix search hit.
 */
export async function resolveSecurityCandidate(
  db: CacheSource,
  input: { ticker?: string; query?: string },
): Promise<SecuritySuggestion | null> {
  const rawTicker = input.ticker ? canonicalTicker(input.ticker) : '';
  const rawQuery = (input.query ?? '').trim();
  const [listings, issuers] = await Promise.all([
    storedListings(db).catch(() => [] as ListingEntry[]),
    storedIssuerDirectory(db).catch(() => [] as IssuerEntry[]),
  ]);
  if (rawTicker && TICKER_PATTERN.test(rawTicker)) {
    const listed = listing(listings, rawTicker);
    const issuer = listedIssuer(issuers, rawTicker);
    if (listed) {
      return {
        ticker: listed[0],
        name: issuerFromTitle(listed[1]),
        exchange: issuer?.[2] || null,
        isEtf: listed[2],
      };
    }
    if (issuer) {
      return {
        ticker: issuer[0],
        name: issuer[1] || issuer[0],
        exchange: issuer[2] || null,
        isEtf: false,
      };
    }
  }
  const searchTerm = rawQuery || rawTicker;
  if (!searchTerm) return null;
  const hits = await searchSecurities(db, searchTerm, 5);
  const top = hits[0];
  if (!top) return null;
  const upperTerm = searchTerm.toUpperCase().replaceAll('-', '.');
  if (top.ticker === upperTerm || top.name.toUpperCase().startsWith(upperTerm) || top.ticker.startsWith(upperTerm)) {
    return top;
  }
  return hits.length === 1 ? top : null;
}
