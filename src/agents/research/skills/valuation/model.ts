import { z } from "zod";
import { NON_CASH_INVESTMENT, RESTRICTED_FUNDS } from "../../../../foundation/financials/capital-structure-contract.ts";
import type { ValuationAnalysis } from "../../contract.ts";
import { buildAnalysis, selectionSchema } from "./components.ts";
import {
  methods,
  operatingForecast,
  financialForecast,
  terminal,
  calculate,
  compare,
  type Change,
  type Method,
  type ModelCase,
  type Value,
} from "./calculator.ts";
import type { ValuationDrivers } from "../business/valuation.ts";
import type { SourceDocument } from "../business/evidence.ts";
import { sha256 } from "../../../../lib/sha256.ts";

export const cases = ["bear", "base", "bull"] as const;
export type CaseName = (typeof cases)[number];
const text = z.string().trim().min(4).max(600);
const date = z.iso.date();
const citation = z
  .object({ sourceId: z.string().trim().min(1).max(128), quote: z.string().trim().min(6).max(360) })
  .strict();
const quantity = citation.extend({
  amount: z.number().nonnegative(),
  scale: z.union([z.literal(1), z.literal(1000), z.literal(1e6), z.literal(1e9)]),
});
type Quantity = z.infer<typeof quantity>;
const sum = (items: Quantity[]) => items.reduce((s, x) => s + x.amount * x.scale, 0);
const quantities = z.array(quantity).min(1).max(10);
const bridge = z.object({
  debt: quantities, cash: quantities, otherClaims: z.array(quantity).max(10),
  nonOperatingAssets: z.array(quantity).max(10).optional(),
}).strict();
const sample = citation.extend({
  name: z.string().trim().min(1).max(80),
  date,
  value: z.number().positive().max(10000),
});
const benchmark = z
  .object({
    metric: z.enum(["pe", "evRevenue", "evEbitda", "pb"]),
    segment: z.string().trim().min(1).max(80).optional(),
    reason: text,
    samples: z.array(sample).min(3).max(24),
  })
  .strict();
const division = z
  .object({
    name: z.string().trim().min(1).max(80),
    revenue: quantity,
    growth: z.tuple([z.number(), z.number(), z.number()]),
    margin: z.tuple([z.number(), z.number(), z.number()]).optional(),
  })
  .strict();
const explanation = z
  .object({
    fields: z.array(z.string().min(1).max(40)).min(1).max(5),
    reason: text,
    evidence: z.array(citation).min(1).max(4),
  })
  .strict();
const scenario = z.union([
  operatingForecast.extend({ terminal: terminal.optional() }),
  financialForecast.extend({ terminal: terminal.optional() }),
]);
export const proposalSchema = z
  .object({
    schemaVersion: z.literal("valuation-input.v1"),
    ticker: z.string().min(1).max(16),
    currency: z.string().regex(/^[A-Z]{3}$/),
    periodEnd: date,
    kind: z.enum(["operating", "cyclical", "financial"]),
    selection: z
      .object({
        primary: z.enum(methods),
        crossCheck: z.enum(methods).nullable(),
        reason: text,
        alternative: text,
        reconsider: text,
      })
      .strict(),
    shares: quantities,
    dilutedShares: quantity.optional(),
    bridge: bridge.optional(),
    book: quantity.optional(),
    capitalNote: text,
    benchmarks: z.array(benchmark).max(12),
    segments: z.array(division).min(2).max(8).optional(),
    bear: scenario,
    base: scenario,
    bull: scenario,
    assumptions: z.array(explanation).min(1).max(24),
    drivers: z
      .array(z.object({ id: z.number().int().positive(), field: z.string().min(1).max(40), reason: text }).strict())
      .min(2)
      .max(4),
    analysis: selectionSchema.optional(),
    risks: text,
    reviewAt: date,
  })
  .strict();
