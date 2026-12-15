import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { headingPeriod } from "../../../foundation/filing-material/filing-facts.ts";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";

const column = (s: string) => [...s].reduce((n, c) => 26 * n + c.charCodeAt(0) - 64, 0);
function rows(text: string) {
  return text.split("\n").map((line) => ({
    id: /^R(\d+)\s/.exec(line)?.[1],
    cells: [...line.matchAll(/\[([A-Z]{1,3})(?::([A-Z]{1,3}))?\]\s*([^[]*)/g)].map((m) => ({
      left: column(m[1]!),
      right: column(m[2] ?? m[1]!),
      col: m[1]!,
      text: m[3]!.trim(),
    })),
  }));
}
type Cell = ReturnType<typeof rows>[number]["cells"][number];
const contains = (header: Cell, value: Cell) => header.left <= value.left && value.right <= header.right;
const ordered = (cells: Cell[]) => cells.every((c, i) => c.left <= c.right && (!i || cells[i - 1]!.right < c.left));

function headers(text: string) {
  const data = rows(text);
  const units = [
    ...text.matchAll(/(?<![a-z])(?:US\$|\$|USD|US dollars?)\s*(?:in\s+)?(thousands|millions|billions)\b/gi),
  ];
  const spans = data.filter((row) => row.cells.some((c) => /months? ended|year ended/i.test(c.text)));
  if (
    units.length !== 1 ||
    spans.length !== 1 ||
    !/reconciliation/i.test(text) ||
    /(?:CAD|AUD|HKD|CNY|EUR|GBP|Canadian|Australian)\b/i.test(text)
  )
    return;
  const scale = { thousands: 1e3, millions: 1e6, billions: 1e9 }[units[0]![1]!.toLowerCase()]!;
  const duration = spans[0]!.cells;
  const at = data.indexOf(spans[0]!);
  const dates = data[at + 1]?.cells;
  const years = data[at + 2]?.cells;
  if (!dates?.length || !ordered(dates) || !ordered(duration)) return;
  const periods: string[] = [];
  for (const [i, date] of dates.entries()) {
    const span = duration.filter((c) => contains(c, date));
    if (
      span.length !== 1 ||
      !/^(?:(?:three|six|nine|twelve|3|6|9|12) months|(?:fiscal )?year) ended$/i.test(span[0]!.text)
    )
      return;
    const year = years?.[i];
    let stamp = date.text;
    if (!/\d{4}$/.test(stamp)) {
      if (!year || year.left !== date.left || year.right !== date.right || !/^\d{4}$/.test(year.text)) return;
      stamp += " " + year.text;
    }
    if (!/^[a-z]+\.?\s+\d{1,2},?\s+\d{4}$/i.test(stamp)) return;
    const { end, months } = headingPeriod(span[0]!.text + " " + stamp);
    if (!end || !months || !Number.isFinite(Date.parse(end)) || new Date(end).toISOString().slice(0, 10) !== end)
      return;
    periods.push(months + " months to " + end);
  }
  if (new Set(periods).size !== periods.length) return;
  return { dates, periods, scale };
}

function signed(text: string) {
  if (!/^(?:\((?:\d+|\d{1,3}(?:,\d{3})+)\)|[-−]?(?:\d+|\d{1,3}(?:,\d{3})+))$/.test(text)) return NaN;
  return Number(text.replace(/[,)]/g, "").replace(/^[−(]/, "-"));
}

// Only assign a calendar end if both cumulative amounts match the same
// dated cash flow statement in this exhibit. A fiscal year is not a date.
function datedQuarter(snapshot: MaterialSnapshot, documentId: string, quarter: number, ocf: number, capex: number) {
  const tables = new Set(
    snapshot.blocks.filter((b) => b.documentId === documentId && b.kind === "table").map((b) => b.id),
  );
  const facts = snapshot.facts.filter(
    (f) =>
      tables.has(f.passageId) &&
      f.unit === "USD" &&
      f.col !== null &&
      f.periodMonths === quarter * 3 &&
      f.periodEnd &&
      /^\d{4}-\d{2}-\d{2}$/.test(f.periodEnd) &&
      Number.isFinite(Date.parse(f.periodEnd)) &&
      new Date(f.periodEnd).toISOString().slice(0, 10) === f.periodEnd,
  );
  const ends = new Set<string>();
  for (const f of facts) {
    if (f.value !== ocf || !/net cash (?:provided by|from) operating activities$/i.test(f.label)) continue;
    if (
      facts.some(
        (c) =>
          c.passageId === f.passageId &&
          c.col === f.col &&
          c.periodEnd === f.periodEnd &&
          /(?:^|>\s*)capital expenditures$/i.test(c.label) &&
          c.value === capex,
      )
    )
      ends.add(f.periodEnd!);
  }
  return ends.size === 1 ? [...ends][0] : undefined;
}

// Some statements put a closing accounting parenthesis one cell beyond
// the date span. Join it only to the immediately preceding open amount.
function joinedAmounts(cells: Cell[]) {
  const out: Cell[] = [];
  for (const cell of cells) {
    const last = out.at(-1);
    if (cell.text === ")" && last && last.right + 1 === cell.left && /^\([\d,]+$/.test(last.text)) {
      last.text += ")";
    } else out.push({ ...cell });
  }
  return out;
}

function fiscalRows(snapshot: MaterialSnapshot, i: number, data: ReturnType<typeof rows>) {
  const b = snapshot.blocks[i]!;
  const caption = snapshot.blocks[i - 2],
    units = snapshot.blocks[i - 1];
  if (
    ![caption, units].every(
      (p) => p?.kind === "paragraph" && p.documentId === b.documentId && p.filename === b.filename,
    )
  )
    return;
  if (!/^free cash flow(?:\s*\(\d+\))?$/i.test((caption.readingText ?? caption.text ?? "").trim())) return;
  const unit = /^\(\s*(?:US\$|\$|USD)\s+in\s+(thousands|millions|billions)\s*\)$/i.exec(
    (units.readingText ?? units.text ?? "").trim(),
  );
  if (!unit) return;
  const scale = { thousands: 1e3, millions: 1e6, billions: 1e9 }[unit[1]!.toLowerCase()]!;
  const years = data[0]?.cells,
    columns = data[1]?.cells;
  if (!years?.length || !columns?.length || !ordered(years) || !ordered(columns) || columns.length !== years.length * 5)
    return;
  const body = data.slice(2, 5);
  const labels = [/^(?:GAAP )?Operating Cash Flow$/i, /^Capital Expenditures$/i, /^Free Cash Flow$/i];
  if (body.length !== 3 || body.some((r, k) => !r.id || !ordered(r.cells) || !labels[k]!.test(r.cells[0]?.text ?? "")))
    return;
  const values = body.map((row) => joinedAmounts(row.cells.slice(1)));
  if (values.flat().some((cell) => !columns.some((c) => contains(c, cell)))) return;
  const staged: DataProvenanceSourceEntry[] = [];
  const seen = new Set<string>();
  for (const year of years) {
    const fy = /^Fiscal\s+((?:19|20)\d{2})$/i.exec(year.text)?.[1];
    const periods = columns.filter((c) => contains(year, c));
    if (!fy || seen.has(fy) || periods.map((p) => p.text.toUpperCase()).join(" ") !== "Q1 Q2 Q3 Q4 TOTAL") return;
    seen.add(fy);
    const sums = [0, 0, 0];
    let quarters = 0;
    for (const [k, column] of periods.entries()) {
      const groups = values.map((row) => row.filter((c) => contains(column, c)));
      if (k < 4 && groups.every((g) => !g.length)) continue;
      if (k < 4 && k !== quarters) return;
      const cells: Cell[] = [];
      for (const group of groups) {
        if (group.length === 2 && group[0]!.text === "$") group.shift();
        if (group.length !== 1) return;
        cells.push(group[0]!);
      }
      const nums = cells.map((cell) => signed(cell.text) * scale);
      if (!nums.every(Number.isSafeInteger) || nums[1]! > 0 || nums[0]! + nums[1]! !== nums[2]) return;
      if (k === 4) {
        if (!quarters || sums.some((n, j) => n !== nums[j])) return;
        continue;
      }
      quarters++;
      nums.forEach((n, j) => (sums[j] += n));
      const end = datedQuarter(snapshot, b.documentId, quarters, sums[0], sums[1]);
      const period = end ? "3 months to " + end : "FY" + fy + " Q" + quarters;
      for (const [j, cell] of cells.entries()) {
        const row = body[j]!;
        staged.push({
          origin: "source",
          ref: "r_" + b.id + "_" + row.id + "_" + cell.col,
          label: row.cells[0]!.text,
          period,
          shown: cell.text,
          unit: "USD",
          valueBase: nums[j],
          statement: "Cash flow reconciliation",
          filingLabel: snapshot.filing.form,
          url: b.sourceUrl,
          locator: b.id + " R" + row.id + " [" + cell.col + "] FY" + fy + " Q" + quarters + " (scale " + units.id + ")",
        });
      }
    }
  }
  return staged;
}

/** Only recover a complete, signed cash reconciliation. A continued page can
 * inherit an adjacent physical grid, never a title guessed by the CSV parser. */
export function indexReconciliationRows(
  snapshot: MaterialSnapshot,
  sources: Record<string, DataProvenanceSourceEntry>,
): string[] {
  const lines: string[] = [];
  for (const [i, b] of snapshot.blocks.entries()) {
    if (b.kind !== "table") continue;
    const text = b.readingText ?? b.text ?? "";
    if (!/\]\s*Free cash flow\s+\[/i.test(text)) continue;
    if (snapshot.facts.some((f) => f.passageId === b.id && /free cash flow/i.test(f.label))) continue;
    const data = rows(text);
    if (data[0]?.cells.some((c) => /^Fiscal /i.test(c.text))) {
      const batch = fiscalRows(snapshot, i, data);
      if (
        batch &&
        !batch.some((entry) => Object.hasOwn(sources, entry.ref)) &&
        new Set(batch.map((e) => e.ref)).size === batch.length
      ) {
        for (const entry of batch) {
          sources[entry.ref] = entry;
          lines.push(JSON.stringify({ ...entry, source: b.id, header: b.id }));
        }
      }
      continue;
    }
    const last = data.findIndex((r) => /^free cash flow$/i.test(r.cells[0]?.text ?? ""));
    const first = data.findIndex((r) =>
      /net cash (?:provided by|from) operating activities$/i.test(r.cells[0]?.text ?? ""),
    );
    if (
      first < 0 ||
      last < first + 2 ||
      last > first + 5 ||
      data.filter((r) => /^free cash flow$/i.test(r.cells[0]?.text ?? "")).length !== 1
    )
      continue;
    const head = /months? ended|year ended|in (?:thousands|millions|billions)/i.test(text) ? b : snapshot.blocks[i - 1];
    if (!head || head.kind !== "table" || head.documentId !== b.documentId || head.filename !== b.filename) continue;
    if (
      head !== b &&
      /(?:\b(?:CAD|AUD|HKD|CNY|EUR|GBP|thousands|millions)\b|\b(?:19|20)\d{2}\s*(?:$|\[))/im.test(
        text.slice(0, text.indexOf(data[first]!.cells[0]!.text)),
      )
    )
      continue;
    const h = headers(head.readingText ?? head.text ?? "");
    if (!h || !h.dates.length) continue;
    if (
      data.filter((r) => /net cash (?:provided by|from) operating activities$/i.test(r.cells[0]?.text ?? "")).length !==
      1
    )
      continue;
    const block = data.slice(first, last + 1);
    if (
      !block
        .slice(1, -1)
        .every((r) =>
          /(?:purchases?|principal payments?|capital expenditures?|additions to property|payments to acquire)/i.test(
            r.cells[0]?.text ?? "",
          ),
        )
    )
      continue;
    const staged: DataProvenanceSourceEntry[] = [];
    const sums = h.dates.map(() => 0);
    const valid = block.every(({ id, cells }, index) => {
      if (!id || !cells.length || !ordered(cells) || cells[0]!.right >= h.dates[0]!.left) return false;
      const money = cells.slice(1);
      if (money.some((c) => !h.dates.some((date) => contains(date, c)))) return false;
      return h.dates.every((date, j) => {
        const group = money.filter((c) => contains(date, c));
        if (group.length === 2 && group[0]!.text === "$") group.shift();
        if (group.length !== 1) return false;
        const cell = group[0]!;
        const n = signed(cell.text);
        if (!Number.isSafeInteger(n * h.scale) || (index > 0 && index < block.length - 1 && n > 0)) return false;
        if (index === block.length - 1) {
          if (n !== sums[j]) return false;
        } else sums[j] += n;
        const ref = "r_" + b.id + "_" + id + "_" + cell.col;
        staged.push({
          origin: "source",
          ref,
          label: cells[0]!.text,
          period: h.periods[j],
          shown: cell.text,
          unit: "USD",
          valueBase: n * h.scale,
          statement: "Cash flow reconciliation",
          filingLabel: snapshot.filing.form,
          url: b.sourceUrl,
          locator: b.id + " R" + id + " [" + cell.col + "] (header " + head.id + ")",
        });
        return true;
      });
    });
    if (
      !valid ||
      new Set(staged.map((s) => s.ref)).size !== staged.length ||
      staged.some((s) => Object.hasOwn(sources, s.ref))
    )
      continue;
    for (const entry of staged) {
      sources[entry.ref] = entry;
      lines.push(JSON.stringify({ ...entry, source: b.id, header: head.id }));
    }
  }
  return lines;
}
