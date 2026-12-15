import { z } from "zod";
import type { WorkspaceComputationInput, WorkspaceComputationRecord } from "../../../ai/computer/contract.ts";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import { arithmeticNames, arithmeticUnit, calculateTyped, type ArithmeticInput } from "../../../lib/computed-units.ts";

export const NUMERIC_ENGINE_GUIDE = `Use an ordered JSON array of {id,label,op,refs:[...]} with unique IDs. Each ref is an exact numeric fact ID or an earlier metric ID. Never supply a value, JavaScript, or a copied amount.
- growth(current,prior) → percent, change(current,prior) → difference, bps(currentRate,priorRate) → basis-point difference, margin(part,total) → percent, ratio(part,total) → multiple, fcf(operatingCashFlow,cashCapex) → cash flow after capex, add/mean(two or more), subtract(left,right). marginEx(profit,revenue,netExclusion) removes the same NET amount once from both. Never also add back a reversal included in that net amount.
- Custom example: {"id":"calc_adjusted","label":"Margin after expense","op":"formula","refs":["profitId","expenseId","revenueId"],"expression":"(profit-expense)/revenue","unit":"percent"}. Distinct variables bind in first-use order. Use only + - * / ( ) with at most one literal, either 1 for ratio offsets or /2 /3 /4 for averages. No rounding or *100. Inputs are in base units (percent rates as fractions); unit "percent" or "bps" automatically scales output.
- Match periods. For an intentional bridge such as annual guidance less YTD or a scenario with undated evidence, only "formula" supports "periodMode":"bridge". State the assumption in the label and report. Never present a bridge as a reported period.`;

const definitionSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/),
    label: z.string().trim().min(1).max(300),
    op: z.enum(["growth", "change", "margin", "marginEx", "fcf", "bps", "ratio", "add", "mean", "subtract", "formula"]),
    refs: z.array(z.string().min(1).max(500)).min(1).max(32),
    expression: z.string().trim().min(1).max(512).optional(),
    unit: z.string().trim().min(1).max(40).optional(),
    periodMode: z.literal("bridge").optional(),
  })
  .strict();

type Definition = z.infer<typeof definitionSchema>;
type Metric = WorkspaceComputationRecord & { period: string };
type Source = DataProvenanceSourceEntry & { concept?: string | null; dimensions?: string };
type Operand = {
  input: WorkspaceComputationInput & { valueBase: number; unit: string };
  kind: ArithmeticInput["kind"];
  leaves: Set<Source>;
};

function sourceOperand(ref: string, sources: Record<string, Source>): Operand {
  const s = Object.hasOwn(sources, ref) ? sources[ref] : undefined;
  if (
    s?.origin !== "source" ||
    s.ref !== ref ||
    typeof s.valueBase !== "number" ||
    !Number.isFinite(s.valueBase) ||
    !s.unit
  ) {
    throw new Error(
      `${ref} needs a numeric fact with unit or an earlier metric. Passage and table IDs alone cannot provide values.`,
    );
  }
  return {
    kind: "fact",
    leaves: new Set([s]),
    input: {
      ref,
      label: s.label,
      valueBase: s.valueBase,
      unit: s.unit,
      shown: s.shown,
      period: s.period,
      statement: s.statement,
      url: s.url,
    },
  };
}

function periodFor(def: Definition, args: Operand[]): string {
  if (def.periodMode === "bridge") return "cross-period bridge";
  const periods = args.map(({ input }) => {
    const text = input.period ?? "";
    const m = /^(?:(?:(\d+) months? to|at|ending) )?(\d{4}-\d{2}-\d{2})$/.exec(text);
    if (!m) {
      throw new Error(
        `${input.ref} has no single dated period. Use a dated fact or an explicitly explained formula with periodMode "bridge".`,
      );
    }
    return { text, months: m[1] ? Number(m[1]) : text.startsWith("at ") ? 0 : null, end: m[2]! };
  });
  const first = periods[0]!;
  const durations = new Set(periods.map((p) => p.months).filter((n) => n !== null));
  const comparison = ["growth", "change", "bps"].includes(def.op);
  if (durations.size > 1 || (!comparison && periods.some((p) => p.end !== first.end))) {
    throw new Error(
      `Inconsistent periods (${periods.map((p) => p.text).join(", ")}). Match dates and durations or use an explicit formula with periodMode "bridge".`,
    );
  }
  if (comparison && (first.end < periods[1]!.end || (def.op === "growth" && first.end === periods[1]!.end))) {
    throw new Error("Use current then prior inputs; growth needs a strictly earlier prior period.");
  }
  return comparison ? first.text : (periods.find((p) => p.months !== null)?.text ?? first.text);
}

