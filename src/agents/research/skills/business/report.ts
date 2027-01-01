import { createLinkedSourceMatcher } from "./citations.ts";
import { BUSINESS_SKILL_MD } from "../../prompts-source.ts";
import { extractMarkdownMeta, extractMarkdownSection } from "../../reports/validate.ts";
import type { ResearchSkillConfig } from "../../contract.ts";
import { researchWebLimits, type ResearchSkillDefinition } from "../types.ts";

// Keep existing custom report layouts compatible. This decision never grants or removes tools.
export function usesBuiltInBusinessReport(skill: ResearchSkillConfig): boolean {
  return skill.skillId === "business" && (skill.instructionsMd ?? "").trim() === BUSINESS_SKILL_MD;
}

const SECTIONS = [
  "产品与客户",
  "供应链与赚钱方式",
  "竞争与护城河",
  "增长方向与外部冲击",
  "估值假设与验证信号",
  "参考资料",
];

/** Check the built-in reading structure and evidence trail, not the truth of an investment thesis. */
export const businessReportIssue: NonNullable<ResearchSkillDefinition["reportIssue"]> = (
  markdown,
  skill,
  web,
  canResearch,
) => {
  // A model can accidentally append the code that wrote the draft to its own output.
  if (
    /^\s*await\s+(?:[\w$]+\.)?writeFile\(\s*["']\/workspace\/out\/report\.md["']/m.test(markdown) ||
    /^\s*(?:const|let|var)\s+[^\n=]+\s*=\s*await\s+import\(\s*["']codemode:/m.test(markdown)
  ) {
    return "请删除误写进业务报告的工作区脚本和工具调用，只保留给读者的正文。";
  }
  // Older runs and administrators who wrote their own instructions have a different report contract.
  if (!usesBuiltInBusinessReport(skill)) return null;
  const { toc } = extractMarkdownMeta(markdown);
  const issues: string[] = [];
  if (!/^# [^\n]+\n+\s*[^#\s]/.test(markdown.trim())) {
    issues.push("在一级标题下先用一段话讲清谁为何付款、公司优势和最大威胁");
  }
  const missing: string[] = [];
  let references = "";
  for (const title of SECTIONS) {
    const heading = toc.find((h) => h.level === 2 && h.title.includes(title));
    const section = heading && extractMarkdownSection(markdown, heading.index);
    if (title === "参考资料") references = section?.content ?? "";
    if (!section || !section.content.replace(/^#{2,3}\s+.*$/gm, "").trim()) {
      missing.push(title);
    } else if (title === SECTIONS[0] && !/^###\s+\S/m.test(section.content)) {
      issues.push("在产品与客户章按主要产品设置三级标题，分别解释用途、原理和付费场景");
    }
  }
  if (missing.length) issues.push(`缺少二级标题或正文（${missing.join("、")}）`);

  // Only a successful web_fetch supplies a page. Search snippets never count.
  const rawPages = Array.isArray(web.pages)
    ? web.pages
    : Object.values((web as unknown as { fetched?: Record<string, { id: string; url: string; finalUrl?: string; title: string; text: string }> }).fetched ?? {});
  const pages = rawPages.map((p) => ({
    id: p.id,
    title: p.title,
    text: p.text,
    url: p.finalUrl || p.url,
    ...(p.finalUrl && p.finalUrl !== p.url ? { finalUrl: p.url } : {}),
  }));
  const matchSources = createLinkedSourceMatcher(pages);
  const pageIds = new Set(markdown.split("\n").flatMap((line) => matchSources(line)?.map((s) => s.id) ?? []));
  const cited = pages.filter((page) => pageIds.has(page.id));
  const limitation = references
    .split("资料局限")[1]
    ?.split(/[。！？]/)[0]
    ?.replace(/\[.*?\]\(.*?\)/g, "");
  if (!cited.length && !limitation?.match(/\p{L}{2}/u)) {
    issues.push(
      "请用原始网址引用已读取的产品或外部资料，若没有可用网页正文，在参考资料章写明“资料局限”、原因和受影响的判断",
    );
  }
  // Seek a second perspective once, without making source counts a publication condition.
  const limits = researchWebLimits(skill);
  if (
    canResearch &&
    web.used.searches < limits.maxSearches &&
    web.used.webReads < limits.maxWebReads &&
    new Set(cited.map((page) => new URL(page.url).hostname)).size < 2
  ) {
    issues.push("尝试补读产品原文及客户、对手或独立第三方的证据，检验核心优势。若已尝试未果，交代局限即可");
  }
  return issues.length ? issues.join("。") : null;
};
