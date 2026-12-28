import { z } from "zod";

export const methods = ["dcf", "pe", "evEbitda", "evRevenue", "sotp", "residual", "pb"] as const;
export type Method = (typeof methods)[number];
export const labels: Record<Method, string> = {
  dcf: "企业自由现金流折现",
  pe: "前瞻市盈率",
  evEbitda: "企业价值 / EBITDA",
  evRevenue: "企业价值 / 收入",
  sotp: "分部加总",
  residual: "剩余收益",
  pb: "市净率",
};
const positive = z.number().positive();
const rate = (min: number, max: number) => z.number().min(min).max(max);
const series = (min: number, max: number) => z.union([rate(min, max), z.array(rate(min, max)).length(5)]);
export const terminal = z
  .object({
    discount: rate(0.001, 1),
    perpetualGrowth: rate(-0.1, 0.15),
    terminalReturn: positive.max(2),
  })
  .strict();
export const operatingForecast = z
  .object({
    growth: series(-0.999, 20),
    margin: series(-5, 1),
    tax: series(0, 1),
    depreciation: series(0, 5),
    capex: series(0, 10),
    workingCapital: series(-2, 2),
    interest: series(-1, 5),
    shareGrowth: series(-0.95, 5),
  })
  .strict();
export const financialForecast = z.object({ roe: series(-0.99, 2), payout: series(0, 1) }).strict();
const segment = z
  .object({
    name: z.string().trim().min(1).max(80),
    revenue: positive,
    growth: rate(-0.999, 20),
    metric: z.enum(["evRevenue", "evEbitda"]),
    margin: rate(0.0001, 1).optional(),
    multiple: positive,
  })
  .strict();
const common = { shares: positive, ...terminal.partial().shape };
const operating = z
  .object({
    kind: z.enum(["operating", "cyclical"]),
    ...common,
    ...operatingForecast.shape,
    revenue: positive,
    dilutedShares: positive,
    debt: z.number().nonnegative().optional(),
    cash: z.number().nonnegative().optional(),
    nonOperatingAssets: z.number().nonnegative().optional(),
    otherClaims: z.number().nonnegative().optional(),
    pe: positive.optional(),
    evRevenue: positive.optional(),
    evEbitda: positive.optional(),
    segments: z.array(segment).min(2).max(8).optional(),
  })
  .strict();
const financial = z
  .object({
    kind: z.literal("financial"),
    ...common,
    ...financialForecast.shape,
    book: positive,
    pb: positive.optional(),
  })
  .strict();
export const modelCaseSchema = z.discriminatedUnion("kind", [operating, financial]);
export type ModelCase = z.infer<typeof modelCaseSchema>;

export type Projection = {
  year: number;
  revenue?: number;
  operatingIncome?: number;
  ebitda?: number;
  fcff?: number;
  book?: number;
  residual?: number;
  earnings: number;
  eps: number;
  shares: number;
};
export type Value = {
  method: Method;
  price: number;
  years: Projection[];
  equity: number;
  enterprise?: number;
  terminalPV?: number;
  fundingShortfall?: number;
  components?: { name: string; value: number }[];
  multiple?: number;
  units: number;
  netClaims: number;
  metric?: string;
};

const at = (input: number | number[], year: number) => (Array.isArray(input) ? input[year]! : input);
const afterTax = (amount: number, tax: number) => amount - Math.max(amount, 0) * tax;

function project(m: ModelCase): Projection[] {
  const years: Projection[] = [];
  if (m.kind === "financial") {
    let book = m.book;
    for (let i = 0; i < 5; i++) {
      const earnings = book * at(m.roe, i);
      const residual = m.discount === undefined ? undefined : earnings - book * m.discount;
      book += earnings - Math.max(0, earnings) * at(m.payout, i);
      years.push({ year: i + 1, book, earnings, residual, shares: m.shares, eps: earnings / m.shares });
    }
  } else {
    let revenue = m.revenue,
      shares = m.dilutedShares;
    for (let i = 0; i < 5; i++) {
      revenue *= 1 + at(m.growth, i);
      shares *= 1 + at(m.shareGrowth, i);
      const operatingIncome = revenue * at(m.margin, i);
      const earnings = afterTax(operatingIncome - revenue * at(m.interest, i), at(m.tax, i));
      const ebitda = operatingIncome + revenue * at(m.depreciation, i);
      // Net working capital is the change during this year, not its closing balance.
      const fcff =
        afterTax(operatingIncome, at(m.tax, i)) +
        revenue * (at(m.depreciation, i) - at(m.capex, i) - at(m.workingCapital, i));
      years.push({ year: i + 1, revenue, operatingIncome, ebitda, fcff, earnings, shares, eps: earnings / shares });
    }
  }
  if (years.some((y) => Object.values(y).some((n) => n !== undefined && !Number.isFinite(n))))
    throw new Error("预测值溢出");
  return years;
}

