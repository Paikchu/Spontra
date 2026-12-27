import { canonicalTicker } from "../financials/runtime/policy.ts";

export type EarningsCalendarEntry = {
  ticker: string;
  reportDate: string;
  fiscalDateEnding: string | null;
  estimateEps: number | null;
  currency: string | null;
  source: string;
  syncedAt: string;
};

const SYNC_CACHE_KEY = "market:earnings-calendar:last-sync";
const SYNC_TTL_MS = 12 * 3600_000;

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** Parses Alpha Vantage `EARNINGS_CALENDAR` CSV response cleanly. */
export function parseAlphaVantageEarningsCsv(
  csvText: string,
  syncedAt = new Date().toISOString(),
): EarningsCalendarEntry[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const idxSymbol = header.indexOf("symbol");
  const idxReport = header.indexOf("reportdate");
  const idxFiscal = header.indexOf("fiscaldateending");
  const idxEstimate = header.indexOf("estimate");
  const idxCurrency = header.indexOf("currency");
  if (idxSymbol < 0 || idxReport < 0) return [];

  const entries: EarningsCalendarEntry[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]!);
    const ticker = canonicalTicker(cells[idxSymbol] ?? "");
    const reportDate = (cells[idxReport] ?? "").trim();
    if (!ticker || !/^\d{4}-\d{2}-\d{2}$/.test(reportDate)) continue;
    const rawEst = idxEstimate >= 0 ? (cells[idxEstimate] ?? "").trim() : "";
    const parsedEst = rawEst !== "" ? Number(rawEst) : NaN;
    entries.push({
      ticker,
      reportDate,
      fiscalDateEnding: idxFiscal >= 0 && cells[idxFiscal] ? cells[idxFiscal]! : null,
      estimateEps: Number.isFinite(parsedEst) ? parsedEst : null,
      currency: idxCurrency >= 0 && cells[idxCurrency] ? cells[idxCurrency]!.toUpperCase() : null,
      source: "alpha_vantage",
      syncedAt,
    });
  }
  return entries;
}

/**
 * Fetches upcoming earnings dates in ONE Alpha Vantage `EARNINGS_CALENDAR` CSV call (12h cache),
 * filters to tracked/watched/held tickers, and upserts into D1 `earnings_calendar`.
 * Gracefully skips if key is absent or provider is rate-limited.
 */
export async function syncEarningsCalendarIfDue(
  env: { DB?: D1Database; ALPHA_VANTAGE_API_KEY?: string },
  trackedTickers: Iterable<string>,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<{ ok: boolean; skipped?: string; upserted: number }> {
  if (!env.DB) return { ok: false, skipped: "no_db", upserted: 0 };
  const apiKey = env.ALPHA_VANTAGE_API_KEY?.trim();
  if (!apiKey) return { ok: true, skipped: "no_api_key", upserted: 0 };

  const trackedSet = new Set(
    [...trackedTickers].map((t) => canonicalTicker(t)).filter(Boolean),
  );
  if (!trackedSet.size) return { ok: true, skipped: "no_tracked_tickers", upserted: 0 };

  const last = await env.DB
    .prepare("SELECT fetched_at FROM sec_cache WHERE cache_key = ?")
    .bind(SYNC_CACHE_KEY)
    .first<{ fetched_at: string }>()
    .catch(() => null);
  if (last && now.getTime() - Date.parse(last.fetched_at) < SYNC_TTL_MS) {
    return { ok: true, skipped: "fresh", upserted: 0 };
  }

  const url = new URL("https://www.alphavantage.co/query");
  url.searchParams.set("function", "EARNINGS_CALENDAR");
  url.searchParams.set("horizon", "3month");
  url.searchParams.set("apikey", apiKey);

  let csvText = "";
  try {
    const response = await fetcher(url.href, {
      headers: { accept: "text/csv, text/plain" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, skipped: `http_${response.status}`, upserted: 0 };
    csvText = await response.text();
  } catch {
    return { ok: false, skipped: "network_error", upserted: 0 };
  }

  if (csvText.trim().startsWith("{")) {
    // Rate-limit / error notice JSON instead of CSV.
    return { ok: false, skipped: "provider_notice", upserted: 0 };
  }

  const nowIso = now.toISOString();
  const parsed = parseAlphaVantageEarningsCsv(csvText, nowIso);
  const relevant = parsed.filter((entry) => trackedSet.has(entry.ticker));

  const stmtList = relevant.map((entry) =>
    env.DB!
      .prepare(
        `INSERT INTO earnings_calendar (
          ticker, report_date, fiscal_date_ending, estimate_eps, currency, source, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(ticker, report_date) DO UPDATE SET
          fiscal_date_ending = excluded.fiscal_date_ending,
          estimate_eps = excluded.estimate_eps,
          currency = excluded.currency,
          source = excluded.source,
          synced_at = excluded.synced_at`,
      )
      .bind(
        entry.ticker,
        entry.reportDate,
        entry.fiscalDateEnding,
        entry.estimateEps,
        entry.currency,
        entry.source,
        entry.syncedAt,
      ),
  );

  for (let i = 0; i < stmtList.length; i += 50) {
    await env.DB.batch(stmtList.slice(i, i + 50));
  }

  const todayStr = nowIso.slice(0, 10);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM earnings_calendar WHERE report_date < date(?, '-14 days')").bind(todayStr),
    env.DB
      .prepare(
        `INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
      )
      .bind(SYNC_CACHE_KEY, JSON.stringify({ rowsTotal: parsed.length, rowsStored: relevant.length }), nowIso),
  ]);

  return { ok: true, upserted: relevant.length };
}

export async function readUpcomingEarnings(
  db: D1Database,
  tickers: readonly string[],
  withinDays = 7,
  now = new Date(),
): Promise<EarningsCalendarEntry[]> {
  const unique = [...new Set(tickers.map((t) => canonicalTicker(t)).filter(Boolean))];
  if (!unique.length) return [];
  const startDate = now.toISOString().slice(0, 10);
  const endDate = new Date(now.getTime() + Math.max(1, withinDays) * 86_400_000).toISOString().slice(0, 10);

  const res = await db
    .prepare(
      `SELECT ticker, report_date, fiscal_date_ending, estimate_eps, currency, source, synced_at
       FROM earnings_calendar
       WHERE ticker IN (SELECT value FROM json_each(?))
         AND report_date >= ?
         AND report_date <= ?
       ORDER BY report_date ASC, ticker ASC`,
    )
    .bind(JSON.stringify(unique), startDate, endDate)
    .all<{
      ticker: string;
      report_date: string;
      fiscal_date_ending: string | null;
      estimate_eps: number | null;
      currency: string | null;
      source: string;
      synced_at: string;
    }>()
    .catch(() => ({ results: [] }));

  return res.results.map((r) => ({
    ticker: r.ticker,
    reportDate: r.report_date,
    fiscalDateEnding: r.fiscal_date_ending,
    estimateEps: r.estimate_eps,
    currency: r.currency,
    source: r.source,
    syncedAt: r.synced_at,
  }));
}
