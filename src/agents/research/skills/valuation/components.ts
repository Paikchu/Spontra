import { z } from "zod";
import { edgarArchiveCik } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { ValuationAnalysis } from "../../contract.ts";
import type { SourceDocument } from "../business/evidence.ts";
import { calculate, labels, type ModelCase } from "./calculator.ts";
import type { Draft } from "./model.ts";

const ids = [
  "margin",
  "discount",
  "cashFlow",
  "funding",
  "dilution",
  "segments",
  "cycle",
  "returns",
  "crossCheck",
  "utilization",
  "retention",
  "orders",
] as const satisfies readonly ValuationAnalysis["id"][];

export const componentGuide = `analysis 必须存在，是一个由组件对象组成的 JSON 数组。每个对象的 id 必须从以下英文标识中原样复制（大小写敏感）：${ids.join(", ")}。
id 是组件类型，严禁使用公司编号、假设编号、自造标识或汉字。driver 是本公司对应假设的整数编号，不要用字符串。reason 是选择该图的具体业务理由，一句中文，建议 15 至 40 个字，不编造事实。
例如 {"id":"margin","driver":1,"reason":"续约折扣可能压低利润率，检验估值能承受多大降幅"}。此例只说明格式，实际选择须依据业务特征及估值方法。没有合适组件时保留 []。`;

const observation = z
  .object({
    sourceId: z
      .string()
      .regex(/^sec-[\d-]+$/)
      .max(128),
    quote: z.string().trim().min(6).max(360),
  })
  .strict();
export const selectionSchema = z
  .array(
    z
      .object({
        id: z.enum(ids),
        driver: z.number().int().min(1).max(4),
        reason: z
          .string()
          .trim()
          .min(4)
          .max(100)
          .regex(/^[^<>\r\n]+$/),
        observations: z.array(observation).min(2).max(6).optional(),
      })
      .strict(),
  )
  .max(3)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "分析组件不得重复");
type Selection = z.infer<typeof selectionSchema>[number];
type Context = Pick<Draft, "basis" | "scenarios" | "proposal">;
type Chart = Omit<ValuationAnalysis, "driver" | "reason" | "id">;
type Cite = (source: z.infer<typeof observation>) => void;

const percent = (n: number) => Number((100 * n).toFixed(2)) + "%";
const year = (year: number) => "第" + year + "年";
const rate = (n: number | number[], i: number) => (Array.isArray(n) ? n[i]! : n);
const series = (values: number[]) => values.map((value, i) => ({ label: year(i + 1), value }));

function shifted(m: ModelCase, id: "margin" | "discount", offset: number): ModelCase {
  if (id === "discount") return { ...m, discount: m.discount! + offset };
  if (m.kind === "financial") throw new Error("金融企业没有经营利润率敏感性");
  return { ...m, margin: Array.isArray(m.margin) ? m.margin.map((v) => v + offset) : m.margin + offset };
}

// Reprice only when the quote is comparable. Solve inside the displayed interval
// and refuse unsupported, ambiguous or out-of-range intersections.
export function atQuote(module: ValuationAnalysis, ctx: Context, price: number): ValuationAnalysis {
  const id = module.id;
  if ((id !== "margin" && id !== "discount") || !module.points.every((p) => p.input !== undefined)) return module;
  const { input, value } = ctx.scenarios.base;
  if (id === "discount" && input.kind !== "financial" && value.years.some((y) => y.fcff! < 0)) return module;
  const up = id === "margin";
  const initial = id === "discount" ? input.discount! : input.kind !== "financial" ? rate(input.margin, 0) : 0;
  const points = module.points;
  if (points.some((p, i) => i > 0 && (up ? p.value <= points[i - 1]!.value : p.value >= points[i - 1]!.value)))
    return module;
  if (
    price < Math.min(points[0]!.value, points.at(-1)!.value) ||
    price > Math.max(points[0]!.value, points.at(-1)!.value)
  )
    return module;
  let low = points[0]!.input!,
    high = points.at(-1)!.input!;
  const cost = (n: number) => calculate(shifted(input, id, n - initial), value.method).price;
  try {
    for (let step = 0; step < 30; step++) {
      const n = (low + high) / 2;
      if (cost(n) < price === up) low = n;
      else high = n;
    }
    if (Math.abs(cost(high) - price) > 1e-6 * Math.max(1, price)) return module;
    return { ...module, parity: { label: up ? "与股价持平的首年营业利润率" : "与股价持平的折现率", value: high } };
  } catch {
    return module;
  }
}