export type Proposal = z.infer<typeof proposalSchema>;
export type ForecastBasis = {
  ticker: string;
  currency: string;
  periodEnd: string;
  financialVersion: string;
  financialCompany: boolean;
  revenue: number | null;
  history: {
    periodStart: string;
    periodEnd: string;
    revenue: number | null;
    income: number | null;
    source: string;
  }[];
  business: { publicationId: string; version: number; drivers: ValuationDrivers };
  earnings: { publicationId: string; contentSha256: string; publishedAt: string } | null;
  asOf: string;
  disclosure?: { accession: string; publishedAt: string; needsCheck: boolean };
};
export type PriorBase = {
  publicationId: string;
  version: number;
  currency: string;
  periodEnd: string;
  method: Method;
  publishedAt?: string;
  input: ModelCase;
};
export type Draft = {
  analysis?: ValuationAnalysis[];
  basis: ForecastBasis;
  proposal: Proposal;
  references: { id: string; title: string; url?: string; digest: string }[];
  scenarios: Record<CaseName, { input: ModelCase; value: Value; check?: Value }>;
  attribution: null | {
    previousId: string;
    previousPublishedAt?: string;
    previousVersion: number;
    previousPrice: number;
    change: number | null;
    steps: Change[];
    note: string;
  };
};
export type ReviewedModel = Draft & {
  schemaVersion: "valuation.v1";
  review: {
    digest: string;
    round: number;
    reviewedAt: string;
    checks: { key: (typeof checkLabels)[number]; pass: boolean; reason: string }[];
  };
};
export const checkLabels = ["method", "capital", "drivers", "forecast", "risk"] as const;
export const draftHash = (draft: Draft) => sha256(JSON.stringify(draft));
const requireValid: (ok: unknown, message: string) => asserts ok = (ok, message) => {
  if (!ok) throw new Error(message);
};
const normalize = (input: string) => input.replace(/\s+/g, " ").trim();

export function bindEvidence(documents: SourceDocument[], asOf: string) {
  const used = new Map<string, SourceDocument>();
  const cite = (c: z.infer<typeof citation>, value?: number) => {
    const candidates = documents.filter(
      (d) => d.id === c.sourceId || (Boolean(d.url) && d.url === c.sourceId) || (Boolean(d.finalUrl) && d.finalUrl === c.sourceId),
    );
    const doc = candidates[0];
    requireValid(
      doc && candidates.length === 1 && normalize(doc.text).includes(normalize(c.quote)),
      "引文未在唯一的已读原文中定位：" + c.sourceId + "「" + c.quote.slice(0, 95) + "」。请直接截取已读原句，不要重排表格、换单位或改写。",
    );
    requireValid(!doc.date || Date.parse(doc.date) <= Date.parse(asOf), "引用晚于研究时间或日期无效：" + doc.id);
    if (value !== undefined) {
      const numbers = c.quote.replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "").match(/[-+]?\d+(?:\.\d+)?/g) ?? [];
      requireValid(
        numbers.some((n) => Number(n) === value),
        "引文没有包含输入原数：" + value,
      );
    }
    used.set(doc.id, doc);
  };
  return { cite, used };
}

const driverTargets: Record<string, string[]> = {
  销量: ["growth", "margin", "segments", "roe"],
  定价: ["growth", "margin", "segments", "roe"],
  留存: ["growth", "margin", "segments", "roe"],
  利润率: ["margin", "interest", "roe", "segments"],
  再投资: ["capex", "depreciation", "workingCapital", "payout", "terminalReturn", "shareGrowth"],
  超额回报期限: ["growth", "margin", "roe", "terminalReturn", "perpetualGrowth"],
};

