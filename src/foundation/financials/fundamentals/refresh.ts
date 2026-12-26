import { fundamentalsBehind } from "./freshness.ts";
import { edgarListings, SecHttpError } from "../../sec-archive/index.ts";
import type { PublicBusinessFlow } from "../business-flow-contract.ts";
import { outboxStatement } from "../../../pipeline/outbox.ts";
import type { SecHistorySnapshot } from "./sec-history-types.ts";
import { D1CacheStore } from "../../storage/sec-cache.ts";
import { parseJson } from "../../storage/d1-support.ts";
import { normalizeCompanyFacts } from "./sec-history.ts";
import { secFundamentalsKey } from "./sec-fundamentals.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const CATCH_UP_DAYS = 14;
const RETRY_MS = 6 * HOUR;
const FLOW_SERIES = new Set(["revenue", "gross_profit", "operating_income", "net_income", "operating_cash_flow"]);

type Env = { DB: D1Database; SEC_USER_AGENT: string };
export type FundamentalsRefresh = {
  status: "updated" | "unchanged" | "behind" | "no-publication" | "no-facts" | "source-unavailable";
  published: string | null;
  stored: string | null;
  facts: string | null;
  retryAfterMs?: number | null;
};

function snapshotQuarter(history: SecHistorySnapshot | null): string | null {
  let latest: string | null = null;
  for (const series of history?.series ?? []) if (FLOW_SERIES.has(series.seriesId)) for (const q of series.quarters) if (q.startDate && (!latest || q.endDate > latest)) latest = q.endDate;
  return latest;
}

export async function publishSecFundamentals(db: D1Database, ticker: string, cik: string, history: SecHistorySnapshot, at: string, causeId: string | null = null): Promise<boolean> {
  const key = secFundamentalsKey(ticker);
  const facts = snapshotQuarter(history);
  if (!facts) return false;
  const payload = JSON.stringify(history);
  for (;;) {
    const stored = await db.prepare("SELECT payload, fetched_at FROM sec_cache WHERE cache_key = ?")
      .bind(key).first<{ payload: string; fetched_at: string }>();
    const previous = stored ? parseJson<SecHistorySnapshot>(stored.payload) : null;
    const storedQuarter = snapshotQuarter(previous);
    if (stored && (stored.fetched_at > at || (storedQuarter && storedQuarter > facts) || JSON.stringify(previous) === payload)) return false;
    const [write] = await db.batch([
      db.prepare(`INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at
        WHERE sec_cache.fetched_at IS ? AND sec_cache.payload IS ?`)
        .bind(key, payload, at, stored?.fetched_at ?? null, stored?.payload ?? null),
      outboxStatement(db, { type: "fundamentals.updated", ticker, cik, causeId }, at, { sql: "changes() > 0", binds: [] }),
    ]);
    if (write?.meta.changes) return true;
  }
}

async function publishedQuarter(db: D1Database, ticker: string): Promise<{ cik: string; periodEnd: string; filedAt: string | null } | null> {
  const row = await db.prepare(`SELECT v.cik cik, v.payload_json payload FROM financial_complete_current c JOIN financial_complete_versions v ON v.version_id = c.version_id WHERE v.ticker = ?`)
    .bind(ticker).first<{ cik: string; payload: string }>();
  if (!row) return null;
  let flow: PublicBusinessFlow;
  try { flow = JSON.parse(row.payload) as PublicBusinessFlow; } catch { return null; }
  const latest = [...flow.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  return latest ? { cik: row.cik, periodEnd: latest.periodEnd, filedAt: latest.reportedAt?.slice(0, 10) ?? null } : null;
}

export async function refreshSecFundamentals(env: Env, ticker: string, fetcher: typeof fetch, now: Date, causeId: string | null = null): Promise<FundamentalsRefresh> {
  const db = env.DB, repository = new D1CacheStore(db);
  const published = await publishedQuarter(db, ticker);
  if (!published) return { status: "no-publication", published: null, stored: null, facts: null };
  const stored = (await repository.getCache<SecHistorySnapshot>(secFundamentalsKey(ticker)))?.payload ?? null;
  const base = { published: published.periodEnd, stored: snapshotQuarter(stored) };
  let companyFacts: unknown;
  try {
    companyFacts = await edgarListings(env, { fetcher }).companyFacts(published.cik);
  } catch (error) {
    if (!(error instanceof SecHttpError)) throw error;
    if (error.status === 404) return { ...base, status: "no-facts", facts: null };
    if (error.status === 429 || error.status === 403 || error.status >= 500) {
      return { ...base, status: "source-unavailable", facts: null, retryAfterMs: 15 * 60_000 };
    }
    throw error;
  }
  if (companyFacts === null) return { ...base, status: "no-facts", facts: null };
  const history = normalizeCompanyFacts(ticker, companyFacts);
  const facts = snapshotQuarter(history);
  const updated = await publishSecFundamentals(db, ticker, published.cik, history, now.toISOString(), causeId);
  if (!fundamentalsBehind(facts, published.periodEnd)) return { ...base, status: updated ? "updated" : "unchanged", facts };
  const quarterly = facts != null;
  const filed = published.filedAt ? Date.parse(published.filedAt) : now.getTime();
  const waiting = quarterly && now.getTime() - filed < CATCH_UP_DAYS * DAY;
  return { ...base, status: "behind", facts, retryAfterMs: waiting ? RETRY_MS : null };
}
