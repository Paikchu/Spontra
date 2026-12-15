import type { SnapTradeFetchedPortfolio } from "../../../foundation/brokerage/index.ts";
import type { BalanceMark, ExposureBreakdown } from "./contract.ts";

const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function session(ms: number) {
  const parts = Object.fromEntries(eastern.formatToParts(ms).map(p => [p.type, p.value]));
  return { day: Date.parse(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`),
    minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

const internal = new Set([
  "BUY", "SELL", "BUY_TO_OPEN", "BUY_TO_CLOSE", "SELL_TO_OPEN", "SELL_TO_CLOSE",
  "DIVIDEND", "SUBSTITUTE_DIVIDEND", "CAPITAL_GAINS_LONG", "CAPITAL_GAINS_SHORT",
  "REI", "STOCK_DIVIDEND", "INTEREST", "FEE", "TAX", "OPTIONEXPIRATION",
  "OPTIONASSIGNMENT", "OPTIONEXERCISE", "SPLIT",
]);

function cashFlows(bundle: SnapTradeFetchedPortfolio["accounts"][number], from: number, to: number, currency: string) {
  const tx = bundle.transactions;
  if (!tx || !Array.isArray(tx.data) || tx.pagination?.offset !== 0 || tx.pagination.total !== tx.data.length) return null;
  let net = 0;
  let hasFlow = false;
  const ids = new Set<string>();
  for (const row of tx.data) {
    const type = String(row.type).toUpperCase();
    if (internal.has(type)) continue; // already included in NAV, including option trades
    const time = Date.parse(row.date ?? "");
    if (!Number.isFinite(time)) return null;
    if (time <= from) continue;
    if (time > to || !["CONTRIBUTION", "DEPOSIT", "WITHDRAWAL"].includes(type)) return null;
    if (row.priced_in?.kind !== "cash" || row.priced_in.code !== currency) return null;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount) || (type === "WITHDRAWAL" ? amount >= 0 : amount <= 0)) return null;
    if (!row.transaction_id || ids.has(row.transaction_id)) return null;
    ids.add(row.transaction_id);
    net += amount;
    hasFlow = true;
  }
  return { net, hasFlow };
}

export function snapTradeDay(fetched: SnapTradeFetchedPortfolio, base: string, saved: BalanceMark[] = []) {
  const dayEstimate: NonNullable<ExposureBreakdown["dayEstimate"]> = {
    basis: "snaptrade_net_value", pnlBase: null, changePct: null,
    coveredAccounts: 0, totalAccounts: fetched.accounts.length,
  };
  const now = Date.parse(fetched.retrievedAt);
  if (!Number.isFinite(now)) return { closeMarks: saved, dayEstimate };
  const today = session(now).day;
  const weekday = new Date(today).getUTCDay();
  if (!weekday || weekday === 6) return { closeMarks: saved, dayEstimate };
  // Never bridge missing weekdays (including holidays) with a multi-day change.
  const previous = today - (weekday === 1 ? 3 : 1) * 86400000;
  const valid = saved.filter(m => Number.isFinite(Date.parse(m.asOf)) && Number.isFinite(m.amount));
  const prior = valid.filter(m => session(Date.parse(m.asOf)).day === previous);
  const closing = valid.filter(m => session(Date.parse(m.asOf)).day === today);
  const accountsAvailable = !fetched.partialFailures.some(f => f.scope === "accounts" || f.scope === "connections")
    && !fetched.connections.some(c => c.disabled);
  let opening = 0;
  let pnl = 0;
  let hasFlow = false;
  const seen = new Set<string>();
  for (const bundle of fetched.accounts) {
    const accountId = bundle.account.id;
    const nav = bundle.balances?.net_value;
    const asOf = bundle.balances?.data_freshness?.as_of;
    if (!accountId || seen.has(accountId) || !asOf || !nav?.currency || !String(nav.amount ?? "").trim()) continue;
    seen.add(accountId);
    const time = Date.parse(asOf);
    const amount = Number(nav.amount);
    if (!Number.isFinite(time) || !Number.isFinite(amount) || time > now) continue;
    const { day, minute } = session(time);
    if (day !== today) continue;
    // Keep the first available post-close mark, not the last intraday refresh.
    if (accountsAvailable && minute >= 960 && minute < 990 && !closing.some(m => m.accountId === accountId)) {
      closing.push({ accountId, asOf, currency: nav.currency, amount });
    }
    const start = prior.find(m => m.accountId === accountId);
    if (!start || start.currency !== base || nav.currency !== base || now - time > 30 * 60000) continue;
    const flows = cashFlows(bundle, Date.parse(start.asOf), time, base);
    if (!flows) continue;
    opening += start.amount;
    pnl += amount - start.amount - flows.net;
    hasFlow ||= flows.hasFlow;
    dayEstimate.coveredAccounts++;
  }
  const complete = accountsAvailable && seen.size > 0 && prior.length === seen.size &&
    dayEstimate.coveredAccounts === fetched.accounts.length && !fetched.partialFailures.length;
  if (complete) {
    dayEstimate.pnlBase = Math.round(pnl * 100) / 100;
    if (!hasFlow && opening > 0) dayEstimate.changePct = Math.round(pnl / opening * 10000) / 100;
  }
  return { closeMarks: [...prior, ...closing], dayEstimate };
}