function validate(p: Proposal, b: ForecastBasis, docs: SourceDocument[]) {
  requireValid(
    p.ticker === b.ticker && p.currency === b.currency && p.periodEnd === b.periodEnd,
    "公司、币种或基期与冻结资料不符",
  );
  requireValid(
    b.business.drivers.ticker === b.ticker && b.business.drivers.dataAsOf <= b.asOf.slice(0, 10),
    "业务假设对应公司或日期错误",
  );
  requireValid(
    p.reviewAt > b.asOf.slice(0, 10) && Date.parse(p.reviewAt) - Date.parse(b.asOf) <= 366 * 86400000,
    "复核日期需在未来一年内",
  );
  const selected = [p.selection.primary, p.selection.crossCheck].filter((m): m is Method => !!m);
  requireValid(new Set(selected).size === selected.length, "交叉验证不能重复主方法");
  const finance = p.kind === "financial";
  requireValid(finance === b.financialCompany, "所选公司类型与最近财报的金融或经营口径不一致");
  const firm = selected.some((m) => ["dcf", "evEbitda", "evRevenue", "sotp"].includes(m));
  requireValid(finance === !!p.book && finance === !p.dilutedShares, "金融企业需普通股权益，经营企业需稀释加权股数");
  requireValid(finance || !!b.revenue, "没有连续四季的有效收入，无法给出经营估值");
  requireValid(firm === !!p.bridge, "使用企业价值法时必须且仅此时填写净债务调整，不能把缺项当作零");
  requireValid(selected.includes("sotp") === !!p.segments, "分部法必须包含且仅分部法允许分部参数");
  if (p.selection.primary === "pe")
    requireValid(
      b.history.every((q) => q.income !== null && q.income > 0),
      "近期亏损或利润缺失，不能以单年市盈率为主模型",
    );
  if (p.kind === "cyclical")
    requireValid(["dcf", "sotp"].includes(p.selection.primary), "周期企业须用跨周期的现金流或分部估值作为主方法");
  const { cite, used } = bindEvidence(docs, b.asOf);
  const amounts = [
    ...p.shares,
    p.dilutedShares,
    p.book,
    ...(p.bridge?.debt ?? []),
    ...(p.bridge?.cash ?? []),
    ...(p.bridge?.nonOperatingAssets ?? []),
    ...(p.bridge?.otherClaims ?? []),
    ...(p.segments ?? []).map((x) => x.revenue),
  ];
  const unique = new Set<string>();
  for (const q of amounts) {
    if (!q) continue;
    requireValid(
      ["capital", "financials"].includes(q.sourceId) || q.sourceId.startsWith("sec-"),
      "财务原数需来自已读申报、资本表或财务表",
    );
    if (q.sourceId === "capital" || q.sourceId === "financials")
      requireValid(q.scale === 1, "已统一为基础单位的财务表禁止再次乘倍率");
    if (q.sourceId === "financials")
      requireValid(
        p.segments?.some((s) => s.revenue === q),
        "季度利润表不提供股数或资本结构，请引用 SEC 原文或资本表",
      );
    if (p.shares.includes(q))
      requireValid(
        !/(?:weighted[ -]*average|diluted weighted|加权平均|加权稀释|稀释加权)/i.test(q.quote),
        "不得以加权股数代替期末在外股数",
      );
    if (p.bridge?.cash.includes(q) || p.bridge?.nonOperatingAssets?.includes(q))
      requireValid(!RESTRICTED_FUNDS.test(q.quote), "受限资金不得抵减净债务");
    if (p.bridge?.cash.includes(q))
      requireValid(!NON_CASH_INVESTMENT.test(q.quote), "权益、长期或非流通投资不能计入可用现金，请核对价值后单列非经营性资产");
    cite(q, q.amount);
    if (q.amount > 0) {
      const key = JSON.stringify([q.sourceId, normalize(q.quote), q.amount]);
      requireValid(!unique.has(key), "同一财务原数重复计入，请核对股类、加权股数、合计及明细");
      unique.add(key);
    }
  }
  const fields = new Set<string>();
  for (const key of cases) {
    const scenario = p[key];
    requireValid(finance === "roe" in scenario, "三情景必须采用同一公司类型");
    requireValid(
      (selected.includes("dcf") || selected.includes("residual")) === !!scenario.terminal,
      "折现法必须提供且仅折现法可提供终值参数",
    );
    for (const name of Object.keys(scenario)) if (name !== "terminal") fields.add(name);
    for (const name of Object.keys(scenario.terminal ?? {})) fields.add(name);
  }
  if (p.segments) fields.add("segments");
  const explained = new Set<string>();
  for (const item of p.assumptions) {
    for (const f of item.fields) {
      requireValid(fields.has(f) && !explained.has(f), "未知或重复解释的参数：" + f);
      explained.add(f);
    }
    for (const c of item.evidence) cite(c);
  }
  const missing = [...fields].filter((f) => !explained.has(f));
  const issues = missing.length ? ["assumptions 缺少证据及假设说明：" + missing.join("、")] : [];
  const business = b.business.drivers.drivers;
  const mapped = new Set<number>();
  for (const driver of p.drivers) {
    const d = business[driver.id - 1];
    requireValid(d && !mapped.has(driver.id), "业务假设编号无效或重复计价");
    mapped.add(driver.id);
    if (driver.field === "watch") continue;
    if (d.confidence === "低" || !d.sources.length) {
      issues.push("drivers 中第 " + driver.id + " 项低信心或缺证，只能填 field=watch");
      continue;
    }
    requireValid(
      fields.has(driver.field) && driverTargets[d.variable]?.includes(driver.field),
      "业务假设与经营参数不匹配：" + driver.field,
    );
  }
  if (mapped.size !== business.length) issues.push("必须逐项处理本版业务假设，遗漏请补入 drivers");
  requireValid(!issues.length, issues.join("。"));
  requireValid(
    p.drivers.some((d) => d.field !== "watch"),
    "没有可用于数值预测的业务假设",
  );
  const benchmarks = new Set<string>();
  for (const a of p.benchmarks) {
    const key = a.segment ?? a.metric;
    requireValid(!benchmarks.has(key), "可比组重复：" + key);
    benchmarks.add(key);
    requireValid(
      a.segment
        ? (a.metric === "evRevenue" || a.metric === "evEbitda") && p.segments?.some((s) => s.name === a.segment)
        : selected.includes(a.metric),
      "可比组与方法、分部不一致",
    );
    const names = new Set<string>();
    const citations = new Set<string>();
    for (const s of a.samples) {
      requireValid(
        s.date <= b.asOf.slice(0, 10) && s.name.toUpperCase() !== b.ticker,
        "倍数不得使用未来数据或目标公司自身的当前价格",
      );
      const k = s.name.toLowerCase(),
        q = s.sourceId + normalize(s.quote);
      requireValid(!names.has(k) && !citations.has(q), "可比样本重复");
      names.add(k);
      citations.add(q);
      cite(s, s.value);
    }
  }
  const disclosure = b.disclosure;
  if (disclosure?.needsCheck) {
    requireValid(
      [...used.keys()].some((id) => id.startsWith("sec-" + disclosure.accession + "-")),
      "必须核对并引用影响本次更新的申报原文：" + disclosure.accession,
    );
  }
  return { used, cite };
}

