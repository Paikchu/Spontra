import type { TocEntry } from "../contract.ts";

export type ReportValidationResult =
  | { ok: true; markdown: string; title: string; summary: string; toc: TocEntry[] }
  | { ok: false; reason: string };

const MIN_CONTENT_CHARS = 300;
const DANGEROUS_HTML_RE = /<\s*(?:script|iframe|object|embed|style|svg|form)\b/i;
const DANGEROUS_EVENT_RE = /\bon[a-z]{2,20}\s*=\s*["']/i;
const DANGEROUS_URI_RE = /\]\(\s*(?:javascript|vbscript|data|file):/i;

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

/** Pure code extraction of report title (#), opening summary prose, and ##/### TOC tree (no LLM calls). */
export function extractMarkdownMeta(markdown: string): {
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
  let sectionIndex = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1 && !seenH1) {
      title = stripInlineMarkdown(h1[1]!);
      seenH1 = true;
      continue;
    }

    const h23 = /^(#{2,3})\s+(.+)$/.exec(trimmed);
    if (h23) {
      const level = h23[1]!.length as 2 | 3;
      const heading = stripInlineMarkdown(h23[2]!);
      if (heading) {
        sectionIndex += 1;
        toc.push({
          index: sectionIndex,
          level,
          title: heading,
          anchor: slugifyHeading(heading, sectionIndex),
        });
      }
      if (summaryParts.join("").length >= 120) {
        // Stop collecting summary after first substantive section body.
        continue;
      }
      continue;
    }

    if (
      summaryParts.join("").length < 240
      && trimmed.length > 0
      && !/^\|/.test(trimmed)
      && !/^[-*]{3,}$/.test(trimmed)
      && !/^#/.test(trimmed)
    ) {
      const plain = stripInlineMarkdown(trimmed);
      if (plain && plain.length >= 6) {
        summaryParts.push(plain);
      }
    }
  }

  const summary = summaryParts.join(" ").slice(0, 260).trim() || title;
  return { title, summary, toc };
}

/** Extracts a specific ##/### section markdown by 1-based `toc.index` for context-budgeted UserAgent reading. */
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

/** Deterministic pre-publish safety & integrity gate (zero extra LLM calls). */
export function validateMarkdownReport(rawMarkdown: string): ReportValidationResult {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { ok: false, reason: "报告正文为空，未执行发布。" };
  }
  if (normalized.length < MIN_CONTENT_CHARS) {
    return { ok: false, reason: `报告内容过短（${normalized.length} 字符，至少需要 ${MIN_CONTENT_CHARS} 字符），未执行发布。` };
  }

  // Reject dangerous raw HTML or scripting URIs.
  if (DANGEROUS_HTML_RE.test(normalized) || DANGEROUS_EVENT_RE.test(normalized)) {
    return { ok: false, reason: "报告中包含禁止的原始 HTML 或脚本标签，已拦截发布。" };
  }
  if (DANGEROUS_URI_RE.test(normalized)) {
    return { ok: false, reason: "报告中包含不安全的链接协议（仅允许 https://），已拦截发布。" };
  }

  // Verify fenced code blocks are balanced.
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

  const meta = extractMarkdownMeta(normalized);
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
