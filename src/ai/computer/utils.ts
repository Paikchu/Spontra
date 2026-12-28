export function parseCsvRows(text: string): string[][] {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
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
  const headers = rows[0]!.map((h, idx) => String(h).trim() || `col_${idx}`);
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

/**
 * Conditional price inversion. Multiples and the independent operating reference
 * are research inputs, not inferred from the tested price. Monetary figures and
 * share counts must use the same scale (e.g. USD millions and millions of shares).
 * The returned Markdown keeps the exact input scale across prose and the table.
 */
export function reverseMultiple(input: {
  price: number;
  multiples: number[];
  metric: string;
  unit: string;
  reference: number;
  referenceName: string;
  /** Optional same-duration base, distinct from e.g. an exit run rate. */
  priorPeriod?: { label: string; value: number };
} & (
  | { basis: "enterprise"; shares: number | number[]; debt: number[]; cash: number[] }
  | { basis: "equity"; shares: number }
  | { basis: "perShare" }
)) {
  const { price, multiples, reference, basis, metric, unit, referenceName } = input;
  const positive = (x: number) => Number.isFinite(x) && x > 0;
  if (!positive(price) || !positive(reference) || !Array.isArray(multiples) || !multiples.length || !multiples.every(positive)) {
    throw new Error("reverseMultiple needs a positive price, reference and multiples");
  }
  if (!["enterprise","equity","perShare"].includes(basis) || !metric || !unit || !referenceName) {
    throw new Error("Specify basis, metric, unit and referenceName");
  }
  const sum = (values: number[]) => {
    if (!Array.isArray(values) || !values.every(value => Number.isFinite(value) && value >= 0)) {
      throw new Error("Pass shares, debt and cash as non-negative numbers. Convert CSV fields to numbers before summing.");
    }
    return values.reduce((n, value) => n + value, 0);
  };
  const shares = basis === "perShare" ? 1 : Array.isArray(input.shares) ? sum(input.shares) : input.shares;
  const adjustment = basis === "enterprise" ? sum(input.debt) - sum(input.cash) : 0;
  const prior = input.priorPeriod;
  if (prior && !positive(prior.value)) throw new Error("priorPeriod.value must be positive");
  const equity = price * shares;
  const numerator = equity + adjustment;
  if (!positive(shares) || !positive(equity) || !positive(numerator) || !positive(numerator / reference)) {
    throw new Error("The selected basis does not support positive multiple inversion");
  }
  const num = (x: number) => x.toLocaleString("zh-CN", x !== 0 && Math.abs(x) < 0.01
    ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 });
  const sign = (x: number) => (x > 0 ? "+" : "") + num(x);
  const rows = multiples.map(multiple => {
    const required = numerator / multiple;
    const delta = required - reference;
    const percent = delta / reference * 100;
    if (!positive(required) || !Number.isFinite(percent)) throw new Error("Non-finite scenario");
    const vsPrior = prior ? pctChange(required,prior.value) : null;
    return { multiple, required, delta, percent, vsPrior };
  });
  const breakEven = numerator / reference;
  const label = basis === "enterprise" ? "企业价值" : basis === "equity" ? "股权价值" : "每股价格";
  // A fractional share count in millions can encode thousands of shares.
  // Keep enough digits on both sides of the multiplication to reproduce it.
  const operand = (x: number) => x.toLocaleString("zh-CN", { maximumFractionDigits: 10 });
  const bridge = basis === "perShare" ? `每股价格 ${operand(price)} ${unit}`
    : `股价 ${operand(price)} × 股数 ${operand(shares)} = 股权价值 ${num(equity)} ${unit}`
      + (basis === "enterprise" ? `，加净债务等调整 ${num(adjustment)} ${unit}，企业价值为 ${num(numerator)} ${unit}` : "");
  const min = rows.reduce((a, b) => a.required < b.required ? a : b);
  const max = rows.reduce((a, b) => a.required > b.required ? a : b);
  const describe = (r: typeof min) => `${num(r.multiple)} 倍时需要 ${num(r.required)} ${unit}，` +
    (Math.abs(r.percent) < 0.005 ? "与参照基本相同" : `比参照${r.percent > 0 ? "高" : "低"} ${num(Math.abs(r.percent))}%`);
  const anchor = rows.length % 2 ? [...rows].sort((a,b) => a.multiple-b.multiple)[Math.floor(rows.length/2)] : null;
  const span = min.delta > 0 ? "所有列示情景都要求超过参照"
    : max.delta < 0 ? "所有列示情景的门槛都低于参照"
    : "参照落在列示的门槛区间内，结论取决于假设倍数";
  const summary = anchor ? describe(anchor) + "。" + (rows.length > 1 ? span + "。" : "") : span + "。";
  const comparison = prior && anchor && anchor.vsPrior !== null
    ? `相对${prior.label}（${num(prior.value)} ${unit}），同一档的变化为 **${sign(anchor.vsPrior)}%**。此处与上面的经营参照各有不同的分母。`
    : "";
  const components = basis === "enterprise"
    ? `负债等调整 ${input.debt.map(num).join(" + ") || "0"}，可扣现金等 ${input.cash.map(num).join(" + ") || "0"}（${unit}）。`
    : "";
  const markdown = [
    `**${metric}**　${summary}`,
    "",
    bridge + "。" + components,
    "",
    `参照为${referenceName}（${num(reference)} ${unit}）。用${label}除以假设倍数，得到下列经营门槛。`,
    "",
    `| 假设倍数 | ${metric}（${unit}） | 较参照差额（${unit}） | 相对参照 |`,
    "|---:|---:|---:|---:|",
    ...rows.map(r => `| ${num(r.multiple)} 倍 | ${num(r.required)} | ${sign(r.delta)} | ${sign(r.percent)}% |`),
    "",
    ...(comparison ? [comparison,""] : []),
    `若${metric}为 ${num(reference)} ${unit}（${referenceName}），当前价格对应 **${num(breakEven)} 倍**。同一股价下，经营结果越低，所需倍数越高。`,
    ...(anchor ? ["", `**下一次披露的分界点**　保持 ${num(anchor.multiple)} 倍和其他条件不变，${metric}达到 ${num(anchor.required)} ${unit} 即符合这一档要求。超过时有余量，低于时则需要更高的倍数或其他有利变化来解释现价。`] : []),
  ].join("\n");
  return { numerator, rows, breakEven, summary, markdown };
}