// Interpolated quartiles make the chosen peer group and dispersion inspectable.
function multiple(b: z.infer<typeof benchmark>, index: number) {
  const sorted = b.samples.map((s) => s.value).sort((a, b) => a - b);
  const pos = ((index + 1) * (sorted.length - 1)) / 4,
    lo = Math.floor(pos);
  return sorted[lo]! + (sorted[Math.ceil(pos)]! - sorted[lo]!) * (pos - lo);
}

function createInput(p: Proposal, b: ForecastBasis, key: CaseName): ModelCase {
  const { terminal, ...params } = p[key];
  const i = cases.indexOf(key);
  const common = {
    ...params,
    ...terminal,
    shares: sum(p.shares),
    ...Object.fromEntries(p.benchmarks.filter((x) => !x.segment).map((x) => [x.metric, multiple(x, i)])),
  };
  if (p.kind === "financial" && "roe" in params) return { ...common, ...params, kind: p.kind, book: sum([p.book!]) };
  if (p.kind === "financial" || !("margin" in params) || !b.revenue) throw new Error("缺少经营预测");
  const segments = p.segments?.map((s) => {
    const group = p.benchmarks.find((x) => x.segment === s.name);
    if (!group || (group.metric !== "evRevenue" && group.metric !== "evEbitda"))
      throw new Error("分部缺少独立倍数依据");
    return {
      name: s.name,
      revenue: sum([s.revenue]),
      growth: s.growth[i]!,
      metric: group.metric,
      margin: s.margin?.[i],
      multiple: multiple(group, i),
    };
  });
  return {
    ...common,
    ...params,
    kind: p.kind,
    revenue: b.revenue,
    dilutedShares: sum([p.dilutedShares!]),
    ...(p.bridge
      ? {
          debt: sum(p.bridge.debt), cash: sum(p.bridge.cash), otherClaims: sum(p.bridge.otherClaims),
          ...(p.bridge.nonOperatingAssets?.length ? { nonOperatingAssets: sum(p.bridge.nonOperatingAssets) } : {}),
        }
      : {}),
    segments,
  };
}

