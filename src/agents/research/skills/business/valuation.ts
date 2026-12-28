import { strictBusinessLinesSchema, type BusinessLine } from "./classifier.ts";
import { createLinkedSourceMatcher } from "./citations.ts";
import { z } from "zod";
import { sha256 } from "../../../../lib/sha256.ts";
import { extractMarkdownMeta, extractMarkdownSection } from "../../reports/validate.ts";
import type { SourceDocument } from "./evidence.ts";

const variables = ["销量", "定价", "留存", "利润率", "再投资", "超额回报期限"] as const;
const confidence = ["高", "中", "低"] as const;
const field = z.string().trim().min(2).max(1000);
const sourceList = z
  .array(z.object({ id: z.string().min(1), url: z.string().url().startsWith("https://").optional() }))
  .max(12);
const driverSchema = z
  .object({
    hypothesis: field,
    variable: z.enum(variables),
    mechanism: field,
    evidence: field,
    counterEvidence: field,
    confidence: z.enum(confidence),
    indicator: field,
    reviewAt: field,
    upside: field,
    downside: field,
    sources: sourceList,
    counterSources: sourceList.optional(),
  })
  .strict()
  .refine((d) => d.upside !== d.downside && (d.sources.length > 0 || d.confidence === "低"));
export const valuationDriversSchema = z
  .object({
    schemaVersion: z.literal("business-drivers.v1"),
    ticker: z.string().min(1),
    dataAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reportSha256: z.string().regex(/^[a-f0-9]{64}$/),
    businessLines: strictBusinessLinesSchema.optional(),
    drivers: z.array(driverSchema).min(2).max(4),
  })
  .strict()
  .refine((x) => new Set(x.drivers.map((d) => d.hypothesis)).size === x.drivers.length);
export type ValuationDrivers = z.infer<typeof valuationDriversSchema>;

export const valuationGuide = `## 估值资料交接
报告只写 Markdown。系统会从最终版自动生成估值假设文件。严格把「## 估值假设与验证信号」写成 2–4 个独立的三级标题，每项遵循以下格式，各行写具体内容，不用表格，不写 JSON。
### 一句可证伪的业务假设
- 变量：从 ${variables.join("、")} 选一个原词
- 传导：业务条件如何影响这个变量
- 依据：一条已披露的具体事实，紧跟【已读来源 ID】或 [资料名](原始网址)，本行必须单独标注
- 反证：反向事实及来源，或明确尚缺哪项证据
- 信心：只写高、中或低
- 指标：可观察的指标和去哪里查
- 复核：明确下一次核查时间或事件
- 上调：什么结果支持提高这个变量
- 下调：什么结果要求降低这个变量
每条仅绑定一项主要变量。同一驱动不重复加总。依据仅用已读网页或已提供材料的准确链接，内部资料可写材料名和来源 ID。无可定位依据时写“待核实”并给低信心。严禁虚构数值、自动报价或编造出处。`;

const labels = ["变量", "传导", "依据", "反证", "信心", "指标", "复核", "上调", "下调"] as const;
function fields(text: string) {
  const values = new Map<string, string>();
  const lines = text.split("\n");
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) return { values, issue: "请移除代码围栏。" };
    const m = line
      .trim()
      .replace(/\*\*/g, "")
      .match(/^(?:[-*+]\s*)?([^：:]{2})\s*[:：]\s*(.*)$/);
    if (m) {
      const key = m[1]!;
      if (values.has(key)) return { values, issue: `字段「${key}」重复。` };
      values.set(key, m[2]!.trim());
    } else if (/^\s+\S/.test(line) && values.size) {
      // A continuation would join a different, possibly unreviewed line to a verified source.
      return { values, issue: "每个字段及其引文须在同一行，请合并缩进的续行。" };
    }
  }
  return { values };
}

export type DriverResult = { ok: true; value: ValuationDrivers } | { ok: false; issue: string };
export async function extractValuationDrivers(
  markdown: string,
  ticker: string,
  dataAsOf: string,
  docs: SourceDocument[],
  businessLines?: BusinessLine[],
): Promise<DriverResult> {
  const body = markdown.replace(/\r\n/g, "\n").trim();
  const { toc } = extractMarkdownMeta(body);
  const chapters = toc.filter((t) => t.level === 2 && t.title.includes("估值假设与验证信号"));
  if (chapters.length !== 1) return { ok: false, issue: "请保留一个且仅一个估值假设与验证信号二级章节。" };
  const section = chapters[0];
  const headings = [];
  if (section)
    for (const h of toc.slice(section.index)) {
      if (h.level === 2) break;
      headings.push(h);
    }
  if (headings.length < 2 || headings.length > 4)
    return { ok: false, issue: "估值假设与验证信号章需按指定格式写 2–4 个三级标题，各列九个字段。" };
  const matchSources = createLinkedSourceMatcher(docs);
  const results = headings.map(heading => {
    const block = extractMarkdownSection(body, heading.index);
    const { values: f, issue } = fields(block?.content ?? "");
    const missing = labels.filter((k) => !f.has(k));
    const problem = (detail: string) => `估值假设「${heading.title}」${detail}`;
    if (issue) return problem(issue);
    if (missing.length) return problem("缺少字段：" + missing.join("、"));
    const evidence = f.get("依据")!;
    const sources = matchSources(evidence);
    const counterSources = matchSources(f.get("反证")!);
    if (!sources || !counterSources) return problem("依据或反证含有未定位的链接，请核对已读网址或删除不支持的引用。");
    if (sources.length > 12 || counterSources.length > 12)
      return problem("同一网址对应过多摘录，请在依据和反证行分别写出实际引用的来源 ID，保留链接但不要只写网址。");
    const strength = f.get("信心")?.match(/^[高中低]/)?.[0];
    if (!sources.length && !(strength === "低" && evidence.includes("待核实"))) {
      return problem("请在依据中引用已读资料原始链接或 ID。无可用依据则写待核实并降为低信心。");
    }
    const item = driverSchema.safeParse({
      hypothesis: heading.title,
      variable: f.get("变量")?.replace(/[。\s]+$/, ""),
      mechanism: f.get("传导"),
      evidence,
      counterEvidence: f.get("反证"),
      confidence: strength,
      indicator: f.get("指标"),
      reviewAt: f.get("复核"),
      upside: f.get("上调"),
      downside: f.get("下调"),
      sources,
      counterSources,
    });
    if (!item.success)
      return problem("需一个合法变量、信心和不同的上调与下调条件。检查字段 " + item.error.issues[0]?.path.join("."));
    return item.data;
  });
  const issues = results.filter(item => typeof item === "string");
  if (issues.length) return { ok: false, issue: issues.join("\n") };
  const drivers = results.filter(item => typeof item !== "string");
  const parsed = valuationDriversSchema.safeParse({
    schemaVersion: "business-drivers.v1",
    ticker,
    dataAsOf,
    reportSha256: await sha256(body),
    ...(businessLines?.length ? { businessLines } : {}),
    drivers,
  });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issue: "估值假设重复或元数据无效。" };
}
