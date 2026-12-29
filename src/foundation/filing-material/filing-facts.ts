import type { FilingFactRow } from "./filing-content-contract.ts";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DATE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/i;
const pad = (n: number) => String(n).padStart(2, "0");

export function headingPeriod(heading: string): { end: string | null; months: number | null } {
  const date = DATE.exec(heading);
  const month = date ? MONTHS.findIndex(m => m.startsWith(date[1]!.toLowerCase().slice(0, 3))) : -1;
  const end = date && month >= 0 ? `${date[3]}-${pad(month + 1)}-${pad(Number(date[2]))}` : null;
  const months = /\b(?:three|3)\s+months|\bquarters?\s+ended|\b(?:13|thirteen)\s+weeks/i.test(heading) ? 3
    : /\b(?:six|6)\s+months|\b(?:26|twenty-six)\s+weeks/i.test(heading) ? 6
    : /\b(?:nine|9)\s+months|\b(?:39|thirty-nine)\s+weeks/i.test(heading) ? 9
    : /\b(?:twelve|12)\s+months|\b(?:fiscal\s+)?years?\s+ended|\b(?:52|53|fifty-two|fifty-three)\s+weeks/i.test(heading) ? 12
    : /\bas\s+of\b/i.test(heading) ? 0 : null;
  return { end, months };
}

export const periodText = (row: Pick<FilingFactRow, "periodEnd" | "periodMonths">) => !row.periodEnd ? "period not stated"
  : row.periodMonths === 0 ? `at ${row.periodEnd}` : row.periodMonths === null ? `ending ${row.periodEnd}` : `${row.periodMonths} months to ${row.periodEnd}`;