export async function prepareDraft(
  raw: unknown,
  basis: ForecastBasis,
  documents: SourceDocument[],
  previous: PriorBase | null,
): Promise<Draft> {
  const checked = proposalSchema.safeParse(raw);
  if (!checked.success)
    throw new Error(
      "估值输入不完整：" +
        checked.error.issues
          .slice(0, 6)
          .map((i) => i.path.join(".") + " " + i.message)
          .join("，"),
    );
  const p = checked.data;
  const { used, cite } = validate(p, basis, documents);
  const { primary, crossCheck } = p.selection;
  const scenarios = {} as Draft["scenarios"];
  for (const name of cases) {
    const input = createInput(p, basis, name);
    scenarios[name] = {
      input,
      value: calculate(input, primary),
      ...(crossCheck ? { check: calculate(input, crossCheck) } : {}),
    };
  }
  const { bear, base, bull } = scenarios;
  requireValid(
    bear.value.price <= base.value.price &&
      base.value.price <= bull.value.price &&
      bear.value.price < bull.value.price,
    "情景估值倒挂或无差异，不可重排结果，须检查假设",
  );
  const analysis = buildAnalysis({ basis, proposal: p, scenarios }, documents, cite);
  const references = await Promise.all(
    [...used.values()].map(async (d) => ({
      id: d.id,
      title: d.title.slice(0, 200),
      url: d.url?.startsWith("https://") ? d.url : undefined,
      digest: await sha256(d.text),
    })),
  );
  let attribution: Draft["attribution"] = null;
  if (previous) {
    const same =
      previous.currency === basis.currency && previous.method === primary && previous.input.kind === base.input.kind;
    const previousPrice = calculate(previous.input, previous.method).price;
    const steps = same ? compare(previous.input, base.input, primary) : [];
    const change = same ? base.value.price - previousPrice : null;
    if (change !== null)
      requireValid(
        Math.abs(change - steps.reduce((n, s) => n + s.impact, 0)) < 1e-7 * Math.max(1, previousPrice),
        "变化归因与估值总变化不符",
      );
    attribution = {
      previousId: previous.publicationId,
      ...(previous.publishedAt ? { previousPublishedAt: previous.publishedAt } : {}),
      previousVersion: previous.version,
      previousPrice,
      change,
      steps,
      note: !same
        ? "方法、企业类型或币种变化，暂停逐项比较。"
        : previous.periodEnd !== basis.periodEnd
          ? "预测基期已滚动。各项影响含期间变化，不能全归因于经营改善或恶化。"
          : "按未舍入数值逐项计算，共同影响计入后替换项。",
    };
  }
  return { basis, proposal: p, references, scenarios, attribution, ...(p.analysis ? { analysis } : {}) };
}