function shock(m: ModelCase, id: "discount" | "margin", ctx: Context): Chart | undefined {
  const primary = ctx.proposal.selection.primary;
  if (id === "margin" && (m.kind === "financial" || !["pe", "dcf", "evEbitda"].includes(primary))) return;
  if (id === "discount" && (!m.discount || !["dcf", "residual"].includes(primary))) return;
  const initial = id === "discount" ? m.discount! : m.kind !== "financial" ? rate(m.margin, 0) : 0;
  // Keep equally spaced points and a valid downside close to the model boundary.
  // Invalid prices are never drawn as zero or replaced by clamped inputs.
  const points = [];
  for (const scale of [1, 0.5, 0.25, 0.125]) {
    points.length = 0;
    for (const step of [-2, -1, 0, 1, 2]) {
      const offset = step * (id === "margin" ? 0.025 : 0.005) * scale;
      const input = shifted(m, id, offset);
      try {
        points.push({
          label: percent(initial + offset),
          input: initial + offset,
          value: calculate(input, primary).price,
        });
      } catch {
        break;
      }
    }
    if (points.length === 5) break;
  }
  if (points.length !== 5 || points[0]!.value === points[4]!.value) return;
  return {
    plot: "shock",
    unit: "price",
    title: id === "margin" ? "营业利润率与每股估值" : "折现率与每股估值",
    detail:
      id === "margin"
        ? "横轴为首年营业利润率，后续各年同步调整相同百分点。其他假设固定。"
        : "仅改变折现率，现金流和长期假设保持不变。",
    focus: id === "margin" ? 1 : 3,
    reference: { label: "基准估值", value: ctx.scenarios.base.value.price },
    points,
  };
}

function projected(id: Selection["id"], ctx: Context): Chart | undefined {
  const { input: m, value: v, check } = ctx.scenarios.base;
  const years = v.years;
  switch (id) {
    case "margin":
    case "discount":
      return shock(m, id, ctx);
    case "segments": {
      const components = v.components ?? check?.components;
      if (!components?.length) return;
      const total = components.reduce((s, c) => s + c.value, 0);
      return {
        plot: "breakdown",
        unit: "percent",
        title: "各业务占企业价值的比重",
        focus: 0,
        detail: "按分部估值计算。尚未扣除公司层面的净债务及其他权益。",
        points: components.map((c) => ({ label: c.name, value: c.value / total })).sort((a, b) => b.value - a.value),
      };
    }
    case "cashFlow":
      if (m.kind === "financial") return;
      return {
        plot: "series",
        unit: "currency",
        title: "企业自由现金流",
        focus: 4,
        points: series(years.map((y) => y.fcff!)),
        detail: "基准预测，已扣除资本开支和新增营运资金，未计利息及借款。",
      };
    case "funding": {
      if (m.kind === "financial" || m.cash === undefined || m.debt === undefined) return;
      let balance = m.cash;
      const points = [{ label: "期初", value: balance }, ...series(years.map((y) => (balance += y.fcff!)))];
      const low = Math.min(...points.map((p) => p.value));
      if (low >= m.cash && m.debt <= m.cash) return;
      return {
        plot: "series",
        unit: "currency",
        title: "扩张后的资金余量",
        focus: points.findIndex((p) => p.value === low),
        points,
        detail: "期初可扣现金加累计企业自由现金流。负值表示资金缺口，未计利息、到期还本或新增融资。",
      };
    }
    case "cycle":
      if (m.kind !== "cyclical") return;
      return {
        plot: "series",
        unit: "percent",
        title: "周期中的营业利润率",
        focus: 4,
        points: series(years.map((_, i) => rate(m.margin, i))),
        detail: "基准预测。观察模型假设的利润率回升或回落需要多久。",
      };
    case "dilution": {
      if (m.kind === "financial" || !years.some((y) => Math.abs(y.shares - m.dilutedShares) > 1e-6)) return;
      const points = series(years.map((y) => m.dilutedShares / y.shares - 1));
      return {
        plot: "series",
        unit: "percent",
        title: "股数变化对每股收益的影响",
        focus: 4,
        points,
        detail: "假设各年可分配利润相同，比较预测稀释股数与当前稀释加权股数。未计新融资的收益。",
      };
    }
    case "returns":
      if (m.kind !== "financial") return;
      return {
        plot: "series",
        unit: "percent",
        title: "股权回报率",
        focus: 4,
        points: series(years.map((_, i) => rate(m.roe, i))),
        ...(m.discount == null ? {} : { reference: { label: "股权成本", value: m.discount } }),
        detail: "基准预测，以每年净利润除以期初普通股权益。",
      };
    case "crossCheck":
      if (!check) return;
      return {
        plot: "comparison",
        unit: "price",
        title: "两种方法的估值",
        focus: 1,
        detail: ctx.proposal.selection.alternative,
        points: [
          { label: labels[v.method], value: v.price },
          { label: labels[check.method], value: check.price },
        ],
      };
  }
}

const observed = {
  utilization: {
    title: "产能利用率",
    match:
      /\b(?:capacity|equipment|machine|plant|factory|manufacturing|fleet|compute|gpu|server|data[- ]center)[- ]utili[sz]ation\b|\butili[sz]ation of (?:our )?(?:production capacity|equipment|plants?|fleet|servers?|GPUs?)\b|(?:产能|设备|算力)利用率/i,
    limit: 100,
  },
  retention: {
    title: "净收入留存率",
    match:
      /\b(?:NRR|NDR|(?:net[- ](?:revenue|dollar|arr|dollar[- ]based)|(?:revenue|dollar)[- ]based[- ]net)[- ]retention)\b|净(?:收入|金额|美元)留存率/i,
    limit: 1000,
  },
  orders: {
    title: "订单转收入比例",
    match:
      /\b(?:backlog|remaining performance obligations?)\b.*\b(?:converted|recogni[sz]ed)\b|\b(?:recogni[sz]ed|converted)\b.*\b(?:backlog|remaining performance obligations?)\b|(?:订单|履约义务).{0,36}(?:确认收入|转为收入|已兑现)/i,
    limit: 100,
  },
};

