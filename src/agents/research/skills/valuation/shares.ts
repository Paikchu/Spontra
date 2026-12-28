import { readStoredAudits, type DisclosureArchiveEnv } from "../../../../foundation/financials/data/disclosure-audit.ts";
import type { DisclosureFact, FilingDisclosures } from "../../../../foundation/financials/runtime/disclosure-extraction.ts";
import { edgarArchiveCik } from "../../../../foundation/sec-archive/sec-sources.ts";

function consolidated(fact: DisclosureFact, cik: number, end: string) {
  const c = fact.context, unit = fact.unit;
  if (fact.status !== "parsed" || fact.kind !== "numeric" || fact.taxonomy !== "standard" || fact.nil
    || !c || Number(c.entity?.identifier) !== cik || c.period.end !== end
    || unit?.denominator.length !== 0 || unit.numerator.length !== 1 || !unit.numerator[0]?.name.endsWith(":shares")
    || !Number.isSafeInteger(Number(fact.numericValue)) || Number(fact.numericValue) <= 0) return false;
  // Class-specific facts and preferred shares must not be added to a reported total.
  return c.dimensions.every(d => d.kind === "explicit"
    && /^us-gaap:Statement(?:ClassOfStock|EquityComponents)Axis$/.test(d.axis.name)
    && d.member?.name === "us-gaap:CommonStockMember");
}

export function shareInputs(inventory: FilingDisclosures, start: string, end: string, cik: number) {
  const facts = inventory.facts.filter(f => consolidated(f, cik, end));
  function unique(rows: DisclosureFact[], label: string) {
    const fact = rows[0];
    if (!fact || new Set(rows.map(f => Number(f.numericValue))).size !== 1) return;
    const period = fact.context!.period;
    const amount = Number(fact.numericValue);
    const quote = [label, period.start ? period.start + " 至 " + end : end, fact.concept.name,
      fact.context!.dimensions.map(d => d.value).join(",") || "合并", amount + " 股"].join(" | ");
    return { amount, scale: 1 as const, sourceId: "capital", quote };
  }
  const spot = facts.filter(f => f.context!.period.kind === "instant"
    && (f.concept.name === "us-gaap:CommonStockSharesOutstanding"
      || (f.concept.name === "us-gaap:SharesOutstanding" && f.context!.dimensions.length > 0)));
  const weighted = facts.filter(f => f.concept.name === "us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding"
    && f.context!.period.kind === "duration" && f.context!.period.start);
  const quarter = weighted.filter(f => f.context!.period.start === start);
  const annual = weighted.filter(f => {
    const days = (Date.parse(end) - Date.parse(f.context!.period.start!)) / 86_400_000 + 1;
    return days >= 350 && days <= 378;
  });
  const shares = unique(spot, "期末在外普通股");
  const dilutedShares = unique(quarter.length ? quarter : annual, "稀释加权平均股数");
  return { shares, dilutedShares };
}

// Debt due within a year and finance leases can be embedded in broader
// balance-sheet captions. Surface the footnotes, without summing overlapping facts.
export function debtLines(inventory: FilingDisclosures, end: string, cik: number, currency: string) {
  const amounts = new Map<string, Set<number>>();
  for (const f of inventory.facts) {
    const c = f.context, u = f.unit;
    if (f.status !== "parsed" || f.kind !== "numeric" || f.taxonomy !== "standard" || f.nil ||
      !c || c.period.kind !== "instant" || c.period.end !== end || c.dimensions.length || Number(c.entity?.identifier) !== cik ||
      !u || u.numerator.length !== 1 || u.denominator.length || u.numerator[0]?.namespaceUri !== "http://www.xbrl.org/2003/iso4217" ||
      u.numerator[0].name.split(":").at(-1) !== currency || !f.numericValue ||
      !/^us-gaap:(?:DebtCurrent|LongTermDebtCurrent|NotesPayableCurrent|ShortTermBorrowings|CommercialPaper|FinanceLeaseLiability(?:Current|Noncurrent)?)$/.test(f.concept.name)) continue;
    const amount = Number(f.numericValue);
    if (!Number.isFinite(amount) || amount < 0) continue;
    const values = amounts.get(f.concept.name) ?? new Set<number>();
    values.add(amount);
    amounts.set(f.concept.name, values);
  }
  const rows = [...amounts].flatMap(([key, values]) => values.size === 1
    ? [[end, key, [...values][0], currency].join(" | ")] : []);
  return rows.length ? ["## 同期期末借款及融资租赁附注（本币基础单位）",
    "短期借款、长期债务流动部分和融资租赁可能列在其他负债。逐项核实，合计与明细不可相加，未列示不代表零。",
    ...rows].join("\n") : "";
}

export async function archivedCapitalInputs(env: DisclosureArchiveEnv, ticker: string, asOf: string, currency: string,
  quarter: { periodStart: string; periodEnd: string; source: string }) {
  const { periodEnd } = quarter;
  const cik = quarter.source.split(/\s+/).map(edgarArchiveCik).find(Boolean);
  if (!cik) return;
  const audits = await readStoredAudits(env.DB, ticker, periodEnd);
  const audit = audits.find(a => a.source.reportDate === periodEnd && /^10-[QK](?:\/A)?$/.test(a.source.form)
    && edgarArchiveCik(a.source.documentUrl) === cik && a.archivedAt <= asOf && a.source.filedAt <= asOf.slice(0, 10));
  if (!audit?.inventoryKey) return;
  const object = await env.SEC_FILINGS.get(audit.inventoryKey);
  if (!object) return;
  const inventory = JSON.parse(await object.text()) as FilingDisclosures;
  const { source } = inventory;
  if (source.ticker !== ticker || source.accessionNumber !== audit.source.accessionNumber
    || source.documentUrl !== audit.source.documentUrl || source.reportDate !== periodEnd || source.filedAt !== audit.source.filedAt)
    throw new Error("资本披露与财报档案不匹配");
  const inputs = shareInputs(inventory, quarter.periodStart, periodEnd, cik);
  const notes = debtLines(inventory, periodEnd, cik, currency);
  const hasShares = inputs.shares || inputs.dilutedShares;
  if (!hasShares && !notes) return;
  const text = [hasShares && "## 普通股股数（单位为股，倍率 1）",
    "[" + source.form + " · " + source.accessionNumber + " · " + source.filedAt + "](" + source.documentUrl + ")",
    inputs.shares?.quote, inputs.dilutedShares?.quote, notes].filter(Boolean).join("\n");
  return { ...inputs, text };
}
