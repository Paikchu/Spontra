import { hiddenInDocument, nodeText, parseMarkup, type Element } from "../runtime/disclosure-extraction.ts";
import { tableGrid, type GridCell } from "../runtime/table-grid.ts";

export type ReleaseMetric = "revenue" | "operating_income" | "net_income" | "diluted_shares"
  | "operating_cash_flow" | "capex" | "free_cash_flow" | "cash" | "investments"
  | "debt" | "long_term_debt" | "short_term_debt" | "total_assets" | "current_assets"
  | "total_liabilities" | "current_liabilities" | "equity";

export type PreviousReleaseQuarter = {
  periodStart: string;
  periodEnd: string;
  currency: string;
  operating_cash_flow?: number;
  capex?: number;
};

/** Physical coordinates are zero-based. Offsets refer to the original HTML string, end exclusive. */
type CellRef = { label: string; table: number; row: number; column: number; start: number; end: number };
export type ReleaseFact = CellRef & {
  value: number;
  currency: string;
  unit: string;
  periodEnd: string;
  derivationFormula?: string;
  additionalSource?: CellRef;
};

/** Figures from a single earnings exhibit. These are not a reconciled balance sheet or XBRL observations. */
export type ReleaseSnapshot = {
  ticker: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  accession: string;
  form: string;
  url: string;
  filedAt: string;
  facts: Partial<Record<ReleaseMetric, ReleaseFact>>;
  priorAccessions?: string[];
};

type Key = ReleaseMetric | "noncurrent_liabilities" | "balancing";
type Values = Partial<Record<Key, ReleaseFact>>;
type Statement = "income" | "balance" | "cashFlow" | "freeCashFlow";
const months = "january february march april may june july august september october november december".split(" ");
const clean = (s: string) => s.replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
const visible = (node: Element) => {
  for (let n: Element | null = node; n; n = n.parent) if (hiddenInDocument(n)) return false;
  return true;
};

function statement(title: string): Statement | null {
  if (/\b(?:non[- ]?gaap|adjusted|reconciliation|pro forma|net cash outlay)\b/i.test(title)) return null;
  if (/\bbalance sheets?\b|\bstatements? of financial position\b/i.test(title)) return "balance";
  if (/\bstatements? of (operations|income|earnings)\b|\bincome statements?\b/i.test(title)) return "income";
  if (/\bstatements? of cash flows?\b|\bcash flow statements?\b/i.test(title)) return "cashFlow";
  if (/\bfree cash flow\b/i.test(title)) return "freeCashFlow";
  return null;
}

