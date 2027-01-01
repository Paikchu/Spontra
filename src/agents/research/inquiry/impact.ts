import { z } from "zod";
import type { InquirySource, InquiryFinding, ImpactPreview } from "./contract.ts";

const label = (max: number) => z.string().trim().min(1).max(max).refine(s => !/https?:\/\/|<[^>]+>|\[\[BUBBLE\]\]/i.test(s));
const reference = z.number().int().positive().nullable();
// The output is the exposure of a business, not another quote or industry index.
const outcomes = ["收入", "成本", "毛利", "毛利率", "营业利润", "营业利润率", "净利润", "现金流", "单位贡献", "投资回报率", "盈亏平衡点"] as const;
export const impactSchema = z.object({
  target: label(90), horizon: label(80), metric: z.enum(outcomes), unit: label(35),
  mechanism: label(270), limit: label(280), formula: label(140), transmission: label(240),
  refs: z.array(z.number().int().positive()).min(1).max(6),
  inputs: z.array(z.object({
    key: z.string().regex(/^[a-z]$/), label: label(65), unit: label(30),
    base: z.number(), stress: z.number(), baseRef: reference, stressRef: reference,
    basis: label(170),
  })).min(1).max(7),
});
export type ImpactSpec = z.infer<typeof impactSchema>;
export type Impact = ImpactSpec & { base: number; stress: number; change: number; changePct: number | null };
// Only a single changed assumption can be named without hiding other drivers.
export function previewImpact(impact: Impact): ImpactPreview {
  const { target, horizon, metric, unit, base, stress } = impact;
  const preview: ImpactPreview = { target, horizon, metric, unit, base, stress };
  const changes = impact.inputs.filter(input => input.base !== input.stress);
  if (changes.length === 1) {
    const input = changes[0]!;
    preview.driver = { label: input.label, unit: input.unit, base: input.base, stress: input.stress };
    if (impact.inputs.length === 2) {
      const fixed = impact.inputs.find(i => i.base === i.stress)!;
      preview.fixed = { label: fixed.label, unit: fixed.unit, value: fixed.base };
    }
  }
  return preview;
}

type Observation = { value: number; ref: number | null };

// A small arithmetic grammar, never code execution. Only unit conversions and
// the identity constant may be literals. All other inputs have visible lineage.
function evaluate(formula: string, inputs: Map<string, number>): number {
  const tokens = formula.match(/[a-z]|\d+|[^\s]/g) ?? [];
  const used = new Set<string>();
  let i = 0;
  const invalid = (): never => { throw new Error("公式仅支持变量、常数 1 或 100、四则运算和括号，且须使用全部变量。"); };
  function atom(): number {
    const term = tokens[i++];
    if (!term) return invalid();
    if (term === "-") return -atom();
    if (term === "(") {
      const v = sum();
      if (tokens[i++] !== ")") return invalid();
      return v;
    }
    if (term === "1" || term === "100") return Number(term);
    if (!inputs.has(term)) return invalid();
    used.add(term);
    return inputs.get(term)!;
  }
  function product(): number {
    let left = atom();
    while (tokens[i] === "*" || tokens[i] === "/") {
      const op = tokens[i++];
      const right = atom();
      if (op === "/" && !right) throw new Error("情景计算的分母不能为零。");
      left = op === "*" ? left * right : left / right;
    }
    return left;
  }
  function sum(): number {
    let left = product();
    while (tokens[i] === "+" || tokens[i] === "-") {
      const op = tokens[i++];
      const right = product();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }
  const result = sum();
  if (i !== tokens.length || used.size !== inputs.size || !Number.isFinite(result)) return invalid();
  return result;
}

function numericEvidence({ value, ref }: Observation, sources: InquirySource[]) {
  if (ref === null) return;
  const text = sources.find(s => s.id === ref)?.text ?? "";
  const values = text.replace(/([−–])(?=\d)/g, "-").match(/(?<![a-zA-Z0-9.+-])[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g) ?? [];
  if (!values.some(v => Number(v.replaceAll(",", "")) === value)) {
    throw new Error("参数 " + value + " 与引用 " + ref + " 中的原始数字不符。请保留原单位，或对假设填 null 并说明理由。");
  }
}

const display = (n: number) => Number(n.toPrecision(6)).toString();
export function calculateImpact(input: unknown, sources: InquirySource[]): { impact: Impact; finding: InquiryFinding } {
  const spec = impactSchema.parse(input);
  const baseValues = new Map<string, number>(), stressValues = new Map<string, number>();
  const refs = new Set(spec.refs);
  const detail: string[] = [];
  const explain = (v: number, ref: number | null) => display(v) + (ref === null ? "（假设）" : "〔" + ref + "〕");
  for (const p of spec.inputs) {
    if (baseValues.has(p.key)) throw new Error("变量名重复。");
    for (const [value, ref] of [[p.base,p.baseRef],[p.stress,p.stressRef]] as const) {
      numericEvidence({ value, ref }, sources);
      if (ref !== null) refs.add(ref);
    }
    baseValues.set(p.key, p.base);
    stressValues.set(p.key, p.stress);
    detail.push(p.key + " · " + p.label + "（" + p.unit + "） " + explain(p.base, p.baseRef) + " → " + explain(p.stress, p.stressRef) + "。" + p.basis);
  }
  if (![...refs].every(id => sources.some(s => s.id === id))) throw new Error("情景引用了未读取的材料。");
  if (!spec.inputs.some(p => p.base !== p.stress && (p.stressRef === null || p.baseRef === null))) {
    throw new Error("请改变一个假设变量，不要把两期已披露数值的对比称为压力情景。");
  }
  const base = evaluate(spec.formula, baseValues), stress = evaluate(spec.formula, stressValues);
  const change = stress - base;
  if (!Number.isFinite(change) || !change) throw new Error("情景必须改变一个有效的经营变量并产生有限、可解释的影响。");
  const pct = base > 0 && spec.unit !== "%" && !/百分点|百分比/.test(spec.unit) ? change / base * 100 : null;
  if (pct !== null && !Number.isFinite(pct)) throw new Error("情景变动幅度无效。");
  const impact = { ...spec, base, stress, change, changePct: pct };
  const illustrative = spec.inputs.every(p => p.baseRef === null && p.stressRef === null);
  const changeLabel = display(change) + (spec.unit === "%" ? " 个百分点" : " " + spec.unit);
  const finding = {
    heading: "情景测算 · " + spec.target,
    analysis: [
      spec.horizon + "，" + spec.mechanism, spec.transmission,
      spec.metric + "从 " + display(base) + " " + spec.unit + " 变为 " + display(stress) + " " + spec.unit
        + "，变动 " + changeLabel + (pct === null ? "" : "（" + display(pct) + "%）") + "。",
      "计算式 " + spec.formula, ...detail,
      (illustrative ? "全部输入均为假设，仅展示影响机制。" : "这是条件测算，不代表公司指引。") + spec.limit,
    ].join("\n\n"),
    refs: [...refs],
  };
  return { impact, finding };
}