// Net credit revenue already includes reversals. Preserve this check through
// intermediate metrics, while allowing a separate gross-before-reversal analysis.
function checkAdjustments(def: Definition, leaves: Set<Source>) {
  if (def.op !== "marginEx" && def.op !== "margin" && !/\b(?:ex\b|excl|without|strip|margin)/i.test(def.label)) return;
  const net = new Set<string>();
  const reversed = new Set<string>();
  for (const source of leaves) {
    if (!/regulatory[\s_-]*credits?/i.test(source.label)) continue;
    const reversal = /revers(?:al|ed|ing)/i.test(source.label);
    (reversal ? reversed : net).add(source.period ?? "");
  }
  for (const period of reversed) {
    if (net.has(period))
      throw new Error(
        "Removing net regulatory credits already removes their reversal. Use marginEx with the net credit fact alone.",
      );
  }
}

function checkGrowthBasis(args: Operand[]) {
  if (!args.every((arg) => arg.kind === "fact")) return;
  const [now, prior] = args.map((arg) => [...arg.leaves][0]!);
  if (!now.concept?.trim() || !prior.concept?.trim()) return;
  const axes = (s: Source) =>
    (s.dimensions ?? "")
      .split(";")
      .map((x) => x.trim())
      .filter(Boolean)
      .sort()
      .join(";");
  if (now.concept !== prior.concept || axes(now) !== axes(prior)) {
    throw new Error(
      "Growth requires the same tagged concept and dimensions. Check the original rows and segment or use a separately explained bridge.",
    );
  }
}

function customExpression(def: Definition) {
  if (!def.expression || !def.unit) throw new Error("A formula needs expression and unit.");
  const expression = def.expression;
  // Tokenize whole numbers, including exponent notation. The typed arithmetic
  // parser below rejects functions, member access and all other non-arithmetic.
  const tokens = expression.match(/[A-Za-z_]\w*|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|\S/g) ?? [];
  let usedLiteral = false;
  for (const [i, token] of tokens.entries()) {
    if (!/^\d/.test(token)) continue;
    const offset = token === "1" && [tokens[i - 1], tokens[i + 1]].some((t) => t === "+" || t === "-");
    const average = tokens[i - 1] === "/" && /^[234]$/.test(token);
    if (usedLiteral || (!offset && !average)) {
      throw new Error(
        `Literal ${token} is not a source. Use a named input and its ref. Percent and bps outputs scale automatically.`,
      );
    }
    usedLiteral = true;
  }
  return { expression, unit: def.unit };
}

function operation(def: Definition, args: Operand[]) {
  if (def.op === "formula") return customExpression(def);
  if (def.expression || def.unit || def.periodMode) throw new Error("Only formula accepts expression, unit or periodMode.");
  const multi = def.op === "add" || def.op === "mean";
  const needed = def.op === "marginEx" ? 3 : 2;
  if (args.length < needed || (!multi && args.length !== needed))
    throw new Error(`${def.op} requires ${multi ? "at least " : ""}${needed} refs.`);
  const units = args.map((arg) => arithmeticUnit(arg.input.unit));
  const first = units[0]!;
  if (units.some((u) => u.baseUnit !== first.baseUnit || u.ratioEvidence !== first.ratioEvidence)) {
    throw new Error(`${def.op} requires compatible units; received ${args.map((arg) => arg.input.unit).join(", ")}.`);
  }
  const unit =
    first.baseUnit !== "ratio"
      ? first.baseUnit
      : first.scale === 0.01
        ? "percent"
        : first.scale === 0.0001
          ? "bps"
          : first.ratioEvidence
            ? "ratio"
            : "number";
  const second = args[1]!.input;
  switch (def.op) {
    case "growth":
      checkGrowthBasis(args);
      if (second.valueBase <= 0) throw new Error("Growth needs a positive baseline. Report the absolute change instead.");
      return { expression: "(current - prior) / prior", unit: "percent" };
    case "bps":
      if (!first.ratioEvidence) throw new Error("bps requires two rates.");
      return { expression: "current - prior", unit: "bps" };
    case "change":
      return { expression: "current - prior", unit };
    case "margin":
      if (second.valueBase <= 0) throw new Error("Margin needs a positive denominator.");
      return { expression: "part / total", unit: "percent" };
    case "marginEx":
      if (second.valueBase <= args[2]!.input.valueBase) throw new Error("Adjusted revenue must be positive.");
      return { expression: "(profit - excluded) / (revenue - excluded)", unit: "percent", order: [0, 2, 1] };
    case "ratio":
      return { expression: "numerator / denominator", unit: "ratio" };
    case "fcf": {
      const label = second.label ?? "";
      if (!/^[A-Z]{3}$/.test(unit) || /unpaid|non[- ]?cash|accru(?:ed|al)|included in liabilities|payable/i.test(label)) {
        throw new Error(
          "FCF needs cash operating flow and cash capital expenditures, excluding noncash or unpaid balances.",
        );
      }
      if (
        second.valueBase < 0 &&
        (args[1]!.kind !== "fact" ||
          !/cap(?:ital )?ex|purchases? of (?:property|equipment)|additions to (?:property|pp&e)|payments? to acquire (?:property|equipment)/i.test(
            label,
          ))
      ) {
        throw new Error("A signed outflow for FCF needs a direct capital expenditure payment fact.");
      }
      return { expression: second.valueBase < 0 ? "ocf + capex" : "ocf - capex", unit };
    }
    case "add":
    case "mean": {
      const sum = args.map((_, i) => `x${i + 1}`).join(" + ");
      return { expression: def.op === "add" ? sum : `(${sum}) / ${args.length}`, unit };
    }
    case "subtract":
      return { expression: "left - right", unit };
  }
}

