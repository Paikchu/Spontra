import { useEffect, useMemo, useState } from "react";
import type { Root } from "hast";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUpRight, Check, Copy, Download } from "reicon-react";
import type { ResearchPublicationDetail } from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { fmtDateTime } from "./admin-utils";
import { skillLabels } from "./research-skill-options";
import { EarningsHighlights, EarningsSignal } from "./earnings-card";

function safeExternalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  return "";
}

// Use the published order so identical or formatted product headings keep distinct anchors.
function businessHeadingAnchors({ toc, bodyMarkdown }: ResearchPublicationDetail) {
  return () => (tree: Root) => {
    let index = 0;
    for (const node of tree.children) {
      const entry = toc[index];
      if (!entry) break;
      // The publisher indexes only ## / ### headings, not Markdown underlined headings.
      const start = node.position?.start.offset;
      if (start === undefined || bodyMarkdown[start] !== "#") continue;
      if (node.type === "element" && node.tagName === `h${entry.level}`) {
        node.properties.id = entry.anchor;
        index += 1;
      }
    }
  };
}

export function ResearchMarkdownReader({
  publication,
  onSelectVersion,
  onOpenRun,
  compact = false,
}: {
  publication: ResearchPublicationDetail;
  onSelectVersion?: (versionNumber: number) => void;
  onOpenRun?: (runId: string) => void;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [activeAnchor, setActiveAnchor] = useState<string>(() => publication.toc[0]?.anchor ?? "");

  const headingSlugByText = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of publication.toc) {
      map.set(entry.title.trim(), entry.anchor);
    }
    return map;
  }, [publication.toc]);

  useEffect(() => {
    if (compact || !publication.toc.length || typeof IntersectionObserver === "undefined") return;
    const anchors = publication.toc.map((entry) => entry.anchor);
    const elements = anchors
      .map((anchor) => document.getElementById(anchor))
      .filter((el): el is HTMLElement => Boolean(el));
    if (!elements.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActiveAnchor(visible[0].target.id);
      },
      { rootMargin: "-72px 0px -65% 0px", threshold: 0 },
    );
    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [compact, publication.publicationId, publication.versionNumber, publication.toc]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(publication.bodyMarkdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  function handleDownload() {
    const blob = new Blob([publication.bodyMarkdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${publication.ticker}-${publication.skillId}-v${publication.versionNumber}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const isBusiness = publication.skillId === "business";
  const skillLabel = skillLabels[publication.skillId].name;

  return (
    <article className="flex min-w-0 flex-col gap-6 [overflow-wrap:anywhere]">
      <header className="flex flex-col gap-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <h2 className="text-[18px] leading-snug font-semibold tracking-[-0.02em] text-foreground [text-wrap:balance] sm:text-[19px]">
              {publication.title}
            </h2>
            {publication.skillId !== "valuation" && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">{publication.ticker}</span>
                <span aria-hidden="true">·</span>
                <span>{skillLabel}</span>
                <EarningsSignal signal={publication.reportCard?.overallSignal} />
                {publication.skillId === "earnings" && publication.accessionNumber && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{publication.accessionNumber}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>v{publication.versionNumber}</span>
                <span aria-hidden="true">·</span>
                <span>数据截至 {publication.dataAsOf}</span>
                <span aria-hidden="true">·</span>
                <span>发布于 {fmtDateTime(publication.publishedAt)}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onSelectVersion && publication.availableVersions.length > 1 && (
              <select
                aria-label="选择报告版本"
                className="ra-select"
                data-size="sm"
                value={publication.versionNumber}
                onChange={(e) => onSelectVersion(Number(e.target.value))}
              >
                {publication.availableVersions.map((v) => (
                  <option key={v.publicationId} value={v.versionNumber}>
                    {publication.skillId === "valuation" ? (
                      <>{v.isCurrent ? "最新 · " : ""}{fmtDateTime(v.publishedAt)}</>
                    ) : (
                      <>v{v.versionNumber}{v.isCurrent ? "（当前）" : ""} · {fmtDateTime(v.publishedAt)}</>
                    )}
                  </option>
                ))}
              </select>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => void handleCopy()}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copied ? "已复制" : "复制"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleDownload}>
              <Download size={14} aria-hidden="true" />
              下载 .md
            </Button>
            {onOpenRun && (
              <Button type="button" size="sm" variant="ghost" onClick={() => onOpenRun(publication.runId)}>
                <ArrowUpRight size={14} aria-hidden="true" />
                研究任务
              </Button>
            )}
          </div>
        </div>
        <EarningsHighlights points={publication.reportCard?.highlights} />
      </header>

      {!compact && publication.toc.length > 0 && (
        <div className="sticky top-[calc(var(--ra-header-height)+env(safe-area-inset-top,0px))] z-10 -mx-4 border-b border-border/70 bg-card/95 px-4 py-2 backdrop-blur-xs sm:mx-0 sm:border-b-0 sm:px-0 xl:hidden">
          <select
            aria-label="跳转到章节"
            className="ra-select w-full min-w-0"
            value=""
            onChange={(event) => {
              const target = document.getElementById(event.currentTarget.value);
              target?.scrollIntoView({ behavior: "smooth" });
            }}
          >
            <option value="" disabled>跳转到章节…</option>
            {publication.toc.map((entry) => (
              <option key={entry.anchor} value={entry.anchor}>
                {entry.level === 3 ? "　· " : ""}{entry.title}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className={compact ? "flex min-w-0 flex-col gap-4" : "grid min-w-0 gap-8 xl:grid-cols-[minmax(0,1fr)_14.5rem]"}>
        <div className="min-w-0 max-w-[68ch] space-y-4 text-[15px] leading-[1.78] text-foreground [&_h2]:scroll-mt-28 [&_h3]:scroll-mt-28 xl:[&_h2]:scroll-mt-20 xl:[&_h3]:scroll-mt-20">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={isBusiness ? [businessHeadingAnchors(publication)] : undefined}
            skipHtml
            urlTransform={(url) => safeExternalUrl(url)}
            components={{
              h1: () => null,
              h2: ({ children, id: anchor }) => {
                const text = String(children ?? "").trim();
                const id = isBusiness ? anchor : headingSlugByText.get(text);
                return (
                  <h2 id={id} className="mt-8 border-b border-border pb-2 text-[17px] leading-snug font-semibold tracking-[-0.015em] text-foreground first:mt-0">
                    {children}
                  </h2>
                );
              },
              h3: ({ children, id: anchor }) => {
                const text = String(children ?? "").trim();
                const id = isBusiness ? anchor : headingSlugByText.get(text);
                return (
                  <h3 id={id} className="mt-6 text-[15px] leading-snug font-semibold text-foreground">
                    {children}
                  </h3>
                );
              },
              p: ({ children }) => <p className="leading-[1.78] text-foreground/95 [text-wrap:pretty]">{children}</p>,
              ul: ({ children }) => <ul className="list-disc space-y-2 pl-5">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal space-y-2 pl-5">{children}</ol>,
              li: ({ children }) => <li className="leading-[1.75] [text-wrap:pretty]">{children}</li>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-2 border-primary/55 bg-muted/45 py-2.5 pl-4 pr-3.5 text-[14px] leading-relaxed text-[var(--ink-soft)]">
                  {children}
                </blockquote>
              ),
              table: ({ children }) => (
                <div className="my-5 w-full overflow-x-auto rounded-[var(--sp-radius-sm)] border border-border">
                  <table className={`w-full border-collapse text-[13px] tabular-nums [&_td]:min-w-28 [&_th]:min-w-28 [&_td]:max-w-[25rem] [&_th]:max-w-[25rem] ${isBusiness ? "max-sm:[&_td]:px-2 max-sm:[&_th]:px-2" : "min-w-[30rem]"}`}>{children}</table>
                </div>
              ),
              thead: ({ children }) => <thead className="bg-muted/65 text-left text-xs font-medium text-muted-foreground">{children}</thead>,
              th: ({ children }) => <th className="border-b border-border px-3 py-2 font-medium">{children}</th>,
              td: ({ children }) => <td className="border-b border-border/60 px-3 py-2 align-top">{children}</td>,
              code: ({ children, className }) => {
                const isBlock = Boolean(className?.includes("language-"));
                return isBlock ? (
                  <code className="block overflow-x-auto rounded-[var(--sp-radius-sm)] bg-muted/70 p-3.5 font-mono text-xs leading-6">{children}</code>
                ) : (
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">{children}</code>
                );
              },
              a: ({ href, children }) => {
                if (!href || !/^https:\/\//i.test(href)) {
                  return <span>{children}</span>;
                }
                return (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline underline-offset-3 hover:opacity-80"
                  >
                    {children}
                  </a>
                );
              },
              hr: () => <hr className="my-7 border-border" />,
            }}
          >
            {publication.bodyMarkdown}
          </ReactMarkdown>

          {publication.aiDisclaimer && (
            <footer role="note" className="mt-8 border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
              {publication.aiDisclaimer}
            </footer>
          )}
        </div>

        {!compact && publication.toc.length > 0 && (
          <aside className="hidden xl:block">
            <div className="sticky top-[70px] flex flex-col gap-2.5 border-l border-border pl-4">
              <div className="text-xs font-medium text-muted-foreground">章节目录</div>
              <nav aria-label="报告章节目录" className="flex max-h-[calc(100dvh-9rem)] flex-col gap-1 overflow-y-auto pr-1">
                {publication.toc.map((entry) => {
                  const isActive = activeAnchor === entry.anchor;
                  return (
                    <a
                      key={entry.anchor}
                      href={`#${entry.anchor}`}
                      title={entry.title}
                      onClick={() => setActiveAnchor(entry.anchor)}
                      className={`-ml-[17px] truncate border-l-2 py-1 text-xs leading-snug transition-colors duration-150 ${
                        entry.level === 3 ? "pl-6" : "pl-4"
                      } ${
                        isActive
                          ? "border-primary font-medium text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {entry.title}
                    </a>
                  );
                })}
              </nav>
            </div>
          </aside>
        )}
      </div>
    </article>
  );
}