function presentValue(m: ModelCase, years: Projection[]) {
  const {
    discount: r,
    perpetualGrowth: g,
    terminalReturn: ret,
  } = terminal.parse({
    discount: m.discount,
    perpetualGrowth: m.perpetualGrowth,
    terminalReturn: m.terminalReturn,
  });
  if (r <= g || ret <= g) throw new Error("折现率和稳定期资本回报率均须高于永续增长率");
  const last = years[4]!;
  // Clean-surplus residual income uses opening book value. FCFF uses a
  // sustainable reinvestment rate, g / ROIC, rather than perpetuating year-five capex.
  const flow =
    m.kind === "financial"
      ? last.book! * (ret - r)
      : afterTax(last.operatingIncome!, at(m.tax, 4)) * (1 + g) * (1 - g / ret);
  if (m.kind !== "financial" && flow <= 0) throw new Error("稳定期经营现金流必须为正");
  const terminalPV = flow / (r - g) / (1 + r) ** 5;
  const total = years.reduce(
    (pv, y) => pv + (m.kind === "financial" ? y.residual! : y.fcff!) / (1 + r) ** y.year,
    terminalPV,
  );
  return { total, terminalPV };
}

function splitBusiness(m: z.infer<typeof operating>, first: Projection) {
  const segments = m.segments;
  if (!segments || new Set(segments.map((s) => s.name)).size !== segments.length) throw new Error("分部缺失或重复");
  const reconcile = (total: number, expected: number) => Math.abs(total - expected) <= 1e-6 * expected;
  if (
    !reconcile(
      segments.reduce((s, x) => s + x.revenue, 0),
      m.revenue,
    ) ||
    !reconcile(
      segments.reduce((s, x) => s + x.revenue * (1 + x.growth), 0),
      first.revenue!,
    )
  )
    throw new Error("分部当期及首年收入须分别与合并口径一致，扣除内部交易");
  return segments.map((s) => {
    if ((s.metric === "evEbitda") !== (s.margin !== undefined)) throw new Error("仅 EBITDA 分部需要 EBITDA 利润率");
    return { name: s.name, value: s.revenue * (1 + s.growth) * (s.margin ?? 1) * s.multiple };
  });
}

function evaluate(m: ModelCase, method: Method, years: Projection[]): Value {
  const first = years[0]!;
  let equity: number, enterprise: number | undefined, terminalPV: number | undefined;
  let units = m.shares,
    netClaims = 0,
    multiple: number | undefined,
    metric: string | undefined;
  let components: Value["components"], fundingShortfall: number | undefined;
  if (m.kind === "financial") {
    if (method === "residual") {
      const pv = presentValue(m, years);
      equity = m.book + pv.total;
      terminalPV = pv.terminalPV;
    } else if (method === "pb" && m.pb) {
      equity = m.book * m.pb;
      multiple = m.pb;
      metric = "每股普通股净资产";
      units = 1;
    } else throw new Error("金融企业须使用剩余收益或市净率");
  } else if (method === "pe") {
    if (m.kind === "cyclical" || !m.pe || first.eps <= 0)
      throw new Error("周期企业或缺少正向盈利与独立倍数依据时不可直接用单年市盈率");
    units = 1;
    multiple = m.pe;
    metric = "首年每股盈利";
    equity = first.earnings * m.pe;
  } else {
    if (m.debt == null || m.cash == null || m.otherClaims == null) throw new Error("缺少企业价值所需的完整资本结构");
    // Investments outside operating cash flow accrue to equity, but cannot
    // fund near-term expansion without a sale or financing transaction.
    netClaims = m.debt + m.otherClaims - m.cash - (m.nonOperatingAssets ?? 0);
    let balance = m.cash;
    fundingShortfall = 0;
    for (const year of years) {
      balance += year.fcff!;
      fundingShortfall = Math.max(fundingShortfall, -balance);
    }
    if (method === "dcf") {
      const pv = presentValue(m, years);
      enterprise = pv.total;
      terminalPV = pv.terminalPV;
    } else if (method === "sotp") {
      components = splitBusiness(m, first);
      enterprise = components.reduce((s, x) => s + x.value, 0);
    } else if (method === "evEbitda" && m.evEbitda && first.ebitda! > 0) {
      multiple = m.evEbitda;
      metric = "首年 EBITDA";
      enterprise = first.ebitda! * multiple;
    } else if (method === "evRevenue" && m.evRevenue) {
      multiple = m.evRevenue;
      metric = "首年收入";
      enterprise = first.revenue! * multiple;
    } else throw new Error("方法不适用、经营分母非正或缺少独立可比倍数");
    equity = enterprise - netClaims;
  }
  const price = equity / (method === "pe" ? first.shares : m.shares);
  if (
    !(price > 0 && equity > 0 && Number.isFinite(equity) && Number.isFinite(price)) ||
    (enterprise !== undefined && !(enterprise > 0))
  )
    throw new Error("非正或无效的价值，需复核亏损、融资和资本结构");
  return {
    method,
    price,
    years,
    enterprise,
    equity,
    components,
    terminalPV,
    fundingShortfall,
    multiple,
    units,
    netClaims,
    metric,
  };
}