/** No inheritance from a preceding table. A bare “in millions” does not identify a currency. */
function dollarScale(title: string, hasVerifiedDollars: boolean): number | null {
  if (/\b(?:CAD|AUD|HKD|SGD|CNY|RMB|EUR|GBP|JPY|Canadian|Australian)\b|[A-Z]\$|[€¥£]/i.test(title.replace(/\bUS\$/gi, "$"))) return null;
  const scale = title.match(/(?:US\s*\$|\$|USD|U\.?S\.? dollars?)\s*(?:in\s+)?(thousands|millions|billions)\b/i)
    ?? title.match(/\bin (thousands|millions|billions) of (?:USD|U\.?S\.? dollars?)\b/i)
    ?? (hasVerifiedDollars ? title.match(/\(in (thousands|millions|billions)\b/i) : null);
  return scale ? ({ thousands: 1e3, millions: 1e6, billions: 1e9 } as Record<string, number>)[scale[1].toLowerCase()] : null;
}

function datedColumn(header: string) {
  if (/%|\b(?:adjusted|non[- ]?gaap|change|increase|decrease|constant currency|trailing|TTM|and|CAD|AUD|HKD|EUR|CNY|RMB|GBP|JPY)\b/i.test(header)) return null;
  const dates = [...header.matchAll(/\b([a-z]+)\s+(\d{1,2}),?\s+(20\d{2})\b/gi)];
  if (dates.length !== 1) return null;
  const [, name, day, year] = dates[0], month = months.indexOf(name.toLowerCase());
  if (month < 0 || !Number(day) || Number(day) > new Date(Date.UTC(+year, month + 1, 0)).getUTCDate()) return null;
  const date = new Date(Date.UTC(+year, month, +day)).toISOString().slice(0, 10);
  const duration = /\b(?:three months|quarter) ended\b/i.test(header) ? 3 : /\bsix months ended\b/i.test(header) ? 6
    : /months|weeks|years?|quarter/i.test(header) ? -1 : 0;
  return { date, duration };
}

/** A fiscal code becomes usable only if the same release ties it to a dated statement. */
function fiscalCode(text: string): string | null {
  const match = text.match(/\bQ([1-4])\s*(?:fiscal|FY)\s*(20\d{2})\b/i);
  if (match) return match[2] + "Q" + match[1];
  const reversed = text.match(/\b(?:fiscal|FY)\s*(20\d{2})\s*Q([1-4])\b/i);
  return reversed ? reversed[1] + "Q" + reversed[2] : null;
}

function releaseTables(html: string, verifiedCurrency?: string) {
  let end = 0;
  return parseMarkup(html).nodes.filter(n => n.local === "table").flatMap((table, index) => {
    const prefix = html.slice(end, table.start);
    end = table.end;
    if (!visible(table)) return [];
    const grid = tableGrid(table);
    if (grid.issues.length) return [];
    const rows = grid.rows.map(r => r.cells.filter(c => visible(c.node) && clean(c.text)));
    const first = rows.findIndex(row => row.length > 1 && row[0].column === 0 && /[a-z]/i.test(row[0].text) &&
      row.slice(1).some(c => /\d/.test(c.text) && /^[()−$,+.\d\s-]+$/.test(c.text) &&
        (!/^20\d{2}$/.test(c.text) || !/thousands|millions|billions|months|ended|year/i.test(row[0].text))));
    if (first < 1) return [];
    const header = rows.slice(0, first).flat();
    const before = clean(nodeText(parseMarkup(prefix).root, { blocks: true, documentTextMode: true })).slice(-250);
    const title = clean(before + " " + header.filter(c => c.column === 0).map(c => c.text).join(" "));
    const dollarCells = verifiedCurrency === "USD" && rows.slice(first).some(row => row.some(c => /^\$\s*(?:[\d(]|$)/.test(c.text)));
    const kind = statement(title), scale = dollarScale(title, dollarCells);
    if (!kind || !scale) return [];
    const columns = new Map<number, string>();
    for (const cell of header) for (let i = cell.column; i < cell.column + cell.colSpan; i++) {
      columns.set(i, clean((columns.get(i) ?? "") + " " + cell.text));
    }
    return [{ index, title, kind, scale, columns, first, rows }];
  });
}

function metric(kind: Statement, label: string, section: string): Key | null {
  if (kind === "income") {
    if (/^(?:total )?(?:net )?(?:sales|revenues?)$/.test(label)) return "revenue";
    if (/^(?:operating (?:income|loss)|income from operations)$/.test(label)) return "operating_income";
    if (/^net (?:income|loss)$/.test(label)) return "net_income";
    if (/^weighted average (?:diluted )?(?:common )?shares(?: outstanding)?(?: diluted)?$/.test(label) &&
        /\bdiluted\b/.test(label)) return "diluted_shares";
    if (label === "diluted" && /^weighted average (?:common )?shares(?: outstanding| used in per share calculations)?$/.test(section)) return "diluted_shares";
  } else if (kind === "balance") {
    if (/^cash and cash equivalents$/.test(label)) return "cash";
    if (label === "short term investments" || (label === "marketable securities" && section === "current assets")) return "investments";
    if (/^(?:notes payable and other borrowings current|short term (?:debt|borrowings))$/.test(label)) return "short_term_debt";
    if (/^(?:notes payable and other borrowings non ?current|long term (?:debt|borrowings)(?: net of current portion)?)$/.test(label)) return "long_term_debt";
    if (/^total (?:debt|borrowings)$/.test(label)) return "debt";
    if (label === "total assets") return "total_assets";
    if (label === "total current assets") return "current_assets";
    if (label === "total liabilities") return "total_liabilities";
    if (label === "total current liabilities") return "current_liabilities";
    if (/^total non ?current liabilities$/.test(label)) return "noncurrent_liabilities";
    if (/^(?:total )?(?:(?:stockholders|shareholders) )?equity$/.test(label)) return "equity";
    if (/^total liabilities and (?:(?:stockholders|shareholders) )?equity$/.test(label)) return "balancing";
  } else {
    if (/^(?:gaap )?(?:operating cash flow|net cash (?:provided by|from|used in|used for) operating activities)$/.test(label)) return "operating_cash_flow";
    if (/^(?:capital expenditures|purchases of property plant and equipment)$/.test(label)) return "capex";
    if (label === "free cash flow") return "free_cash_flow";
  }
  return null;
}

function amount(row: GridCell[], index: number, scale: number): number | null {
  const cell = row[index], next = row[index + 1]?.text;
  let raw = clean(cell.text).replace(/^\$\s*/, "").replace(/−/g, "-");
  if (next === "%" || !cell.node.closed) return null;
  if (next === ")") raw += ")";
  if (row[index - 1]?.text === "(") raw = "(" + raw;
  const negative = raw.startsWith("(") && raw.endsWith(")");
  if (negative) raw = raw.slice(1, -1);
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) || (negative && raw.startsWith("-"))) return null;
  const value = Number(raw.replace(/,/g, "")) * scale * (negative ? -1 : 1);
  return Number.isSafeInteger(Math.round(value)) && Math.abs(value - Math.round(value)) < 0.001 ? Math.round(value) : null;
}

