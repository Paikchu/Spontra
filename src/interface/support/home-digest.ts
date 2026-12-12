import { securities } from "../../lib/catalog/issuer-directory.ts";
import { flowForIssuer } from "../../foundation/financials/data/publication.ts";
import { historyForIssuer } from "../../foundation/financials/data/history.ts";
import type { PublicBusinessFlow } from "../../foundation/financials/business-flow-contract.ts";
import type { HomeCompany, HomeDigest } from "./home-contract.ts";
import type { RevenueHistory } from "../../foundation/financials/revenue-history-contract.ts";
import { checkCompleteFlow, newestPair } from "../../foundation/financials/runtime/completeness.ts";
import { publicFlowSchema } from "../../foundation/financials/runtime/schema.ts";
import { readHistory } from "../../foundation/financials/runtime/history.ts";
import { canonicalTicker, TICKER_PATTERN } from "../../foundation/financials/runtime/policy.ts";
import { calendarLabel } from "../../lib/fiscal-label.ts";
import { fiscalFields, readFiscalFocus } from "../../agents/company/earnings/index.ts";

const MAX_COMPANIES = 40;
const NAME_STOP = new Set(["INC", "INCORPORATED", "CORPORATION", "CORP", "LTD", "LIMITED", "PLC", "GROUP", "COMPANY", "HOLDINGS", "THE", "AND", "CLASS", "COMMON", "STOCK", "SHARES", "NV", "SA", "AG", "CO"]);

type Point = { periodEnd: string; value: number; currency: string; filedAt: string | null };

