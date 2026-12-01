import type { CapitalFlowCorporatePulseItem } from "../contract.ts";
import type { ProviderSyncError, ProviderSyncResult, RawArchiveWriter, SeriesBatchOutput } from "./types.ts";

type StoredInsiderLine = {
  code?: string;
  acquiredDisposed?: string;
  shares?: number;
  price?: number | null;
  derivative?: boolean;
};

type StoredInsiderTransaction = {
  ownerName?: string;
  title?: string | null;
  rule10b51?: boolean | null;
  bought?: { shares: number; cost: number | null; averagePrice: number | null } | null;
  sold?: { shares: number; proceeds: number | null; averagePrice: number | null } | null;
  lines?: StoredInsiderLine[];
};

type StoredCompanyEvent = {
  id?: string;
  ticker?: string;
  form?: string;
  filedAt?: string;
  eventDate?: string;
  class?: string;
  title?: string | null;
  description?: string;
  edgarUrl?: string;
  summary?: { headline?: string } | null;
  insider?: StoredInsiderTransaction | null;
};

type StoredEventsPublication = {
  ticker?: string;
  events: StoredCompanyEvent[];
};

function insiderDollars(ev: StoredCompanyEvent, side: "buy" | "sell"): number {
  const ins = ev.insider;
  if (!ins) return 0;
  if (side === "buy" && ins.bought) {
    if (typeof ins.bought.cost === "number" && Number.isFinite(ins.bought.cost) && ins.bought.cost > 0) {
      return ins.bought.cost;
    }
    if (typeof ins.bought.averagePrice === "number" && Number.isFinite(ins.bought.averagePrice) && ins.bought.shares > 0) {
      return ins.bought.shares * ins.bought.averagePrice;
    }
  }
  if (side === "sell" && ins.sold) {
    if (typeof ins.sold.proceeds === "number" && Number.isFinite(ins.sold.proceeds) && ins.sold.proceeds > 0) {
      return ins.sold.proceeds;
    }
    if (typeof ins.sold.averagePrice === "number" && Number.isFinite(ins.sold.averagePrice) && ins.sold.shares > 0) {
      return ins.sold.shares * ins.sold.averagePrice;
    }
  }
  let sum = 0;
  for (const line of ins.lines ?? []) {
    if (line.derivative || line.price == null || line.price <= 0 || !line.shares || line.shares <= 0) continue;
    if (side === "buy" && line.code === "P" && line.acquiredDisposed === "A") {
      sum += line.shares * line.price;
    } else if (side === "sell" && line.code === "S" && line.acquiredDisposed === "D") {
      sum += line.shares * line.price;
    }
  }
  return sum;
}

async function readStoredEventsRows(db: D1Database): Promise<StoredEventsPublication[]> {
  const rows = await db.prepare(
    "SELECT payload FROM sec_cache WHERE cache_key >= 'events:v1:' AND cache_key < 'events:v1;' LIMIT 300",
  ).all<{ payload: string }>();

  const publications: StoredEventsPublication[] = [];
  for (const row of rows.results) {
    try {
      const parsed = JSON.parse(row.payload) as StoredEventsPublication;
      if (parsed && Array.isArray(parsed.events)) {
        publications.push(parsed);
      }
    } catch {
      // Skip malformed cache entries
    }
  }
  return publications;
}

