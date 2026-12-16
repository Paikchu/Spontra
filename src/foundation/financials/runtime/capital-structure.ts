import { z } from "zod";
import { isSecUrl, SEC_INLINE_TRANSFORM_NAMESPACE } from "../../sec-archive/sec-sources.ts";
import type { FinancialStatements, StatementCell, StatementTable } from "./financial-statements.ts";
import type { DisclosureFact, FilingDisclosures } from "./disclosure-extraction.ts";
import type {
  AssetGroup, BalanceSheet, CapitalFiling, CapitalLine, CapitalQuarter, CapitalSchedule, CapitalSource, CashFlowSection, CashFlowStatement,
  EquityGroup, FinancingGroup, InvestingGroup, LiabilityGroup, OperatingGroup, PublicCapitalStructure, RpoBucket, RpoDisclosure, ScheduleBucket, ScheduleKind, SupplementalGroup,
} from "../capital-structure-contract.ts";
import { daysBetween as days } from "../../../lib/dates.ts";

/**
 * Balance sheet and cash flow statement lines, read from the filing's own statement tables.
 * Rows, labels and order are the issuer's presentation; amounts come only from the XBRL facts tagged in
 * those cells, signed as the statement shows them. A statement is published only when its lines add up
 * to the totals the issuer reports; anything else is dropped, never estimated.
 */
export const CAPITAL_VERSION = "sec-capital-structure.v6";

type Fact = StatementCell["facts"][number];
/** `dimensional`: the amount is a member-tagged fact, as a segment subtotal printed on the face statement is. */
type Row = { label: string; concept: string; value: number | null; dimensional?: boolean };
type Line<G extends string> = Row & { value: number; group: G };
type Kind = "balance" | "cashflow";

const local = (concept: string) => concept.split(":").at(-1)!;
const nextDay = (date: string) => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 1e-9);
const sum = (rows: Array<{ value: number }>) => rows.reduce((total, row) => total + row.value, 0);
const currencyOf = (fact: Fact) => fact.unit?.match(/^iso4217:([A-Z]{3})$/)?.[1] ?? null;
const amountFact = (fact: Fact) => fact.status === "parsed" && fact.value !== null && /^-?\d+(?:\.\d+)?$/.test(fact.value) && currencyOf(fact) !== null;
const monetary = (fact: Fact) => amountFact(fact) && !fact.dimensions.length;
const decoration = /^(?:[$€£¥()%]|US\$|\)|—|–|-)?$/;
/** Statement cells often pad with zero-width and no-break spaces; they are not text. */
const clean = (text: string) => text.replace(/[\u200b-\u200d\ufeff\u00a0]/g, " ").replace(/\s+/g, " ").trim();

function statementKind(table: StatementTable): Kind | null {
  const kind = (text: string): Kind | null => /parenthetical/i.test(text) ? null
    : /\bbalance sheets?\b|\bstatements? of financial (?:position|condition)\b/i.test(text) ? "balance"
    : /\bstatements? of cash flows?\b|\bcash flows? statements?\b/i.test(text) ? "cashflow" : null;
  const heading = table.section.trim();
  if (/^(?:notes?\b|\d{1,2}[.\s:–—-]+\D)/i.test(heading)) return null;
  if (/\bstatements? of (?:income|operations|earnings|comprehensive|stockholders|shareholders|changes)/i.test(heading)) return null;
  // A table under the chapter heading is identified by the statement title printed right above it.
  return kind(heading) ?? kind(table.precedingText.slice(-300));
}

/** The first statement of this kind; a statement split across pages continues under the same heading. */
function statementTables(statements: FinancialStatements, kind: Kind): StatementTable[] {
  const start = statements.tables.findIndex(t => statementKind(t) === kind);
  if (start < 0) return [];
  const run = [statements.tables[start]];
  for (const table of statements.tables.slice(start + 1)) {
    if (table.section !== run[0].section || statementKind(table) !== kind) break;
    run.push(table);
  }
  return run;
}

const labelCell = (row: StatementTable["rows"][number]) => row.cells.find(c => clean(c.text) && !decoration.test(clean(c.text)) && !/^\(?[\d,.\s]+\)?$/.test(clean(c.text)));
const cleanLabel = (text: string) => clean(text).replace(/\*+$/, "").replace(/\s*\((?:\d{1,2}|[a-z])\)\s*$/i, "").replace(/[:：]\s*$/, "").trim();

/** Amounts carry the statement's sign: a payment tagged as a positive fact but printed in parentheses is an outflow. */
function rows(tables: StatementTable[], period: (fact: Fact) => boolean): { rows: Row[]; currencies: Set<string> } {
  const result: Row[] = [], currencies = new Set<string>();
  for (const table of tables) for (const row of table.rows) {
    const caption = labelCell(row), label = cleanLabel(caption?.text ?? "");
    let value: number | null = null, concept = "", dimensional = false;
    // Amounts quoted inside the caption (an allowance, a par value) describe the row; they are not its amount.
    for (const cell of row.cells) {
      if (cell === caption) continue;
      // The printed amount is the cell's fact; some issuers tag a face-statement line with a member, so a dimensional fact is used when it is the only one.
      const candidates = cell.facts.filter(f => amountFact(f) && period(f)), fact = candidates.find(monetary) ?? candidates[0];
      if (!fact) continue;
      const next = row.cells.find(c => c.column === cell.column + cell.colSpan);
      const negative = cell.text.includes("(") || /^\)/.test(next?.text.trim() ?? "") || /^[-−–]\s*[$\d]/.test(cell.text.trim());
      const magnitude = Math.abs(Number(fact.value));
      value = negative ? -magnitude : magnitude;
      concept = fact.concept;
      dimensional = fact.dimensions.length > 0;
      currencies.add(currencyOf(fact)!);
      break;
    }
    if (label || value !== null) result.push({ label, concept, value, dimensional });
  }
  return { rows: result, currencies };
}

const MONTHS: Record<string, number> = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const DURATION: Record<string, number> = { three: 3, six: 6, nine: 9, twelve: 12 };
type Column = { start: number; end: number; date: string; months: number | null };
const isAmount = (text: string) => /^\(?[-−]?\$?\s*[\d,]+(?:\.\d+)?\)?$|^[—–-]$/.test(clean(text).replace(/^\$\s*/, ""));

/**
 * Statements filed without XBRL (foreign issuers' 6-K exhibits): the period of each amount column comes from
 * the header dates above it, as printed. A column is used only when its date and, for flows, its duration are
 * both stated; note-reference columns carry no date and are never read as amounts.
 */
/** The first data row has a caption and an amount; a row of bare years is still the header. */
const firstDataRow = (table: StatementTable) => Math.max(0, table.rows.findIndex(row => cleanLabel(labelCell(row)?.text ?? "") && row.cells.some(c => c !== labelCell(row) && isAmount(c.text) && /\d/.test(c.text) && !/^(?:19|20)\d{2}$/.test(clean(c.text)))));