function baseDecimal(value: string, scale: number): string | null {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isFinite(scale) || scale <= 0) return null;
  const product = n * scale;
  if (!Number.isFinite(product)) return null;
  const rounded = Math.round(product * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function later(a: string | null, b: string | null): string | null {
  if (!a || !Number.isFinite(Date.parse(a))) return b && Number.isFinite(Date.parse(b)) ? b : null;
  if (!b || !Number.isFinite(Date.parse(b))) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function aliasesFrom(name: string, ticker: string): string[] {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/).filter(word => word.length >= 3 && !NAME_STOP.has(word));
  const out: string[] = [];
  for (const word of words) {
    if (word && word !== ticker && word.length <= 40 && !out.includes(word)) out.push(word);
  }
  return out.slice(0, 12);
}

function jsonRow(payload: string): unknown {
  try { return JSON.parse(payload) as unknown; } catch { return null; }
}

function issuerName(payload: string | undefined): string | null {
  const parsed = payload ? jsonRow(payload) : null;
  const name = parsed && typeof parsed === "object" && "name" in parsed ? (parsed as { name?: unknown }).name : null;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function flowOf(payload: string, ticker: string, cik: string | null): PublicBusinessFlow | null {
  const parsed = publicFlowSchema.safeParse(jsonRow(payload));
  if (!parsed.success) return null;
  const candidate = checkCompleteFlow(parsed.data).complete ? parsed.data : newestPair(parsed.data);
  if (!checkCompleteFlow(candidate).complete) return null;
  if (candidate.ticker === ticker) return candidate;
  return cik ? flowForIssuer(candidate, cik, ticker) : null;
}

function historyOf(payload: string | undefined, ticker: string, cik: string | null): RevenueHistory | null {
  if (!payload) return null;
  const raw = jsonRow(payload);
  return readHistory(raw, ticker) ?? (cik ? historyForIssuer(raw, cik, ticker) : null);
}

function pointsOf(flow: PublicBusinessFlow | null, history: RevenueHistory | null): Point[] {
  const byEnd = new Map<string, Point>();
  for (const quarter of history?.quarters ?? []) {
    const value = baseDecimal(quarter.revenue, quarter.scale);
    if (value == null) continue;
    byEnd.set(quarter.periodEnd, { periodEnd: quarter.periodEnd, value: Number(value), currency: quarter.currency, filedAt: quarter.source.filedAt });
  }
  for (const quarter of flow?.quarters ?? []) {
    const raw = quarter.figures.revenue?.value;
    if (raw == null) continue;
    const value = baseDecimal(raw, quarter.scale);
    if (value == null) continue;
    byEnd.set(quarter.periodEnd, { periodEnd: quarter.periodEnd, value: Number(value), currency: quarter.currency, filedAt: quarter.reportedAt?.slice(0, 10) ?? byEnd.get(quarter.periodEnd)?.filedAt ?? null });
  }
  return [...byEnd.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

/** The whitelist as the admin keeps it: the companies switched on, and nothing a deployment lists. */
function dataTickers(rows: Array<{ ticker: string; enabled: number }>): Set<string> {
  return new Set(rows.filter(row => row.enabled).map(row => canonicalTicker(row.ticker)).filter(ticker => TICKER_PATTERN.test(ticker)));
}

/**
 * Covered companies for the public homepage, from publications already stored.
 * Read-only: no model call, no SEC fetch, no write.
 */
export async function readHomeDigest(db: D1Database, now = new Date()): Promise<HomeDigest> {
  const [publications, histories, issuers, settings, focus, named] = await Promise.all([
    db.prepare(`SELECT v.ticker ticker, v.cik cik, v.payload_json payload, v.published_at publishedAt
      FROM financial_complete_current c JOIN financial_complete_versions v ON v.version_id = c.version_id`).all<{ ticker: string; cik: string; payload: string; publishedAt: string }>(),
    db.prepare(`SELECT cache_key, payload FROM sec_cache WHERE cache_key >= 'sec:revenue-history:v1:' AND cache_key < 'sec:revenue-history:v1;'`).all<{ cache_key: string; payload: string }>(),
    db.prepare(`SELECT substr(cache_key, 24) ticker, payload FROM sec_cache WHERE cache_key >= 'admin:financial-issuer:' AND cache_key < 'admin:financial-issuer;'`).all<{ ticker: string; payload: string }>(),
    db.prepare(`SELECT ticker, enabled FROM financial_company_settings`).all<{ ticker: string; enabled: number }>().catch(() => ({ results: [] as Array<{ ticker: string; enabled: number }> })),
    readFiscalFocus(db),
    securities(db),
  ]);

  const historyByCik = new Map(histories.results.map(row => [row.cache_key.slice("sec:revenue-history:v1:".length), row.payload]));
  const issuerByTicker = new Map(issuers.results.map(row => [canonicalTicker(row.ticker), row.payload]));

  const enabled = dataTickers(settings.results);
  const seen = new Set<string>();
  let damaged = false;
  let lastUpdatedAt: string | null = null;
  const companies: HomeCompany[] = [];

  const consider = (ticker: string, cik: string | null, payload: string | null, publishedAt: string | null) => {
    const canonical = canonicalTicker(ticker);
    if (!TICKER_PATTERN.test(canonical) || seen.has(canonical) || !enabled.has(canonical)) return;
    seen.add(canonical);
    let flow: PublicBusinessFlow | null = null;
    if (payload) {
      flow = flowOf(payload, canonical, cik);
      if (!flow) damaged = true;
    }
    const history = historyOf(cik ? historyByCik.get(cik) : undefined, canonical, cik);
    const points = pointsOf(flow, history).filter((point, _, all) => !flow || point.currency === (all.at(-1)?.currency ?? point.currency));
    const latest = points.at(-1) ?? null;
    const flowLatest = flow ? [...flow.quarters].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0] : null;
    const periodEnd = flowLatest?.periodEnd ?? latest?.periodEnd ?? null;
    const name = named(canonical)?.name ?? issuerName(issuerByTicker.get(canonical)) ?? canonical;
    const revenue = latest && periodEnd ? { value: baseDecimal(String(latest.value), 1)!, currency: latest.currency } : null;
    lastUpdatedAt = later(lastUpdatedAt, later(publishedAt, history?.updatedAt ?? null));
    companies.push({
      ticker: canonical,
      name,
      nameZh: null,
      aliases: aliasesFrom(name, canonical),
      status: flow ? (revenue ? "ready" : "partial") : "preparing",
      latestPeriod: periodEnd ? { periodEnd, periodStart: flowLatest?.periodStart ?? null, fiscalLabel: calendarLabel(periodEnd), calendarLabel: calendarLabel(periodEnd), filedAt: flowLatest?.reportedAt?.slice(0, 10) ?? latest?.filedAt ?? null, ...fiscalFields(canonical, periodEnd, focus) } : null,
      revenue,
    });
  };

  for (const row of publications.results) consider(row.ticker, row.cik, row.payload, row.publishedAt);
  for (const ticker of enabled) consider(ticker, null, null, null);

  companies.sort((a, b) => a.ticker.localeCompare(b.ticker));
  const capped = companies.slice(0, MAX_COMPANIES);
  if (capped.length < companies.length) damaged = true;

  return {
    schemaVersion: "home-digest.v1",
    status: damaged || capped.some(company => company.status === "partial") ? "partial" : "ready",
    generatedAt: now.toISOString(),
    coverage: { count: capped.length, lastUpdatedAt },
    companies: capped,
  };
}