/** Month-end reporters only. All six months must be covered by exactly two adjacent quarters. */
function firstHalfMatches(end: string, prior: PreviousReleaseQuarter) {
  const d = new Date(end);
  const at = (offset: number, day: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, day)).toISOString().slice(0, 10);
  return prior.currency === "USD" && end === at(1, 0) && prior.periodEnd === at(-2, 0) && prior.periodStart === at(-5, 1);
}

/** A dash by itself is ambiguous. On a balance sheet we can verify it only
 * if every other current liability is numeric and they exhaust the subtotal. */
function balancedDebtDash(table: ReturnType<typeof releaseTables>[number], r: number, header: string): boolean {
  const {rows, columns, scale} = table;
  const start = rows.slice(0, r).findLastIndex(row => row.length === 1 && /^current liabilities:?$/i.test(row[0].text));
  if (start < 0) return false;
  let sum = 0, count = 0;
  for (let i = start + 1; i < rows.length; i++) {
    const row = rows[i];
    if (i === r || !row.length) continue;
    if (row.length < 2 || row[0].column !== 0) return false;
    const amounts = row.flatMap((cell, j) => {
      if (!j || columns.get(cell.column) !== header || columns.get(cell.column + cell.colSpan - 1) !== header) return [];
      const value = amount(row, j, scale);
      return value === null ? [] : [value];
    });
    if (amounts.length !== 1) return false;
    if (/^total current liabilities$/i.test(row[0].text)) return i > r && count > 0 && sum === amounts[0];
    sum += amounts[0];
    count++;
  }
  return false;
}

/**
 * Read only the release's dated, labelled statements. Never treat the press release date, a year-to-date total,
 * a percentage, an adjusted measure or a financing-adjusted cash outlay as the quarter's reported amount.
 */