export function calculate(raw: ModelCase, method: Method): Value {
  const m = modelCaseSchema.parse(raw);
  return evaluate(m, method, project(m));
}

export function chooseMethods(raw: ModelCase): Method[] {
  const m = modelCaseSchema.parse(raw),
    years = project(m);
  return methods.filter((method) => {
    try {
      evaluate(m, method, years);
      return true;
    } catch {
      return false;
    }
  });
}

// The only function that sees a quote. A quoted price never enters a forecast.
export function priceGap(value: Value, price: number) {
  if (!(price > 0 && Number.isFinite(price))) throw new Error("收盘价无效");
  const basis = price * value.units + value.netClaims;
  const required = value.multiple && basis > 0 ? basis / value.multiple : null;
  return {
    relative: value.price / price - 1,
    discount: 1 - price / value.price,
    required,
    metric: value.metric ?? null,
  };
}

export type Change = { label: string; impact: number; parameter?: string };

const assumptions: Record<string, string> = {
  growth: "收入增速",
  margin: "营业利润率",
  tax: "税率",
  interest: "净利息占比",
  capex: "资本开支占比",
  workingCapital: "营运资金增量占比",
  depreciation: "折旧摊销占比",
  roe: "股权回报率",
  payout: "分红率",
  discount: "折现率",
  perpetualGrowth: "永续增长率",
  terminalReturn: "长期资本回报率",
  shareGrowth: "稀释股数增速",
};
function parameterChange(key: string, before: unknown, after: unknown) {
  if (!assumptions[key]) return;
  const vector = (v: unknown): number[] => (Array.isArray(v) ? v : Array(5).fill(v));
  const a = vector(before),
    b = vector(after);
  const index = a.findIndex((n, i) => Number.isFinite(n) && Number.isFinite(b[i]) && n !== b[i]);
  if (index < 0) return;
  const pct = (n: number) => Number((100 * n).toFixed(2)) + "%";
  const period = Array.isArray(before) || Array.isArray(after) ? "第" + (index + 1) + "年" : "";
  return period + assumptions[key] + " " + pct(a[index]!) + " → " + pct(b[index]!);
}
const groups: [string, string[]][] = [
  ["收入基数与增长", ["revenue", "growth", "segments"]],
  ["经营利润率", ["margin"]],
  ["净利息与税率", ["interest", "tax"]],
  ["折旧、资本开支与营运资金", ["depreciation", "capex", "workingCapital"]],
  ["普通股权益与回报", ["book", "roe", "payout"]],
  ["折现率", ["discount"]],
  ["长期增长与资本回报", ["perpetualGrowth", "terminalReturn"]],
  ["可比倍数", ["pe", "pb", "evRevenue", "evEbitda"]],
  ["净债务、非经营资产及其他权益", ["debt", "cash", "nonOperatingAssets", "otherClaims"]],
  ["股数与稀释", ["shares", "dilutedShares", "shareGrowth"]],
];

// Sequential replacement assigns interactions to the later variable. If a hybrid
// case violates a method constraint, keep those changes together, never publish NaN.
export function compare(old: ModelCase, next: ModelCase, method: Method): Change[] {
  const result: Change[] = [];
  let last = calculate(old, method).price;
  const final = calculate(next, method).price;
  if (old.kind !== next.kind) return [{ label: "经营口径切换", impact: final - last }];
  const working = { ...old } as Record<string, unknown>;
  let pending: string[] = [];
  for (const [label, keys] of groups) {
    const changed: (string | undefined)[] = [];
    for (const key of keys) {
      const input = (next as Record<string, unknown>)[key];
      if (JSON.stringify(working[key]) !== JSON.stringify(input)) {
        changed.push(parameterChange(key, working[key], input));
        working[key] = input;
      }
    }
    if (!changed.length) continue;
    pending.push(method === "sotp" && keys.includes("segments") ? "分部收入、利润与倍数" : label);
    let price: number;
    try {
      price = calculate(working as ModelCase, method).price;
    } catch {
      continue;
    }
    if (price !== last)
      result.push({
        label: pending.join("、"),
        impact: price - last,
        ...(pending.length === 1 && changed.length === 1 && changed[0] ? { parameter: changed[0] } : {}),
      });
    last = price;
    pending = [];
  }
  if (last !== final) throw new Error("估值变化未能对账");
  return result;
}
