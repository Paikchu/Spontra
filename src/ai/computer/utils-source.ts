/**
 * RFC-4180 CSV parser and precision financial math helpers bundled directly into
 * `CodemodeBackend` as `"codemode:utils"`, plus TypeScript mirrors for Node unit tests.
 */

export function parseCsvRows(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("parseCsvRows: unterminated quoted field");
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export function parseCsv(text: string): Array<Record<string, string>> {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return [];
  const headers = rows[0]!.map((h, idx) => h.trim() || `col_${idx}`);
  return rows.slice(1).map((cols) => {
    const out: Record<string, string> = {};
    for (let i = 0; i < headers.length; i += 1) {
      out[headers[i]!] = cols[i] ?? "";
    }
    return out;
  });
}

export function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) throw new Error(`round: non-finite value ${value}`);
  const factor = 10 ** Math.max(0, Math.min(12, Math.trunc(decimals)));
  return Math.round((value + Number.EPSILON * Math.sign(value || 1)) * factor) / factor;
}

export function safeDiv(numerator: number, denominator: number, decimals?: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  const out = numerator / denominator;
  return decimals === undefined ? out : round(out, decimals);
}

export function pctChange(current: number, prior: number, decimals = 2): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(prior) || prior === 0) return null;
  return round(((current - prior) / Math.abs(prior)) * 100, decimals);
}

export function bpsDiff(currentPct: number, priorPct: number, decimals = 1): number {
  return round((currentPct - priorPct) * 100, decimals);
}

export function cagr(startValue: number, endValue: number, periods: number, decimals = 2): number | null {
  if (!Number.isFinite(startValue) || !Number.isFinite(endValue) || !Number.isFinite(periods)) return null;
  if (startValue <= 0 || endValue <= 0 || periods <= 0) return null;
  return round((((endValue / startValue) ** (1 / periods)) - 1) * 100, decimals);
}

/** Pure ESM source injected into Codemode Dynamic Workers as `codemode:utils`. */
export const UTILS_MODULE_SOURCE = `
export function parseCsvRows(text) {
  const src = String(text ?? "").replace(/^\\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\\r") {
      if (src[i + 1] === "\\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("parseCsvRows: unterminated quoted field");
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export function parseCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return [];
  const headers = rows[0].map((h, idx) => String(h).trim() || "col_" + idx);
  return rows.slice(1).map((cols) => {
    const out = {};
    for (let i = 0; i < headers.length; i += 1) {
      out[headers[i]] = cols[i] ?? "";
    }
    return out;
  });
}

export function round(value, decimals = 2) {
  if (!Number.isFinite(value)) throw new Error("round: non-finite value " + value);
  const factor = 10 ** Math.max(0, Math.min(12, Math.trunc(decimals)));
  return Math.round((value + Number.EPSILON * Math.sign(value || 1)) * factor) / factor;
}

export function safeDiv(numerator, denominator, decimals) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  const out = numerator / denominator;
  return decimals === undefined ? out : round(out, decimals);
}

export function pctChange(current, prior, decimals = 2) {
  if (!Number.isFinite(current) || !Number.isFinite(prior) || prior === 0) return null;
  return round(((current - prior) / Math.abs(prior)) * 100, decimals);
}

export function bpsDiff(currentPct, priorPct, decimals = 1) {
  return round((currentPct - priorPct) * 100, decimals);
}

export function cagr(startValue, endValue, periods, decimals = 2) {
  if (!Number.isFinite(startValue) || !Number.isFinite(endValue) || !Number.isFinite(periods)) return null;
  if (startValue <= 0 || endValue <= 0 || periods <= 0) return null;
  return round(((endValue / startValue) ** (1 / periods) - 1) * 100, decimals);
}
`;