export function extractReleaseFacts(html: string, periodEnd: string, previous?: PreviousReleaseQuarter, verifiedCurrency?: string): Partial<Record<ReleaseMetric, ReleaseFact>> {
  if (!/^20\d\d-\d\d-\d\d$/.test(periodEnd) || !Number.isFinite(Date.parse(periodEnd)) || new Date(periodEnd).toISOString().slice(0, 10) !== periodEnd) return {};
  const tables = releaseTables(html, verifiedCurrency);
  const codes = new Set<string>();
  for (const t of tables) {
    const code = fiscalCode(t.title);
    const latest = [...t.columns.values()].map(datedColumn).filter(d => d?.duration === 3 || d?.duration === 6).map(d => d!.date).sort().at(-1);
    if (code && latest === periodEnd && [+periodEnd.slice(0, 4), +periodEnd.slice(0, 4) + 1].includes(+code.slice(0, 4))) codes.add(code);
  }
  const quarter: Values = {}, half: Values = {}, conflicts = new Set<Key>();
  function record(values: Values, key: Key, fact: ReleaseFact) {
    if (values[key] && values[key].value !== fact.value) conflicts.add(key);
    else values[key] ??= fact;
  }
  for (const t of tables) {
    let section = "";
    for (const [r, row] of t.rows.entries()) {
      if (!row.length) continue;
      const label = clean(row[0].text), name = label.toLowerCase().replace(/\s*\(\d+\)$/, "").replace(/[^a-z0-9]+/g, " ").trim();
      if (row.length === 1) { section = name; continue; }
      if (r < t.first) continue;
      const key = metric(t.kind, name, section);
      if (!key || (key === "diluted_shares" && /except (?:for )?shares?\b|shares? in (?:thousands|millions|billions)/i.test(t.title))) continue;
      for (let i = 1; i < row.length; i++) {
        const cell = row[i], header = t.columns.get(cell.column);
        if (!header || t.columns.get(cell.column + cell.colSpan - 1) !== header) continue;
        const dated = datedColumn(header), code = fiscalCode(header);
        const fiscal = t.kind === "freeCashFlow" && code && codes.size === 1 && codes.has(code) && fiscalCode(t.title) === code &&
          /^(?:(?:fiscal|FY)\s*20\d{2}\s+Q[1-4]|Q[1-4]\s+(?:fiscal|FY)\s*20\d{2})$/i.test(header);
        if (!fiscal && dated?.date !== periodEnd) continue;
        const duration = fiscal ? 3 : dated?.duration;
        const cumulative = t.kind === "cashFlow" && duration === 6;
        if (!cumulative && duration !== (t.kind === "balance" ? 0 : 3)) continue;
        const value = key === "short_term_debt" && /^[—–]$/.test(cell.text.trim()) && cell.node.closed && balancedDebtDash(t, r, header)
          ? 0 : amount(row, i, t.scale);
        if (value === null || (key === "diluted_shares" && (value <= 0 || cell.text.includes("$") || row[i - 1]?.text === "$"))) continue;
        if (key === "operating_cash_flow" && /net cash used/.test(name) && value > 0) continue;
        const start = row[i - 1]?.text === "(" ? row[i - 1].node.start : cell.node.start;
        const end = row[i + 1]?.text === ")" ? row[i + 1].node.end : cell.node.end;
        record(cumulative ? half : quarter, key, { value: key === "capex" ? Math.abs(value) : value, periodEnd,
          currency: "USD", unit: key === "diluted_shares" ? "shares" : "USD", label, table: t.index,
          row: r, column: cell.column, start, end });
      }
    }
  }
  if (previous && firstHalfMatches(periodEnd, previous)) {
    for (const key of ["operating_cash_flow", "capex"] as const) {
      const total = half[key], prior = previous[key];
      if (!total || prior === undefined || !Number.isSafeInteger(prior)) continue;
      const value = total.value - prior;
      if (key === "capex" && (value < 0 || prior < 0)) { conflicts.add(key); continue; }
      record(quarter, key, { ...total, value, derivationFormula: `6M (${total.value}) − 3M ended ${previous.periodEnd} (${prior})` });
    }
  }
  function combine(key: Key, first: Key, second: Key) {
    const a = quarter[first], b = quarter[second];
    if (!a || !b || a.table !== b.table || conflicts.has(first) || conflicts.has(second) || !Number.isSafeInteger(a.value + b.value)) return;
    if (key === "debt") {
      // A separate maturity or another borrowing line would leave the sum incomplete.
      const table = tables.find(t => t.index === a.table);
      if (table?.rows.some((row, r) => r !== a.row && r !== b.row && row.length > 1 &&
        /\b(?:commercial paper|debt|borrowings?|notes payable|loans payable)\b/i.test(row[0].text) && !/^total (?:debt|borrowings)$/i.test(row[0].text))) return;
    }
    record(quarter, key, { ...a, value: a.value + b.value, additionalSource: b, derivationFormula: `${first} (${a.value}) + ${second} (${b.value})` });
  }
  combine("debt", "short_term_debt", "long_term_debt");
  combine("total_liabilities", "current_liabilities", "noncurrent_liabilities");
  const q = quarter;
  if (q.total_assets && q.balancing && q.total_assets.value !== q.balancing.value) conflicts.add("total_assets");
  if (q.total_assets && q.total_liabilities && q.equity && q.total_assets.value !== q.total_liabilities.value + q.equity.value) {
    conflicts.add("total_assets").add("total_liabilities").add("equity");
  }
  if (!q.free_cash_flow && q.operating_cash_flow && q.capex && q.operating_cash_flow.table === q.capex.table &&
      !q.operating_cash_flow.derivationFormula && !q.capex.derivationFormula) {
    q.free_cash_flow = { ...q.operating_cash_flow, additionalSource: q.capex, value: q.operating_cash_flow.value - q.capex.value,
      derivationFormula: "operating_cash_flow - capex" };
  }
  if (!q.operating_cash_flow || !q.capex || conflicts.has("operating_cash_flow") || conflicts.has("capex") ||
      q.free_cash_flow?.value !== q.operating_cash_flow.value - q.capex.value) delete q.free_cash_flow;
  delete q.noncurrent_liabilities;
  delete q.balancing;
  for (const key of conflicts) delete q[key];
  return q;
}
