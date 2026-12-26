export type FilingTableCell = { text: string; value: number | null };
export type FilingTableRow = { label: string; path: string[]; cells: FilingTableCell[] };
export type FilingTable = { rowHeader?: string; unit: string | null; columns: string[]; rows: FilingTableRow[]; notes: string[]; xbrlBlock: string | null };

export type FilingFactRow = {
  factId: string; passageId: string; ordinal: number;
  row: number | null; col: number | null;
  label: string; concept: string | null;
  dimensions: string;
  periodStart: string | null; periodEnd: string | null;
  periodMonths: number | null;
  value: number;
  shown: string;
  unit: string;
  tagged: boolean;
  sourceLocator?: { start: number; end: number };
};