const forwardLooking =
  /\b(?:expect\w*|forecast\w*|anticipat\w*|targets?|projected|would|will|should|could|guidance|may (?:be|rise|fall|reach|increase|decrease|convert))\b|预计|将于|目标|预期/i;
const changeOrBound =
  /\b(?:yoy|year[- ]over[- ]year|percentage points?|at least|more than|less than|(?:over|above|below|under|exceeded|declined|increased|down|up)(?=\s*\d+(?:\.\d+)?\s*[%％])|(?:grew|increased|decreased|fell|declined|rose|changed|improved) by)\b|同比|环比|百分点|增幅|下降了|增长了|提升了|超过|不足|不低于|至少/i;

// Check the immediate context as well as the quoted span. A shortened quote
// must not turn a projected operating metric into a historical observation.
function isMeasured(text: string, quote: string) {
  const source = text.replace(/\s+/g, " ");
  const excerpt = quote.replace(/\s+/g, " ");
  const start = source.indexOf(excerpt);
  if (start < 0 || source.indexOf(excerpt, start + 1) !== -1) return false;
  const prefix =
    source
      .slice(Math.max(0, start - 140), start)
      .split(/[.!?。！？;]/)
      .at(-1) ?? "";
  return !forwardLooking.test(prefix + " " + excerpt) && !changeOrBound.test(excerpt);
}

function historical(s: Selection, ctx: Context, documents: SourceDocument[], cite: Cite): Chart {
  if (!s.observations || !(s.id in observed)) throw new Error("披露类组件需要至少两个可核实的独立时点");
  const spec = observed[s.id as keyof typeof observed];
  const driver = ctx.basis.business.drivers.drivers[s.driver - 1]!;
  if (s.id === "retention" ? driver.variable !== "留存" : !["销量", "利润率", "再投资"].includes(driver.variable))
    throw new Error("指标与对应业务假设不符");
  let last = "";
  let company: number | null = null;
  const points = s.observations.map((o) => {
    cite(o);
    const doc = documents.find((d) => d.id === o.sourceId)!;
    const day = doc.date?.slice(0, 10);
    const issuer = doc.url ? edgarArchiveCik(doc.url) : null;
    const matches = [...o.quote.matchAll(/(?<![\d.,+−-])([+-]?\d+(?:\.\d+)?)\s*[%％]/g)];
    const n = Number(matches[0]?.[1]);
    if (
      !day ||
      day <= last ||
      !z.iso.date().safeParse(day).success ||
      !issuer ||
      (company !== null && issuer !== company) ||
      !spec.match.test(o.quote) ||
      matches.length !== 1 ||
      o.quote.split(/[%％]/).length !== 2 ||
      !(n >= 0 && n <= spec.limit) ||
      (s.id === "orders" && !/\brevenues?\b|收入/i.test(o.quote)) ||
      !isMeasured(doc.text, o.quote)
    )
      throw new Error(
        spec.title + "必须使用按披露日升序的同口径已实现百分比，每条原文必须能唯一定位且只包含一个百分比",
      );
    last = day;
    company = issuer;
    return { label: day, value: n / 100, source: doc.url };
  });
  return {
    plot: "series",
    unit: "percent",
    title: spec.title,
    focus: points.length - 1,
    detail: "按申报披露日排列，采用公司披露口径。",
    points,
  };
}

export function buildAnalysis(ctx: Context, documents: SourceDocument[], cite: Cite): ValuationAnalysis[] {
  const result: ValuationAnalysis[] = [];
  for (const selection of ctx.proposal.analysis ?? []) {
    const binding = ctx.proposal.drivers.find((d) => d.id === selection.driver);
    if (!binding || binding.field === "watch") {
      const available = ctx.proposal.drivers.filter(d => d.field !== "watch").map(d => d.id);
      throw new Error(`分析组件须绑定已进入预测的业务假设。请核对 ${selection.id} 的 driver=${selection.driver}，可用编号为 ${available.join("、")}。若不适用请移除此图。`);
    }
    const { id, driver, reason } = selection;
    if (selection.observations && !(id in observed)) throw new Error("模型计算类组件不接收外部数值");
    const chart = id in observed ? historical(selection, ctx, documents, cite) : projected(id, ctx);
    if (!chart || chart.focus < 0 || !chart.points.every((p) => Number.isFinite(p.value)))
      throw new Error("所选分析缺少有效输入或不适用当前模型，请改选或移除：" + id);
    result.push({ id, driver, reason, ...chart });
  }
  return result;
}
