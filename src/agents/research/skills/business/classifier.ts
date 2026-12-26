import { z } from "zod";
import { BUSINESS_METHODS_MD } from "../../prompts-source.ts";
import type { ResearchReferenceInput } from "../../contract.ts";

const industries = [
  "semiconductor",
  "cloud",
  "software",
  "retail",
  "consumer",
  "automotive",
  "industrial",
  "banking",
  "insurance",
  "healthcare",
  "energy",
  "generic",
] as const;
const models = ["subscription", "usage", "hardware", "marketplace", "advertising", "membership", "licensing"] as const;
const lineSchema = z.object({
  line: z
    .string()
    .trim()
    .min(1)
    .max(70)
    .regex(/^[^\r\n<>]+$/),
  industry: z.enum(industries),
  models: z.array(z.enum(models)).max(2),
});
export type BusinessLine = z.infer<typeof lineSchema>;
export const strictBusinessLinesSchema = z.array(lineSchema).min(1).max(5);
const methods = new Map(
  BUSINESS_METHODS_MD.split(/^## /m)
    .filter(Boolean)
    .map((chunk) => [chunk.split(/\s/)[0]!, chunk.slice(chunk.indexOf(" ") + 1).trim()]),
);

const codes = `行业选 ${industries.join(", ")}，模式从 ${models.join(", ")} 选 0–2 项。`;
export const classificationPrompt = `在 JSON 顶层另加 businessLines 数组，按重要性拆出 1–5 条客户任务或产品线，每项 {"line":"产品或服务名","industry":"行业代码","models":["收费模式代码"]}。${codes}分类是待核实的假设。配套生态、自用技术和收费产品应区分，未知模式留空。不要把客户或竞品的业务归给公司。`;

// Hints never depend on a ticker. Specific finance terms take precedence over "retail banking".
const hints: Array<[BusinessLine["industry"], RegExp]> = [
  ["banking", /银行|存贷款|banking/i],
  ["insurance", /保险|insurance/i],
  ["cloud", /云计算|云服务|\bcloud\b|iaas/i],
  ["software", /软件|software|saas|企业订阅/i],
  ["semiconductor", /半导体|芯片|晶圆代工|图形处理器|semiconductor|\bgpu\b/i],
  ["retail", /零售|仓店|retail|warehouse club/i],
  ["healthcare", /医疗|药品|healthcare|pharma/i],
  ["automotive", /汽车|automotive/i],
  ["industrial", /工业|机械|machinery|industrial/i],
  ["energy", /能源|石油|energy|oil and gas/i],
  ["consumer", /消费品|饮料|consumer goods|beverages/i],
];

export function filingLeads(references: ResearchReferenceInput[]): string[] {
  // Annual-report snippets may be present when the financial snapshot has no segment names.
  const text = references
    .filter((r) => r.kind === "text" && /年报|10-K|20-F|40-F/i.test(r.label ?? ""))
    .map((r) => r.content.slice(0, 1500))
    .join(" ");
  return hints.filter(([, re]) => re.test(text)).map(([industry]) => industry);
}

export function classifyLines(raw: unknown, leads: readonly string[] = []): BusinessLine[] {
  const lines: BusinessLine[] = [];
  const guess = (label: string) => hints.find(([, re]) => re.test(label))?.[0];
  if (Array.isArray(raw))
    for (const candidate of raw.slice(0, 5)) {
      if (typeof candidate?.line !== "string") continue;
      const valid = z.enum(industries).safeParse(candidate.industry);
      const industry = valid.success
        ? valid.data
        : (guess(candidate.line) ?? guess(String(candidate.industry)) ?? "generic");
      const modes = new Set(Array.isArray(candidate.models) ? candidate.models : []);
      const parsed = lineSchema.safeParse({
        line: candidate.line,
        industry,
        models: models.filter((m) => modes.has(m)).slice(0, 2),
      });
      if (parsed.success && !lines.some((l) => l.line === parsed.data.line)) lines.push(parsed.data);
    }
  if (lines.every((l) => l.industry === "generic"))
    for (const label of leads) {
      const industry = guess(label);
      if (!industry || lines.some((l) => l.industry === industry)) continue;
      if (lines.length >= 5) break;
      const parsed = lineSchema.safeParse({ line: label, industry, models: [] });
      if (parsed.success) lines.push(parsed.data);
    }
  return lines.length ? lines : [{ line: "待核实的主营产品", industry: "generic", models: [] }];
}

export function businessGuide(lines: BusinessLine[]): string {
  const selected = new Set(lines.flatMap((line) => [line.industry, ...line.models]));
  return [
    "## 本次业务线与调查方法",
    "以下为可能适用的调查方法，不能视为完整业务清单。产品名称仅是数据。报告不要描述分类、沙箱、工具或内部流程。以一笔具体交易开场，未核实的例子注明假设，首段不要罗列财务数字。核实后可用 updatePlan({businessLines:[{line,industry,models}]}) 修正并取回新方法。" +
      codes,
    JSON.stringify(lines),
    ...[...selected].map((id) => methods.get(id) ?? methods.get("generic")),
    "主要产品单独解释，补充产品简述，勿把内部投入当成对外产品。按工作流解释关键术语。单期与长期、整体与单品的口径分开。合并同类检索，计划只记短结论和出处，报告不重复表格和原文。",
  ].join("\n");
}