function compute(def: Definition, args: Operand[]): { record: Metric; operand: Operand } {
  const plan = operation(def, args);
  const period = periodFor(def, args);
  const leaves = new Set(args.flatMap((a) => [...a.leaves]));
  checkAdjustments(def, leaves);
  const terms = "order" in plan && plan.order ? plan.order.map((i) => args[i]!) : args;
  const names = arithmeticNames(plan.expression);
  if (names.length !== terms.length) throw new Error("Provide one ref per distinct variable, in first-use order.");
  const values: Record<string, ArithmeticInput> = {};
  names.forEach((name, i) => {
    if (name in Object.prototype) throw new Error(`Reserved variable ${name}`);
    const { input, kind } = terms[i]!;
    values[name] = { value: input.valueBase, unit: arithmeticUnit(input.unit).baseUnit, kind };
  });
  const result = calculateTyped(plan.expression, values, plan.unit);
  const { value, baseValue } = result.provenance.output;
  const scale = arithmeticUnit(plan.unit).scale;
  const codeSnippet =
    scale === 1 ? plan.expression : scale < 1 ? `(${plan.expression}) * ${1 / scale}` : `(${plan.expression}) / ${scale}`;
  const record: Metric = {
    id: def.id,
    label: def.label,
    codeSnippet,
    unit: plan.unit,
    value,
    period,
    inputs: terms.map(({ input }, i) => ({ ...input, label: `${names[i]} = ${input.label}` })),
  };
  return {
    record,
    operand: {
      kind: "computed",
      leaves,
      input: {
        ref: def.id,
        label: def.label,
        valueBase: baseValue,
        unit: plan.unit,
        period,
        shown: String(value),
      },
    },
  };
}

/** Only the host reads numeric values. Ordered dependencies make cycles and forward references invalid. */
export function computeMetrics(definitions: unknown, sources: Record<string, Source>): Record<string, Metric> {
  if (!Array.isArray(definitions) || definitions.length > 256)
    throw new Error("Expected an ordered array of up to 256 metric definitions.");
  const output: Record<string, Metric> = {};
  const computed = new Map<string, Operand>();
  const errors: string[] = [];
  for (const [i, raw] of definitions.entries()) {
    const parsed = definitionSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(
        `Metric [${i}] ${parsed.error.issues.map((issue) => issue.path.join(".") + " " + issue.message).join(", ")}`,
      );
      continue;
    }
    const def = parsed.data;
    try {
      if (def.id in output || Object.hasOwn(sources, def.id)) throw new Error("Duplicate, shadowed or reserved ID.");
      if (new Set(def.refs).size !== def.refs.length)
        throw new Error("Duplicate input. Reuse a single variable when the same fact occurs twice.");
      const args = def.refs.map((ref) => computed.get(ref) ?? sourceOperand(ref, sources));
      const { record, operand } = compute(def, args);
      computed.set(def.id, operand);
      output[def.id] = record;
    } catch (error) {
      errors.push(`Metric ${def.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return output;
}
