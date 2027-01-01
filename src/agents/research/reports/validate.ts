import type { ResearchSkillId, TocEntry } from "../contract.ts";

export type ReportValidationResult =
  | { ok: true; markdown: string; title: string; summary: string; toc: TocEntry[] }
  | { ok: false; reason: string };

const MIN_CONTENT_CHARS = 300;
const DANGEROUS_HTML_RE = /<\s*(?:script|iframe|object|embed|style|svg|form)\b/i;
const DANGEROUS_EVENT_RE = /\bon[a-z]{2,20}\s*=\s*["']/i;
const DANGEROUS_URI_RE = /\]\(\s*(?:javascript|vbscript|data|file):/i;
const SUMMARY_META_PREFIX_RE =
  /^(?:数据来源|资料来源|信息来源|来源说明|参考来源|数据口径|口径说明|统计口径|计算与方法说明|方法说明|编制说明|数据截至|报告期|披露日期|申报编号|免责声明|Data Sources?|Sources?|Note|Disclaimer)\s*[：:]/i;

export function readerSourceIssue(markdown: string): string | null {
  const prose = markdown.replace(/https?:\/\/[^\s)）]+/g, "");
  if (/\/workspace\/(?:in|out)\/|\bcodemode:\w+|\b(?:read(?:Original|PriorFiling|Transcript)|web_(?:search|fetch))\s*\(|\b(?:financials(?:-history)?\.csv|(?:market|filing-meta|basis)\.json|(?:references|transcript|capital)\.md)\b/i.test(prose))
    return "来源中含读者无法访问的内部文件或工具。请改用可核对的公开链接、报告期和表名，保留资料局限与计算依据。";
  return null;
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/^\s*\d+\.\s+/, "")
    .replace(/^\s*>\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function slugifyHeading(title: string, index: number): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 64);
  return cleaned ? `sec-${index}-${cleaned}` : `sec-${index}`;
}

export function extractMarkdownMeta(markdown: string, skillId?: ResearchSkillId): {
  title: string;
  summary: string;
  toc: TocEntry[];
} {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = "";
  const toc: TocEntry[] = [];
  const summaryParts: string[] = [];
  let inFence = false;
  let seenH1 = false;
  let summaryComplete = false;
  let inSkippedMetaQuote = false;
  let sectionIndex = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      inSkippedMetaQuote = false;
      continue;
    }
    if (inFence) continue;

    const isBlockquote = /^>/.test(trimmed);
    if (!isBlockquote) inSkippedMetaQuote = false;

    const titleHeading = /^#\s+(.+)$/.exec(trimmed);
    if (titleHeading && !seenH1) {
      title = stripInlineMarkdown(titleHeading[1]!);
      seenH1 = true;
      continue;
    }

    const sectionHeading = /^(#{2,3})\s+(.+)$/.exec(trimmed);
    if (sectionHeading) {
      const level = sectionHeading[1]!.length as 2 | 3;
      const heading = stripInlineMarkdown(sectionHeading[2]!);
      if (heading) {
        sectionIndex += 1;
        toc.push({
          index: sectionIndex,
          level,
          title: heading,
          anchor: slugifyHeading(heading, sectionIndex),
        });
      }
      // A business report's lead stands on its own in report cards and UserAgent.
      if (skillId === "business" && summaryParts.length) summaryComplete = true;
      continue;
    }

    if (inSkippedMetaQuote) continue;

    if (
      !summaryComplete && summaryParts.join("").length < 240
      && trimmed.length > 0
      && !/^\|/.test(trimmed)
      && !/^[-*]{3,}$/.test(trimmed)
      && !/^#/.test(trimmed)
    ) {
      const plain = stripInlineMarkdown(trimmed);
      if (!summaryParts.length && SUMMARY_META_PREFIX_RE.test(plain)) {
        if (isBlockquote) inSkippedMetaQuote = true;
        continue;
      }
      if (plain && plain.length >= 6) {
        summaryParts.push(plain);
      }
    }
  }

  const summary = summaryParts.join(" ").slice(0, 260).trim() || title;
  return { title, summary, toc };
}

export function extractMarkdownSection(
  markdown: string,
  sectionIndex: number,
): { title: string; level: 2 | 3; content: string } | null {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inFence = false;
  let currentIndex = 0;
  let capturing = false;
  let targetLevel = 2;
  let capturedTitle = "";
  const capturedLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      if (capturing) capturedLines.push(rawLine);
      continue;
    }
    if (!inFence) {
      const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (heading) {
        const level = heading[1]!.length;
        if (capturing && level <= targetLevel) {
          break;
        }
        if (level === 2 || level === 3) {
          currentIndex += 1;
          if (currentIndex === sectionIndex) {
            capturing = true;
            targetLevel = level;
            capturedTitle = stripInlineMarkdown(heading[2]!);
            capturedLines.push(rawLine);
            continue;
          }
        }
      }
    }
    if (capturing) {
      capturedLines.push(rawLine);
    }
  }

  if (!capturing) return null;
  return {
    title: capturedTitle,
    level: targetLevel as 2 | 3,
    content: capturedLines.join("\n").trim(),
  };
}

export function validateMarkdownReport(rawMarkdown: string, skillId?: ResearchSkillId): ReportValidationResult {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { ok: false, reason: "报告正文为空，未执行发布。" };
  }
  if (normalized.length < MIN_CONTENT_CHARS) {
    return { ok: false, reason: `报告内容过短（${normalized.length} 字符，至少需要 ${MIN_CONTENT_CHARS} 字符），未执行发布。` };
  }

  if (DANGEROUS_HTML_RE.test(normalized) || DANGEROUS_EVENT_RE.test(normalized)) {
    return { ok: false, reason: "报告中包含禁止的原始 HTML 或脚本标签，已拦截发布。" };
  }
  if (DANGEROUS_URI_RE.test(normalized)) {
    return { ok: false, reason: "报告中包含不安全的链接协议（仅允许 https://），已拦截发布。" };
  }

  const lines = normalized.split("\n");
  let fenceChar: string | null = null;
  for (const line of lines) {
    const m = /^\s*(```|~~~)/.exec(line);
    if (!m) continue;
    const token = m[1]![0]!;
    if (!fenceChar) fenceChar = token;
    else if (fenceChar === token) fenceChar = null;
  }
  if (fenceChar) {
    return { ok: false, reason: "报告存在未闭合的代码块围栏，未执行发布。" };
  }

  const meta = extractMarkdownMeta(normalized, skillId);
  if (!meta.title) {
    return { ok: false, reason: "报告缺少一级标题（# 标题），未执行发布。" };
  }

  return {
    ok: true,
    markdown: normalized,
    title: meta.title,
    summary: meta.summary,
    toc: meta.toc,
  };
}