/** Zero-network aggregation over existing D1 `sec_cache` (`events:v1:*`) Form 4, 8-K, and offering disclosures. */
export async function fetchInternalSecSeries(
  db: D1Database | undefined,
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  now = new Date(),
): Promise<ProviderSyncResult> {
  const targets = [
    "sec_insider_net_30d",
    "sec_insider_buy_sell_ratio",
    "sec_buyback_events_30d",
    "sec_offering_events_30d",
  ].filter((id) => enabledSeries.has(id));
  if (!targets.length) return { series: [], errors: [] };

  if (!db) {
    const message = "D1 database unavailable for internal SEC aggregation";
    return {
      series: targets.map((seriesId) => ({ seriesId, provider: "internal-sec", points: [], rawKey: null, contentHash: null, error: message })),
      errors: [{ provider: "internal-sec", message }],
    };
  }

  const obsDate = now.toISOString().slice(0, 10);
  const cutoffDate = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const series: SeriesBatchOutput[] = [];
  const errors: ProviderSyncError[] = [];

  try {
    const publications = await readStoredEventsRows(db);
    let buyUsd = 0;
    let sellUsd = 0;
    let buyCount = 0;
    let sellCount = 0;
    let buybackCount = 0;
    let offeringCount = 0;

    for (const pub of publications) {
      for (const ev of pub.events) {
        const dt = (ev.eventDate || ev.filedAt || "").slice(0, 10);
        if (!dt || dt < cutoffDate) continue;

        if (ev.class === "insider" && ev.insider && ev.insider.rule10b51 !== true) {
          const bought = insiderDollars(ev, "buy");
          const sold = insiderDollars(ev, "sell");
          if (bought > 0) {
            buyUsd += bought;
            buyCount++;
          }
          if (sold > 0) {
            sellUsd += sold;
            sellCount++;
          }
        } else if (ev.class === "capital_return") {
          buybackCount++;
        } else if (ev.class === "financing") {
          offeringCount++;
        }
      }
    }

    const netUsdMn = Number(((buyUsd - sellUsd) / 1e6).toFixed(3));
    const ratio = sellUsd > 0 ? Number((buyUsd / sellUsd).toFixed(4)) : buyUsd > 0 ? 1 : 0;

    const snapshotPayload = {
      obsDate,
      cutoffDate,
      issuersScanned: publications.length,
      insiderBuyUsd: buyUsd,
      insiderSellUsd: sellUsd,
      insiderNetUsdMn: netUsdMn,
      insiderBuyCount: buyCount,
      insiderSellCount: sellCount,
      buybackCount,
      offeringCount,
    };
    const archived = await writeRaw("internal-sec/corporate-flows.json", JSON.stringify(snapshotPayload));

    if (enabledSeries.has("sec_insider_net_30d")) {
      series.push({
        seriesId: "sec_insider_net_30d",
        provider: "internal-sec",
        points: [{ obsDate, value: netUsdMn }],
        rawKey: archived.key,
        contentHash: archived.contentHash,
      });
    }
    if (enabledSeries.has("sec_insider_buy_sell_ratio")) {
      series.push({
        seriesId: "sec_insider_buy_sell_ratio",
        provider: "internal-sec",
        points: [{ obsDate, value: ratio }],
        rawKey: archived.key,
        contentHash: archived.contentHash,
      });
    }
    if (enabledSeries.has("sec_buyback_events_30d")) {
      series.push({
        seriesId: "sec_buyback_events_30d",
        provider: "internal-sec",
        points: [{ obsDate, value: buybackCount }],
        rawKey: archived.key,
        contentHash: archived.contentHash,
      });
    }
    if (enabledSeries.has("sec_offering_events_30d")) {
      series.push({
        seriesId: "sec_offering_events_30d",
        provider: "internal-sec",
        points: [{ obsDate, value: offeringCount }],
        rawKey: archived.key,
        contentHash: archived.contentHash,
      });
    }
  } catch (err) {
    const message = `Internal SEC D1 aggregation failed: ${err instanceof Error ? err.message : String(err)}`;
    errors.push({ provider: "internal-sec", message });
    for (const id of targets) {
      series.push({ seriesId: id, provider: "internal-sec", points: [], rawKey: null, contentHash: null, error: message });
    }
  }

  return { series, errors };
}

/** Reads notable corporate capital actions & non-planned Form 4 insider movers directly from D1 `sec_cache`. */
export async function readInternalCorporatePulse(
  db: D1Database | undefined,
  now = new Date(),
  limit = 12,
): Promise<CapitalFlowCorporatePulseItem[]> {
  if (!db) return [];
  const cutoffDate = new Date(now.getTime() - 45 * 86_400_000).toISOString().slice(0, 10);
  const items: CapitalFlowCorporatePulseItem[] = [];

  try {
    const publications = await readStoredEventsRows(db);
    for (const pub of publications) {
      for (const ev of pub.events) {
        const ticker = ev.ticker || pub.ticker;
        if (!ticker || !ev.id) continue;
        const dt = (ev.eventDate || ev.filedAt || "").slice(0, 10);
        if (!dt || dt < cutoffDate) continue;

        if (ev.class === "insider" && ev.insider && ev.insider.rule10b51 !== true) {
          const bought = insiderDollars(ev, "buy");
          const sold = insiderDollars(ev, "sell");
          const isBuy = bought >= sold && bought > 0;
          const usd = isBuy ? bought : sold;
          if (usd <= 0) continue;
          const mn = (usd / 1e6).toFixed(2);
          items.push({
            id: `ins-${ticker}-${ev.id}`,
            ticker,
            eventKind: isBuy ? "insider_buy" : "insider_sell",
            headline: `${ev.insider.ownerName}${ev.insider.title ? ` (${ev.insider.title})` : ""}`,
            metricText: `${isBuy ? "增持" : "减持"} $${mn}M`,
            valueUsd: isBuy ? usd : -usd,
            eventDate: dt,
            sourceUrl: ev.edgarUrl ?? null,
          });
        } else if (ev.class === "capital_return" || ev.class === "financing") {
          items.push({
            id: `ev-${ticker}-${ev.id}`,
            ticker,
            eventKind: ev.class === "capital_return" ? "buyback" : "offering",
            headline: ev.summary?.headline ?? ev.title ?? ev.description ?? ev.form ?? "SEC Filing",
            metricText: ev.form ?? (ev.class === "capital_return" ? "8-K Capital Return" : "Offering"),
            valueUsd: null,
            eventDate: dt,
            sourceUrl: ev.edgarUrl ?? null,
          });
        }
      }
    }
  } catch {
    // Graceful fallback if sec_cache empty/unavailable
  }

  return items
    .sort((a, b) => Math.abs(b.valueUsd ?? 0) - Math.abs(a.valueUsd ?? 0) || b.eventDate.localeCompare(a.eventDate))
    .slice(0, limit);
}