function headerColumns(table: StatementTable): Column[] {
  const first = firstDataRow(table);
  const header = table.rows.slice(0, first).flatMap((row, r) => row.cells.map(cell => ({ r, cell, text: clean(cell.text) }))).filter(h => h.text);
  const overlaps = (a: { column: number; colSpan: number }, b: { column: number; colSpan: number }) => a.column < b.column + b.colSpan && b.column < a.column + a.colSpan;
  const columns: Column[] = [];
  for (const h of header) {
    const full = h.text.match(/([a-z]+)\s+(\d{1,2}),?\s+((?:19|20)\d{2})/i), year = h.text.match(/^((?:19|20)\d{2})$/)?.[1];
    if (!full && !year) continue;
    const above = header.filter(x => x.r < h.r && overlaps(x.cell, h.cell)).map(x => x.text).join(" ");
    const context = `${above} ${h.text}`, dated = full ?? context.match(/([a-z]+)\s+(\d{1,2}),?/i);
    const month = dated && MONTHS[dated[1].toLowerCase()], day = dated && Number(dated[2]), y = full ? Number(full[3]) : Number(year);
    if (!month || !day || new Date(Date.UTC(y, month, 0)).getUTCDate() < day) continue;
    const length = context.match(/\b(three|six|nine|twelve)\s+months\s+ended/i)?.[1], annual = /\byears?\s+ended/i.test(context);
    columns.push({ start: h.cell.column, end: h.cell.column + h.cell.colSpan, date: `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, months: length ? DURATION[length.toLowerCase()] : annual ? 12 : null });
  }
  return columns;
}

function untaggedRows(tables: StatementTable[], pick: (columns: Column[]) => Column | undefined, issues: string[], name: string): { rows: Row[]; column: Column; currency: string } | null {
  const unit = tables[0].precedingText.slice(-400).match(/in (thousands|millions|billions) of (U\.?S\.? dollars|US dollars|USD)/i)
    ?? tables[0].precedingText.slice(-400).match(/(?:US\$|\$) in (thousands|millions|billions)/i);
  if (!unit) { issues.push(`${name}_UNTAGGED_UNIT_NOT_STATED`); return null; }
  const scale = { thousands: 1e3, millions: 1e6, billions: 1e9 }[unit[1].toLowerCase() as "thousands"]!;
  const column = pick(headerColumns(tables[0]));
  if (!column) { issues.push(`${name}_UNTAGGED_PERIOD_NOT_STATED`); return null; }
  const result: Row[] = [];
  for (const table of tables) for (const [index, row] of table.rows.entries()) {
    // Header rows keep their text (section headings) but never contribute amounts such as printed years.
    const caption = labelCell(row), label = cleanLabel(caption?.text ?? ""), header = index < firstDataRow(table);
    const cell = !header && row.cells.find(c => c !== caption && c.column < column.end && column.start < c.column + c.colSpan && isAmount(c.text));
    let value: number | null = null;
    if (cell) {
      const text = clean(cell.text).replace(/[$\s]/g, ""), next = row.cells.find(c => c.column === cell.column + cell.colSpan);
      const magnitude = /^[—–-]$/.test(text) ? 0 : Math.round(Number(text.replace(/[(),−-]/g, "")) * scale);
      value = text.startsWith("(") || /^[-−]/.test(text) || /^\)/.test(clean(next?.text ?? "")) ? -magnitude : magnitude;
    }
    if (label || value !== null) result.push({ label, concept: "", value });
  }
  return { rows: result, column, currency: "USD" };
}

/**
 * The rows must add up to the reported total. A row equal to the sum of the rows directly above it
 * (since the previous such row) is an unlabelled subtotal, such as net property after accumulated
 * depreciation; it is dropped only when that is what makes the section reconcile.
 */
function reconcile<T extends { value: number }>(items: T[], total: number): T[] | null {
  if (near(sum(items), total)) return items;
  const kept: T[] = [];
  let runStart = 0;
  for (const item of items) {
    let subtotal = false;
    for (let j = runStart; j <= kept.length - 2 && !subtotal; j++) subtotal = near(sum(kept.slice(j)), item.value);
    if (subtotal) runStart = kept.length;
    else kept.push(item);
  }
  return near(sum(kept), total) ? kept : null;
}

/** Rules test the concept and the issuer's label separately, so anchors apply to each. */
function classify<G extends string>(row: Row, rules: Array<[G, RegExp]>, fallback: G): G {
  return rules.find(([, pattern]) => pattern.test(local(row.concept)) || pattern.test(row.label))?.[0] ?? fallback;
}

const ASSET_RULES: Array<[AssetGroup, RegExp]> = [
  ["leaseAssets", /OperatingLeaseRightOfUse|operating lease right[- ]of[- ]use/i],
  ["investments", /Noncurrent.*(?:Securities|Investments)|(?:Securities|Investments).*Noncurrent|LongTermInvestments|EquityMethod|long-term investments|strategic investments/i],
  ["cash", /\bcash\b|CashAndCashEquivalents|RestrictedCash|MarketableSecurities|ShortTermInvestments|AvailableForSaleSecurities|marketable securities|short-term investments/i],
  ["receivables", /Receivable|receivable/i],
  ["inventory", /Inventor/i],
  ["intangibles", /Goodwill|Intangible/i],
  ["productive", /PropertyPlant|property|equipment|FinanceLeaseRightOfUse|AccumulatedDepreciation|LeasedAssets|DeferredCostsLeasing|lease vehicles/i],
  ["investments", /Investment/i],
];
const LIABILITY_RULES: Array<[LiabilityGroup, RegExp]> = [
  ["leases", /(?:Operating|Finance)LeaseLiabilit|^(?!.*Debt).*CapitalLeaseObligation|lease liabilit|lease obligation/i],
  ["customerAdvances", /ContractWithCustomerLiabilit|DeferredRevenue|CustomerDeposit|CustomerAdvance|deferred revenue|unearned revenue|customer (?:deposits|advances|prepayments)|contract liabilit/i],
  ["deferredTax", /DeferredIncomeTax|DeferredTax|deferred (?:income )?tax/i],
  ["debt", /Debt|Borrowing|NotesPayable|LoansPayable|CommercialPaper|LineOfCredit|ConvertibleNotes|SeniorNotes|\bdebt\b|borrowings|notes payable|credit facilit|term loan|convertible (?:senior )?notes|senior notes/i],
  ["payables", /AccountsPayable|Accrued|InterestPayable|TaxesPayable|EmployeeRelated|payable|accrued/i],
];
const EQUITY_RULES: Array<[EquityGroup, RegExp]> = [
  // "ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue" is permanent equity (preferred the holder cannot put back); only equity redeemable at the holder's option is temporary.
  ["redeemable", /TemporaryEquity|RedeemableNoncontrolling|^(?!.*NonredeemableOrRedeemable).*redeemable/i],
  ["noncontrolling", /MinorityInterest|noncontrolling|non-controlling/i],
  ["retained", /RetainedEarnings|AccumulatedDeficit|retained earnings|accumulated deficit/i],
  ["otherEquity", /AccumulatedOtherComprehensive|other comprehensive/i],
  ["paidIn", /CommonStock|PreferredStock|AdditionalPaidIn|TreasuryStock|paid-in|common stock|preferred stock|treasury|capital/i],
];
const INVESTING_RULES: Array<[InvestingGroup, RegExp]> = [
  ["capex", /PaymentsToAcquire(?:PropertyPlantAndEquipment|ProductiveAssets|OtherPropertyPlantAndEquipment)|PaymentsForCapitalImprovements|capital expenditure|purchases? of property|purchases? of (?:property|equipment)|additions to property/i],
  ["acquisitions", /AcquireBusinesses|business combination|acquisitions? of (?:businesses|subsidiaries|companies)|acquisitions?,? net of cash/i],
  ["investments", /Securities|Investment|JointVenture|NotesReceivable|marketable|investments?|maturities|term deposits/i],
];
const FINANCING_RULES: Array<[FinancingGroup, RegExp]> = [
  ["leasePrincipal", /FinanceLeasePrincipal|CapitalLeaseObligations|finance lease/i],
  ["equityIssued", /sale of treasury (?:stock|shares)|proceeds from (?:the )?issuance of [^,;]*warrants|ProceedsFromIssuanceOf\w*(?:CommonStock|PrivatePlacement|InitialPublicOffering|PreferredStock|Warrants)|ProceedsFromStockOptionsExercised|ProceedsFromStockPlans|ProceedsFromIssuanceOfSharesUnder|EmployeeStockPurchase|issuances? of [^,;]*?(?:common|preferred|ordinary) (?:stock|shares)|initial public offering|private placement|exercises? of (?:stock |share )?options|at-the-market|employee stock purchase/i],
  ["debtRepaid", /^Repayments|RepaymentsOf|repayments? of|principal payments on|redemptions? of (?:notes|debt|convertible)|extinguishment/i],
  ["debtIssued", /^ProceedsFrom.*(?:Debt|Notes|Borrowing|LinesOfCredit|Loan|CommercialPaper)|proceeds from (?:the )?(?:issuance of )?(?:debt|notes|borrowings|term loans?|credit facilit|convertible|senior)|borrowings under/i],
  ["buybacks", /PaymentsForRepurchaseOf(?:Common|Equity)|repurchases? of (?:common |class [a-z] )?(?:stock|shares)|share repurchase|treasury stock/i],
  ["dividends", /PaymentsOfDividends|dividends? paid|payments? of dividends/i],
];
/** Borrowings are often presented net ("proceeds from (repayments of) commercial paper"); the amount's sign says which way cash moved. */
const debtBySign = (group: FinancingGroup, value: number): FinancingGroup => group === "debtIssued" || group === "debtRepaid" ? value >= 0 ? "debtIssued" : "debtRepaid" : group;
const SUPPLEMENTAL_RULES: Array<[SupplementalGroup, RegExp]> = [
  ["interestPaid", /InterestPaid|paid for interest/i],
  ["taxesPaid", /IncomeTaxesPaid|paid for (?:income )?taxes/i],
  ["unpaidCapex", /CapitalExpendituresIncurredButNotYetPaid|^(?:liabilities|accounts payable|accrued)[^.]*(?:property|equipment)|(?:property|equipment)[^.]*(?:included in|in) (?:accounts payable|accrued)|^unpaid/i],
  ["leaseAssetsObtained", /RightOfUseAssetObtainedInExchange|right-of-use assets? (?:obtained|acquired)/i],
];

const sideTotals: Record<string, "assets" | "currentAssets" | "liabilities" | "currentLiabilities" | "balancing" | "parentEquity" | "equity" | "subtotal"> = {
  Assets: "assets", AssetsCurrent: "currentAssets", AssetsNoncurrent: "subtotal", Liabilities: "liabilities", LiabilitiesCurrent: "currentLiabilities",
  LiabilitiesNoncurrent: "subtotal", LiabilitiesAndStockholdersEquity: "balancing", StockholdersEquity: "parentEquity",
  StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: "equity", TemporaryEquityCarryingAmountIncludingPortionAttributableToNoncontrollingInterests: "subtotal",
};
/** Totals printed without a tagged concept are recognised by their label. */
function labelTotal(label: string): (typeof sideTotals)[string] | undefined {
  if (/^total assets$/i.test(label)) return "assets";
  if (/^total current assets$/i.test(label)) return "currentAssets";
  if (/^total liabilities,? .*(?:and|&) .*(?:equity|deficit)$/i.test(label)) return "balancing";
  if (/^total liabilities$/i.test(label)) return "liabilities";
  if (/^total current liabilities$/i.test(label)) return "currentLiabilities";
  if (/^total .*equity attributable to/i.test(label)) return "parentEquity";
  if (/^total (?:(?:stockholders|shareholders)['’]? )?(?:equity|deficit)$/i.test(label)) return "equity";
  if (/^total (?:non-?current|long-term) (?:assets|liabilities)$/i.test(label)) return "subtotal";
  return undefined;
}
const equityStarts = (row: Row) => /^(?:TemporaryEquity|CommonStock|PreferredStockValue|AdditionalPaidInCapital|RetainedEarnings|TreasuryStock|AccumulatedOtherComprehensive|StockholdersEquity|MinorityInterest|RedeemableNoncontrolling)/.test(local(row.concept))
  || /^(?:commitments and contingencies|(?:total )?(?:stockholders|shareholders|members|partners)['’]? (?:equity|deficit)|equity\b|redeemable )/i.test(row.label);

/** Captions that describe share classes and par values run to hundreds of characters; the line keeps their head. */
function shortLabel(label: string) {
  if (label.length <= 120) return label;
  const head = label.split(/[:;,(]/)[0].trim();
  return head.length >= 4 ? head : label.slice(0, 117) + "…";
}

/** Reconciled rows become published lines; rows printed as a dash or zero carry no amount and are left out. */
function ids<G extends string>(lines: Array<Line<G>>): CapitalLine<G>[] {
  const seen = new Map<string, number>();
  return lines.filter(line => line.value !== 0).map(line => {
    const base = local(line.concept) || shortLabel(line.label).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 120);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { id: count > 1 ? `${base}~${count}` : base, label: shortLabel(line.label), concept: line.concept, group: line.group, value: String(line.value) };
  });
}

export function extractBalanceSheet(statements: FinancialStatements, source: CapitalSource, issues: string[] = []): BalanceSheet | null {
  const tables = statementTables(statements, "balance");
  if (!tables.length) { issues.push("BALANCE_SHEET_NOT_LOCATED"); return null; }
  const instants = tables.flatMap(t => t.rows.flatMap(r => r.cells.flatMap(c => c.facts))).filter(f => monetary(f) && f.period?.kind === "instant" && f.period.end);
  let asOf = instants.map(f => f.period!.end!).sort().at(-1);
  let read: { rows: Row[]; currencies: Set<string> };
  if (asOf) read = rows(tables, f => f.period?.kind === "instant" && f.period.end === asOf);
  else {
    const untagged = untaggedRows(tables, columns => columns.filter(c => c.months === null).sort((a, b) => b.date.localeCompare(a.date))[0], issues, "BALANCE_SHEET");
    if (!untagged) return null;
    asOf = untagged.column.date;
    read = { rows: untagged.rows, currencies: new Set([untagged.currency]) };
  }
  if (read.currencies.size !== 1) { issues.push("BALANCE_SHEET_CURRENCY_MIXED"); return null; }
  const totals: Partial<Record<(typeof sideTotals)[string], number>> = {};
  const leaves = { asset: [] as Row[], liability: [] as Row[], equity: [] as Row[] };
  let side: "asset" | "liability" | "equity" | "done" = "asset";
  for (const row of read.rows) {
    if (side === "done") break;
    // A member-tagged total (one segment's assets) and an unlabelled amount are subtotals of the lines above them.
    const known = sideTotals[local(row.concept)] ?? labelTotal(row.label);
    const total = row.value !== null && (row.dimensional || !row.label) ? known ? "subtotal" : row.label ? undefined : "subtotal" : known;
    if (total === "assets") { totals.assets = row.value!; side = "liability"; continue; }
    if (total === "balancing") { totals.balancing = row.value!; side = "done"; continue; }
    if (total === "liabilities" && side === "liability") { totals.liabilities = row.value!; side = "equity"; continue; }
    if (side === "liability" && equityStarts(row)) side = "equity";
    if (total) { if (total !== "subtotal") totals[total] = row.value!; continue; }
    if (row.value === null || /^total\b/i.test(row.label)) continue;
    leaves[side].push(row);
  }
  if (totals.assets === undefined || totals.balancing === undefined) { issues.push("BALANCE_SHEET_TOTALS_MISSING"); return null; }
  if (!near(totals.assets, totals.balancing)) { issues.push("BALANCE_SHEET_DOES_NOT_BALANCE"); return null; }
  const assets = reconcile(leaves.asset.map(r => ({ ...r, value: r.value!, group: classify(r, ASSET_RULES, "other") })), totals.assets);
  const equityRows = leaves.equity.map(r => ({ ...r, value: r.value!, group: classify(r, EQUITY_RULES, "paidIn") }));
  const liabilityRows = leaves.liability.map(r => ({ ...r, value: r.value!, group: classify(r, LIABILITY_RULES, "other") }));
  // The liability/equity boundary is verified by a reported total on at least one side of it.
  let liabilities: Array<Line<LiabilityGroup>> | null = null, equity: Array<Line<EquityGroup>> | null = null;
  if (totals.liabilities !== undefined) {
    liabilities = reconcile(liabilityRows, totals.liabilities);
    equity = reconcile(equityRows, totals.balancing - totals.liabilities);
  } else {
    const equityTotal = totals.equity ?? totals.parentEquity;
    const counted = equityRows.filter(r => r.group !== "redeemable" && (totals.equity !== undefined || r.group !== "noncontrolling"));
    if (equityTotal !== undefined && reconcile(counted, equityTotal)) {
      equity = reconcile(equityRows, totals.balancing - sum(liabilityRows));
      liabilities = equity && reconcile(liabilityRows, totals.balancing - sum(equity));
    } else issues.push("LIABILITY_EQUITY_BOUNDARY_UNVERIFIED");
  }
  if (!assets || !liabilities || !equity) {
    issues.push(`BALANCE_SHEET_UNRECONCILED:${[!assets && "assets", !liabilities && "liabilities", !equity && "equity"].filter(Boolean).join(",")}`);
    return null;
  }
  return {
    asOf, currency: [...read.currencies][0], assets: ids(assets), liabilities: ids(liabilities), equity: ids(equity),
    totals: { assets: String(totals.assets), liabilities: String(sum(liabilities)), equity: String(sum(equity)),
      currentAssets: totals.currentAssets === undefined ? null : String(totals.currentAssets),
      currentLiabilities: totals.currentLiabilities === undefined ? null : String(totals.currentLiabilities) },
    source,
  };
}

type CashSection = "operating" | "investing" | "financing";
const SECTION_ORDER: Array<"pre" | CashSection> = ["pre", "operating", "investing", "financing"];

export function extractCashFlow(statements: FinancialStatements, source: CapitalSource, issues: string[] = [], months?: 3 | 6 | 9 | 12): CashFlowStatement | null {
  const tables = statementTables(statements, "cashflow");
  if (!tables.length) { issues.push("CASH_FLOW_NOT_LOCATED"); return null; }
  const durations = tables.flatMap(t => t.rows.flatMap(r => r.cells.flatMap(c => c.facts))).filter(f => monetary(f) && f.period?.kind === "duration" && f.period.start && f.period.end);
  const end = durations.map(f => f.period!.end!).sort().at(-1);
  // An issuer can report a quarter, fiscal YTD and rolling year on the same date.
  const start = durations.filter(f => {
    const period = f.period!;
    if (period.end !== end) return false;
    const span = days(period.start!, end!);
    return months ? Math.abs(span - months * 30.44) <= 20 : span >= 70 && span <= 380;
  }).map(f => f.period!.start!).sort()[0];
  if (months && durations.length && !start) return null;
  let read: { rows: Row[]; currencies: Set<string> }, periodStart = start, periodEnd = end;
  if (end && start) read = rows(tables, f => f.period?.kind === "duration" && f.period.start === start && f.period.end === end);
  else {
    const untagged = untaggedRows(tables, columns => columns.filter(c => c.months !== null && (!months || c.months === months)).sort((a, b) => b.date.localeCompare(a.date) || b.months! - a.months!)[0], issues, "CASH_FLOW");
    if (!untagged) return null;
    const startDate = new Date(Date.parse(untagged.column.date) + 86400000);
    startDate.setUTCMonth(startDate.getUTCMonth() - untagged.column.months!);
    periodEnd = untagged.column.date;
    periodStart = startDate.toISOString().slice(0, 10);
    read = { rows: untagged.rows, currencies: new Set([untagged.currency]) };
  }
  if (read.currencies.size !== 1) { issues.push("CASH_FLOW_CURRENCY_MIXED"); return null; }
  let section: (typeof SECTION_ORDER)[number] | "tail" | "supplemental" = "pre", workingCapital = false;
  const leaves: Record<CashSection, Row[]> = { operating: [], investing: [], financing: [] }, workingRows = new Set<Row>();
  const totals: Partial<Record<CashSection | "fx" | "net", number>> = {};
  const supplemental: Row[] = [];
  for (const row of read.rows) {
    const concept = local(row.concept), text = row.label;
    const heading = row.value === null && (["operating", "investing", "financing"] as const).find(s => new RegExp(`${s} activities`, "i").test(text));
    if (heading && section !== "tail" && section !== "supplemental" && SECTION_ORDER.indexOf(heading) > SECTION_ORDER.indexOf(section)) { section = heading; continue; }
    if (row.value === null) { if (section === "operating" && /changes in (?:operating )?(?:assets and liabilities|working capital)|working capital/i.test(text)) workingCapital = true; continue; }
    const totalOf = concept.match(/^NetCashProvidedByUsedIn(Operating|Investing|Financing)Activities$/)?.[1]?.toLowerCase() as CashSection | undefined
      ?? (/^net cash\b/i.test(text) && !/continuing|discontinued/i.test(text) ? (["operating", "investing", "financing"] as const).find(s => text.toLowerCase().includes(s)) : undefined);
    if (totalOf) { totals[totalOf] = row.value; if (totalOf === "financing") section = "tail"; continue; }
    if ((/ContinuingOperations$/.test(concept) && /^NetCashProvidedByUsedIn/.test(concept)) || (/^net cash\b/i.test(text) && /\bcontinuing operations/i.test(text)) || !text) continue;
    if (section === "tail" || section === "supplemental") {
      if (/^EffectOfExchangeRateOn/.test(concept) || /effect of (?:foreign )?(?:currency )?exchange rate/i.test(text)) { totals.fx = row.value; continue; }
      if (/PeriodIncreaseDecrease/.test(concept) || /^net (?:increase|decrease|change)/i.test(text)) { totals.net = row.value; section = "supplemental"; continue; }
      if (section === "supplemental" && !/^total\b/i.test(text) && !/\b(?:beginning|end) of (?:the )?(?:period|year)\b/i.test(text)) supplemental.push(row);
      continue;
    }
    if (section === "pre" || /^total\b/i.test(text)) continue;
    leaves[section].push(row);
    if (section === "operating" && (workingCapital || /^IncreaseDecrease/.test(concept))) workingRows.add(row);
  }
  if (totals.operating === undefined || totals.investing === undefined || totals.financing === undefined) { issues.push("CASH_FLOW_TOTALS_MISSING"); return null; }
  const net = totals.net ?? totals.operating + totals.investing + totals.financing + (totals.fx ?? 0);
  if (!near(totals.operating + totals.investing + totals.financing + (totals.fx ?? 0), net)) { issues.push("CASH_FLOW_DOES_NOT_FOOT"); return null; }
  const operatingGroup = (row: Row): OperatingGroup => /Discontinued/.test(row.concept) ? "other"
    : /^(?:NetIncomeLoss|ProfitLoss|IncomeLossFromContinuingOperations|NetIncomeLossAttributableToParent)$/.test(local(row.concept)) || /^net (?:income|loss|earnings)/i.test(row.label) ? "netIncome"
    : workingRows.has(row) ? "workingCapital" : "nonCash";
  const sectionOf = <G extends string>(name: CashSection, group: (row: Row) => G): CashFlowSection<G> => {
    const lines = reconcile(leaves[name].map(r => ({ ...r, value: r.value!, group: group(r) })), totals[name]!);
    if (!lines) issues.push(`CASH_FLOW_${name.toUpperCase()}_LINES_UNRECONCILED`);
    return { total: String(totals[name]), lines: lines && ids(lines) };
  };
  return {
    periodStart: periodStart!, periodEnd: periodEnd!, currency: [...read.currencies][0], basis: "reported",
    operating: sectionOf("operating", operatingGroup),
    investing: sectionOf("investing", r => classify(r, INVESTING_RULES, "other")),
    financing: sectionOf("financing", r => debtBySign(classify(r, FINANCING_RULES, "other"), r.value!)),
    fxEffect: totals.fx === undefined ? null : String(totals.fx), netChange: String(net),
    supplemental: ids(supplemental.slice(0, 30).map(r => ({ ...r, value: r.value!, group: classify(r, SUPPLEMENTAL_RULES, "other") }))),
    sources: [source],
  };
}

/* ---------- Remaining performance obligations ---------- */

const RPO = "RevenueRemainingPerformanceObligation", RPO_SHARE = RPO + "Percentage", RPO_PERIOD = RPO + "ExpectedTimingOfSatisfactionPeriod1";
const RPO_AXIS = RPO + "ExpectedTimingOfSatisfactionStartDateAxis";
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, "twenty-four": 24, "thirty-six": 36, "forty-eight": 48, sixty: 60 };

/** ISO/word durations, or whole months tagged with the SEC's durmonth transform. */
function timingMonths(text: string | null, format: DisclosureFact["format"] = null): number | null {
  if (!text) return null;
  const value = text.trim().toLowerCase();
  const iso = value.match(/^p(?:(\d+)y)?(?:(\d+)m)?$/);
  if (iso && (iso[1] || iso[2])) return Number(iso[1] ?? 0) * 12 + Number(iso[2] ?? 0);
  if (format?.namespaceUri === SEC_INLINE_TRANSFORM_NAMESPACE && local(format.name).toLowerCase() === "durmonth" && /^\d+$/.test(value)) return Number(value);
  const words = value.match(/^([a-z-]+|\d+)\s+(year|month)s?$/);
  if (!words) return null;
  const count = /^\d+$/.test(words[1]) ? Number(words[1]) : WORDS[words[1]];
  return count == null ? null : words[2] === "year" ? count * 12 : count;
}

const usGaap = (f: DisclosureFact, name: string) => f.concept.name.replace(/^.*:/, "") === name && (f.taxonomy === "standard" || /fasb\.org\/us-gaap/.test(f.concept.namespaceUri ?? ""));
const factCurrency = (f: DisclosureFact) => f.unit?.numerator[0]?.name.replace(/^.*:/, "").toUpperCase() ?? null;

/**
 * The RPO total and its expected-timing buckets from the revenue note. The total is the undimensioned
 * instant at the latest period end the filing reports; buckets are the facts on typed start-date
 * contexts at that same instant, with the bucket length read from the timing text tagged beside them.
 * Nothing is derived: a filing that states only shares has no amounts, and vice versa.
 */
function extractRpo(disclosures: FilingDisclosures, source: CapitalSource): RpoDisclosure | null {
  // The timing words carry an SEC transform the extractor does not implement; their source text is still exact.
  const facts = disclosures.facts.filter(f => (f.status === "parsed" || (usGaap(f, RPO_PERIOD) && f.rawValue)) && f.context?.period.kind === "instant" && f.context.period.end);
  const totals = facts.filter(f => f.kind === "numeric" && f.numericValue != null && usGaap(f, RPO) && !f.context!.dimensions.length && /^[A-Z]{3}$/.test(factCurrency(f) ?? ""));
  const asOf = totals.map(f => f.context!.period.end!).sort().at(-1);
  if (!asOf) return null;
  const total = totals.find(f => f.context!.period.end === asOf)!;
  const typed = facts.filter(f => f.context!.period.end === asOf && f.context!.dimensions.some(d => d.kind === "typed" && d.axis.name.replace(/^.*:/, "") === RPO_AXIS));
  const byContext = new Map<string, RpoBucket>();
  for (const f of typed) {
    const key = f.contextRef ?? f.context!.id ?? "";
    const bucket = byContext.get(key) ?? { start: f.context!.dimensions.find(d => d.kind === "typed")?.value.trim() || null, months: null, share: null, amount: null };
    if (usGaap(f, RPO_SHARE) && f.kind === "numeric" && f.numericValue != null) bucket.share = f.numericValue;
    else if (usGaap(f, RPO) && f.kind === "numeric" && f.numericValue != null) bucket.amount = f.numericValue;
    else if (usGaap(f, RPO_PERIOD)) bucket.months = timingMonths(f.normalizedValue ?? f.rawValue, f.format);
    byContext.set(key, bucket);
  }
  const buckets = [...byContext.values()].filter(b => b.share != null || b.amount != null)
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "") || (a.months ?? 0) - (b.months ?? 0));
  const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  const ranges = [...disclosures.documentText.matchAll(/(\d+(?:\.\d+)?)\s*%\s+(?:[a-z]+\s+){0,12}between\s+months?\s+(\d+)\s+and\s+(\d+)/gi)]
    .map(match => ({ share: Number(match[1]) / 100, from: Number(match[2]) - 1, to: Number(match[3]) }));
  // Visible ranges resolve a conflicting tag only when both the percentage and typed start identify the same bucket.
  for (const bucket of buckets) {
    if (!bucket.start || bucket.share == null) continue;
    const from = Math.max(0, monthIndex(bucket.start) - monthIndex(asOf) - 1);
    const lengths = new Set(ranges.filter(range => range.share === Number(bucket.share) && range.from === from && range.to > from).map(range => range.to - range.from));
    if (lengths.size) bucket.months = lengths.size === 1 ? [...lengths][0] : null;
  }
  return { asOf, currency: factCurrency(total)!, total: total.numericValue!, buckets, source };
}

/* ---------- Payment schedules by year ---------- */

/** Year buckets as the taxonomy tags them: six concepts per series, from the next twelve months to "thereafter". */
const YEARS = 6;
type Series = { buckets: string[]; totals: string[] };
const series = (buckets: string[], totals: string[]): Series => ({ buckets, totals });
const debtSeries = series(
  ["LongTermDebtMaturitiesRepaymentsOfPrincipalInNextTwelveMonths", "LongTermDebtMaturitiesRepaymentsOfPrincipalInYearTwo", "LongTermDebtMaturitiesRepaymentsOfPrincipalInYearThree",
    "LongTermDebtMaturitiesRepaymentsOfPrincipalInYearFour", "LongTermDebtMaturitiesRepaymentsOfPrincipalInYearFive", "LongTermDebtMaturitiesRepaymentsOfPrincipalAfterYearFive"],
  ["LongTermDebt", "LongTermDebtAndFinanceLeaseObligations"],
);
const operatingLeaseSeries = series(
  ["LesseeOperatingLeaseLiabilityPaymentsDueNextTwelveMonths", "LesseeOperatingLeaseLiabilityPaymentsDueYearTwo", "LesseeOperatingLeaseLiabilityPaymentsDueYearThree",
    "LesseeOperatingLeaseLiabilityPaymentsDueYearFour", "LesseeOperatingLeaseLiabilityPaymentsDueYearFive", "LesseeOperatingLeaseLiabilityPaymentsDueAfterYearFive"],
  ["LesseeOperatingLeaseLiabilityPaymentsDue"],
);
const financeLeaseSeries = series(
  ["FinanceLeaseLiabilityPaymentsDueNextTwelveMonths", "FinanceLeaseLiabilityPaymentsDueYearTwo", "FinanceLeaseLiabilityPaymentsDueYearThree",
    "FinanceLeaseLiabilityPaymentsDueYearFour", "FinanceLeaseLiabilityPaymentsDueYearFive", "FinanceLeaseLiabilityPaymentsDueAfterYearFive"],
  ["FinanceLeaseLiabilityPaymentsDue"],
);
const purchaseSeries = series(
  ["PurchaseObligationDueInNextTwelveMonths", "PurchaseObligationDueInSecondYear", "PurchaseObligationDueInThirdYear",
    "PurchaseObligationDueInFourthYear", "PurchaseObligationDueInFifthYear", "PurchaseObligationDueAfterFifthYear"],
  ["PurchaseObligation"],
);
const unrecordedPurchaseSeries = series(
  ["UnrecordedUnconditionalPurchaseObligationDueWithinOneYear", "UnrecordedUnconditionalPurchaseObligationDueInSecondYear", "UnrecordedUnconditionalPurchaseObligationDueInThirdYear",
    "UnrecordedUnconditionalPurchaseObligationDueInFourthYear", "UnrecordedUnconditionalPurchaseObligationDueInFifthYear", "UnrecordedUnconditionalPurchaseObligationDueAfterFiveYears"],
  ["UnrecordedUnconditionalPurchaseObligation", "UnrecordedUnconditionalPurchaseObligationBalanceSheetAmount"],
);

/** Exact decimal strings added without floating point: the inventory's values are already scaled and signed. */
function addDecimals(a: string, b: string): string {
  const parse = (s: string) => { const [int, frac = ""] = s.replace("-", "").split("."); return { negative: s.startsWith("-"), int, frac }; };
  const x = parse(a), y = parse(b), places = Math.max(x.frac.length, y.frac.length);
  const digits = (v: ReturnType<typeof parse>) => BigInt(v.int + v.frac.padEnd(places, "0")) * BigInt(v.negative ? -1 : 1);
  const total = digits(x) + digits(y), negative = total < BigInt(0), text = (negative ? -total : total).toString().padStart(places + 1, "0");
  const out = places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text;
  return negative ? `-${out}` : out;
}

/** Undimensioned, parsed, currency-denominated instants: the only facts a schedule is read from. */
function scheduleFacts(disclosures: FilingDisclosures): DisclosureFact[] {
  return disclosures.facts.filter(f => f.status === "parsed" && f.kind === "numeric" && f.numericValue != null
    && f.context?.period.kind === "instant" && f.context.period.end && !f.context.dimensions.length && /^[A-Z]{3}$/.test(factCurrency(f) ?? ""));
}

/** The first fact tagging `concept` at `asOf`; a value tagged twice (in the table and the text) is the same amount. */
const factAt = (facts: DisclosureFact[], concept: string, asOf: string) => facts.find(f => usGaap(f, concept) && f.context!.period.end === asOf);

/**
 * One series at one instant: the year buckets tagged there (0–12, 12–24, … months, then "thereafter") and its total.
 * Only buckets the issuer tags appear; a missing year stays missing rather than being read as zero.
 */
function readSeries(facts: DisclosureFact[], s: Series, asOf: string): { buckets: Map<number, string>; total: string | null; currency: string | null } {
  const buckets = new Map<number, string>();
  let currency: string | null = null;
  s.buckets.forEach((concept, year) => { const f = factAt(facts, concept, asOf); if (f) { buckets.set(year, f.numericValue!); currency ??= factCurrency(f); } });
  const total = s.totals.map(concept => factAt(facts, concept, asOf)).find(Boolean)?.numericValue ?? null;
  return { buckets, total, currency };
}

/**
 * The instant a series is tagged at: the filing's period end is the instant carrying the most buckets, and when
 * two instants tie (a 10-K that restates last year's ladder in full) the later one is the current period's.
 */
function seriesInstant(facts: DisclosureFact[], candidates: Series[]): string | null {
  const count = new Map<string, number>();
  for (const f of facts) if (candidates.some(s => s.buckets.some(concept => usGaap(f, concept)))) count.set(f.context!.period.end!, (count.get(f.context!.period.end!) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? null;
}

const bucketList = (buckets: Map<number, string>): ScheduleBucket[] => [...buckets.entries()].sort((a, b) => a[0] - b[0])
  .map(([year, amount]) => ({ from: year * 12, to: year === YEARS - 1 ? null : (year + 1) * 12, amount }));

/**
 * Payment schedules from the notes, read from the year-bucket concepts the taxonomy defines: long-term debt principal
 * by maturity year, lease payments due, and purchase obligations. Every amount is an undimensioned fact at the one
 * instant the series shares (the filing's period end); a schedule stating fewer than two buckets is not a ladder and
 * is left out. Nothing is derived: the total is published only when the issuer tags it at that same instant.
 */
function extractSchedules(disclosures: FilingDisclosures, source: CapitalSource): CapitalSchedule[] {
  const facts = scheduleFacts(disclosures);
  const schedules: CapitalSchedule[] = [];
  const publish = (kind: ScheduleKind, asOf: string | null, read: ReturnType<typeof readSeries>) => {
    if (asOf && read.buckets.size >= 2 && read.currency) schedules.push({ kind, asOf, currency: read.currency, total: read.total, buckets: bucketList(read.buckets), source });
  };
  const debtAsOf = seriesInstant(facts, [debtSeries]);
  if (debtAsOf) publish("debtMaturities", debtAsOf, readSeries(facts, debtSeries, debtAsOf));

  // One lease schedule: operating and finance lease payments are the same cash commitment by year, so a filing
  // that tags both series at the instant is published as their per-bucket sum. The total follows the same rule:
  // both totals added when finance buckets were included, the operating total alone when there were none, and
  // null when finance buckets were summed in but their total is not tagged (a partial total would not foot).
  const leaseAsOf = seriesInstant(facts, [operatingLeaseSeries, financeLeaseSeries]);
  if (leaseAsOf) {
    const operating = readSeries(facts, operatingLeaseSeries, leaseAsOf), finance = readSeries(facts, financeLeaseSeries, leaseAsOf);
    const buckets = new Map(operating.buckets);
    for (const [year, amount] of finance.buckets) buckets.set(year, buckets.has(year) ? addDecimals(buckets.get(year)!, amount) : amount);
    const total = !finance.buckets.size ? operating.total : operating.total != null && finance.total != null ? addDecimals(operating.total, finance.total) : null;
    const currency = operating.currency ?? finance.currency;
    publish("leasePaymentsDue", leaseAsOf, { buckets, total, currency: finance.currency && currency !== finance.currency ? null : currency });
  }

  // Purchase obligations are tagged under one of two series; the recorded-obligation series wins when it is a
  // ladder, the unrecorded (off-balance-sheet) series otherwise. They are never added: both describe the same commitments.
  const purchaseAsOf = seriesInstant(facts, [purchaseSeries]), recorded = purchaseAsOf && readSeries(facts, purchaseSeries, purchaseAsOf);
  if (recorded && recorded.buckets.size >= 2) publish("purchaseObligations", purchaseAsOf, recorded);
  else {
    const unrecordedAsOf = seriesInstant(facts, [unrecordedPurchaseSeries]);
    if (unrecordedAsOf) publish("purchaseObligations", unrecordedAsOf, readSeries(facts, unrecordedPurchaseSeries, unrecordedAsOf));
  }
  return schedules;
}

export function extractCapitalFiling(statements: FinancialStatements, source: CapitalSource, disclosures: FilingDisclosures | null = null): CapitalFiling {
  const issues: string[] = [];
  const rpo = disclosures ? extractRpo(disclosures, source) : null, schedules = disclosures ? extractSchedules(disclosures, source) : [];
  if (statements.status !== "extracted") return { version: CAPITAL_VERSION, source, rpo, schedules, balanceSheet: null, cashFlow: null, issues: ["FINANCIAL_STATEMENTS_NOT_LOCATED"] };
  const balanceSheet = extractBalanceSheet(statements, source, issues), cashFlow = extractCashFlow(statements, source, issues);
  return { version: CAPITAL_VERSION, source, rpo, schedules, balanceSheet, cashFlow, issues };
}

/**
 * A three-month cash flow. A cumulative statement is differenced with the adjacent filing's cumulative
 * statement from the same fiscal-year start. A row first presented in the later filing had no activity
 * earlier in the year and counts as zero there. A row that disappears, or changes group, means the
 * presentation changed; then only the section totals are derived.
 */
export function quarterCashFlow(current: CashFlowStatement, prior: CashFlowStatement | null): CashFlowStatement | null {
  const span = days(current.periodStart, current.periodEnd);
  if (span >= 70 && span <= 110) return current;
  if (!prior || prior.periodStart !== current.periodStart || prior.currency !== current.currency) return null;
  const gap = days(prior.periodEnd, current.periodEnd);
  if (gap < 70 || gap > 110) return null;
  const minus = (a: string | null, b: string | null) => String(Number(a ?? 0) - Number(b ?? 0));
  const lines = <G extends string>(a: CapitalLine<G>[] | null, b: CapitalLine<G>[] | null) => {
    if (!a || !b) return null;
    const currentIds = new Map(a.map(line => [line.id, line]));
    const debt = (group: string | undefined) => group === "debtIssued" || group === "debtRepaid";
    if (b.some(line => currentIds.get(line.id)?.group !== line.group && !(debt(line.group) && debt(currentIds.get(line.id)?.group)))) return null;
    const previous = new Map(b.map(line => [line.id, line.value]));
    return a.map(line => {
      const value = minus(line.value, previous.get(line.id) ?? null);
      return { ...line, value, group: debt(line.group) ? debtBySign(line.group as FinancingGroup, Number(value)) as G : line.group };
    }).filter(line => Number(line.value) !== 0);
  };
  const section = <G extends string>(a: CashFlowSection<G>, b: CashFlowSection<G>) => ({ total: minus(a.total, b.total), lines: lines(a.lines, b.lines) });
  const previousSupplemental = new Map(prior.supplemental.map(line => [line.id, line]));
  const sources = [...new Map([...current.sources, ...prior.sources].map(s => [s.accession, s])).values()];
  return {
    periodStart: nextDay(prior.periodEnd), periodEnd: current.periodEnd, currency: current.currency, basis: "derived",
    formula: `Year to date through ${current.periodEnd} − year to date through ${prior.periodEnd} (fiscal year from ${current.periodStart}; a line the earlier period does not show counts as 0)`,
    operating: section(current.operating, prior.operating), investing: section(current.investing, prior.investing), financing: section(current.financing, prior.financing),
    fxEffect: current.fxEffect === null && prior.fxEffect === null ? null : minus(current.fxEffect, prior.fxEffect),
    netChange: minus(current.netChange, prior.netChange),
    supplemental: current.supplemental.filter(line => (previousSupplemental.get(line.id)?.group ?? line.group) === line.group)
      .map(line => ({ ...line, value: minus(line.value, previousSupplemental.get(line.id)?.value ?? null) })).filter(line => Number(line.value) !== 0),
    sources,
  };
}

const periodEndOf = (filing: CapitalFiling) => filing.cashFlow?.periodEnd ?? filing.balanceSheet?.asOf ?? filing.rpo?.asOf ?? filing.schedules?.map(s => s.asOf).sort().at(-1) ?? null;

/** Newest quarters first. Per period, the latest filing with a reconciled statement wins (amendments supersede). */
export function buildCapitalQuarters(filings: CapitalFiling[], limit = 8): CapitalQuarter[] {
  const byEnd = new Map<string, CapitalFiling>();
  for (const filing of filings) {
    const end = periodEndOf(filing), old = end ? byEnd.get(end) : undefined;
    if (end && (!old || filing.source.filedAt > old.source.filedAt)) byEnd.set(end, filing);
  }
  const cumulative = [...byEnd.values()].map(f => f.cashFlow).filter((c): c is CashFlowStatement => c !== null);
  return [...byEnd.keys()].sort().reverse().slice(0, limit).map(periodEnd => {
    const filing = byEnd.get(periodEnd)!, yearToDate = filing.cashFlow;
    const prior = yearToDate && cumulative.find(c => c.periodStart === yearToDate.periodStart && c.periodEnd < yearToDate.periodEnd && days(c.periodEnd, yearToDate.periodEnd) >= 70 && days(c.periodEnd, yearToDate.periodEnd) <= 110);
    // A schedule belongs to the quarter it is stated at; a ladder restated for an earlier instant is not this quarter's.
    const schedules = (filing.schedules ?? []).filter(s => s.asOf === periodEnd);
    return { periodEnd, rpo: filing.rpo?.asOf === periodEnd ? filing.rpo : null, schedules, balanceSheet: filing.balanceSheet, cashFlow: yearToDate && quarterCashFlow(yearToDate, prior ?? null), yearToDate };
  });
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.string().refine(v => v.trim() !== "" && Number.isFinite(Number(v)));
const secUrl = z.string().refine(isSecUrl);
const sourceSchema = z.object({ accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/), url: secUrl, filedAt: z.string().max(40), form: z.string().max(12) });
const lineSchema = <G extends readonly [string, ...string[]]>(groups: G) => z.object({ id: z.string().min(1).max(200), label: z.string().max(400), concept: z.string().max(300), group: z.enum(groups), value: amount });
const sectionSchema = <G extends readonly [string, ...string[]]>(groups: G) => z.object({ total: amount, lines: z.array(lineSchema(groups)).max(80).nullable() });
const balanceSchema = z.object({
  asOf: date, currency: z.string().regex(/^[A-Z]{3}$/),
  assets: z.array(lineSchema(["cash", "receivables", "inventory", "productive", "leaseAssets", "intangibles", "investments", "other"] as const)).max(80),
  liabilities: z.array(lineSchema(["debt", "leases", "customerAdvances", "payables", "deferredTax", "other"] as const)).max(80),
  equity: z.array(lineSchema(["paidIn", "retained", "otherEquity", "noncontrolling", "redeemable"] as const)).max(40),
  totals: z.object({ assets: amount, liabilities: amount, equity: amount, currentAssets: amount.nullable(), currentLiabilities: amount.nullable() }),
  source: sourceSchema,
});
const cashFlowSchema = z.object({
  periodStart: date, periodEnd: date, currency: z.string().regex(/^[A-Z]{3}$/), basis: z.enum(["reported", "derived"]), formula: z.string().max(300).optional(),
  operating: sectionSchema(["netIncome", "nonCash", "workingCapital", "other"] as const),
  investing: sectionSchema(["capex", "acquisitions", "investments", "other"] as const),
  financing: sectionSchema(["debtIssued", "debtRepaid", "equityIssued", "buybacks", "dividends", "leasePrincipal", "other"] as const),
  fxEffect: amount.nullable(), netChange: amount,
  supplemental: z.array(lineSchema(["interestPaid", "taxesPaid", "unpaidCapex", "leaseAssetsObtained", "other"] as const)).max(30),
  sources: z.array(sourceSchema).min(1).max(4),
});
const total = (lines: Array<{ value: string }>) => lines.reduce((s, l) => s + Number(l.value), 0);

/** Re-checks every identity the extractor promised; a statement that fails is dropped, never repaired. */
function validBalance(raw: unknown): BalanceSheet | null {
  const parsed = balanceSchema.safeParse(raw);
  if (!parsed.success) return null;
  const b = parsed.data, t = b.totals;
  const ok = near(total(b.assets), Number(t.assets)) && near(total(b.liabilities), Number(t.liabilities)) && near(total(b.equity), Number(t.equity))
    && near(Number(t.liabilities) + Number(t.equity), Number(t.assets));
  return ok ? b : null;
}
function validCashFlow(raw: unknown): CashFlowStatement | null {
  const parsed = cashFlowSchema.safeParse(raw);
  if (!parsed.success) return null;
  const c = parsed.data, sections = [c.operating, c.investing, c.financing];
  const ok = days(c.periodStart, c.periodEnd) >= 70 && days(c.periodStart, c.periodEnd) <= 380
    && sections.every(s => !s.lines || near(total(s.lines), Number(s.total)))
    && near(sections.reduce((s, x) => s + Number(x.total), 0) + Number(c.fxEffect ?? 0), Number(c.netChange));
  return ok ? c : null;
}

const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const rpoSchema = z.object({
  asOf: date, currency: z.string().regex(/^[A-Z]{3}$/), total: decimal,
  buckets: z.array(z.object({ start: date.nullable(), months: z.number().int().min(1).max(600).nullable(), share: decimal.nullable(), amount: decimal.nullable() })).max(12),
  source: z.object({ accession: z.string().max(40), url: z.string().url(), filedAt: z.string().max(40), form: z.string().max(20) }),
});

const scheduleSchema = z.object({
  kind: z.enum(["debtMaturities", "leasePaymentsDue", "purchaseObligations"]), asOf: date, currency: z.string().regex(/^[A-Z]{3}$/), total: decimal.nullable(),
  buckets: z.array(z.object({ from: z.number().int().min(0).max(600), to: z.number().int().min(1).max(600).nullable(), amount: decimal })).min(2).max(12),
  source: z.object({ accession: z.string().max(40), url: z.string().url(), filedAt: z.string().max(40), form: z.string().max(20) }),
});
/** Buckets run forward without overlap and only the last is open-ended; one schedule per kind. */
function validSchedules(raw: unknown, periodEnd: string): CapitalSchedule[] {
  const items = z.array(z.unknown()).max(6).safeParse(raw);
  if (!items.success) return [];
  const kinds = new Set<string>(), schedules: CapitalSchedule[] = [];
  for (const item of items.data) {
    const s = scheduleSchema.safeParse(item);
    if (!s.success || s.data.asOf !== periodEnd || kinds.has(s.data.kind)) continue;
    const ordered = s.data.buckets.every((b, i, all) => (b.to === null ? i === all.length - 1 : b.from < b.to) && (i === 0 || b.from >= (all[i - 1].to ?? Infinity)));
    if (!ordered) continue;
    kinds.add(s.data.kind);
    schedules.push(s.data);
  }
  return schedules;
}

export function readCapitalStructure(raw: unknown, ticker: string): PublicCapitalStructure | null {
  const parsed = z.object({ schemaVersion: z.literal("capital-structure.v1"), ticker: z.literal(ticker), quarters: z.array(z.unknown()).max(12) }).safeParse(raw);
  if (!parsed.success) return null;
  const seen = new Set<string>(), quarters: CapitalQuarter[] = [];
  for (const item of parsed.data.quarters) {
    const q = z.object({ periodEnd: date, rpo: z.unknown().optional(), schedules: z.unknown().optional(), balanceSheet: z.unknown(), cashFlow: z.unknown(), yearToDate: z.unknown() }).safeParse(item);
    if (!q.success || seen.has(q.data.periodEnd)) continue;
    const rpo = rpoSchema.safeParse(q.data.rpo);
    const quarter: CapitalQuarter = { periodEnd: q.data.periodEnd, rpo: rpo.success && rpo.data.asOf === q.data.periodEnd ? rpo.data : null, schedules: validSchedules(q.data.schedules, q.data.periodEnd), balanceSheet: validBalance(q.data.balanceSheet), cashFlow: validCashFlow(q.data.cashFlow), yearToDate: validCashFlow(q.data.yearToDate) };
    if (quarter.balanceSheet && quarter.balanceSheet.asOf !== quarter.periodEnd) quarter.balanceSheet = null;
    if (quarter.cashFlow && (quarter.cashFlow.periodEnd !== quarter.periodEnd || days(quarter.cashFlow.periodStart, quarter.cashFlow.periodEnd) > 110)) quarter.cashFlow = null;
    if (quarter.yearToDate?.periodEnd !== quarter.periodEnd) quarter.yearToDate = null;
    if (!quarter.balanceSheet && !quarter.cashFlow && !quarter.yearToDate && !quarter.rpo && !quarter.schedules!.length) continue;
    seen.add(quarter.periodEnd);
    quarters.push(quarter);
  }
  quarters.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  return quarters.length ? { schemaVersion: "capital-structure.v1", ticker, quarters } : null;
}
