import type { FindingPassage } from "../../lib/findings-contract.ts";

const TABLE_CHARS = 5000;

/** A filing table as the model reads it, truncated cleanly at the character budget. */
export function renderTable(table: NonNullable<FindingPassage["table"]>): string {
  const head = `table unit ${table.unit ?? "none"}; columns: ${table.columns.map((c, i) => `${i}:${c || "(blank)"}`).join(", ")}; ${table.rows.length} rows`;
  const body: string[] = [];
  let used = head.length;
  for (const [i, r] of table.rows.entries()) {
    const line = `row ${i}: ${r.label} | ${r.cells.map(c => c.text || "—").join(" | ")}`;
    if (used + line.length > TABLE_CHARS) { body.push(`(${table.rows.length - body.length} more rows)`); break; }
    body.push(line); used += line.length + 1;
  }
  return `${head}\n${body.join("\n")}`;
}
