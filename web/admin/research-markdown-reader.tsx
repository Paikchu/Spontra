import { useMemo, useState } from "react";
import type { Root } from "hast";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUpRight, Check, Copy, Download } from "reicon-react";
import type { ResearchPublicationDetail } from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { fmtDateTime } from "./admin-utils";
import { skillLabels } from "./research-skill-options";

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

  const headingSlugByText = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of publication.toc) {
      map.set(entry.title.trim(), entry.anchor);
    }
    return map;
  }, [publication.toc]);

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
    <article className="flex min-w-0 flex-col gap-5">
      <header className="flex flex-col gap-3 border-b border-border pb-4">
        {publication.skillId !== "valuation" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="ra-badge" data-status="reviewed">{skillLabel}</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
              {publication.ticker}
            </code>
            {publication.skillId === "earnings" && publication.accessionNumber && (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                {publication.accessionNumber}
              </code>
            )}
            <span className="text-xs text-muted-foreground">
              v{publication.versionNumber} · 数据截至 {publication.dataAsOf} · 发布于 {fmtDateTime(publication.publishedAt)}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">{publication.title}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {onSelectVersion && publication.availableVersions.length > 1 && (
              <select
                aria-label="选择报告版本"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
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
              {copied ? "已复制" : "复制 Markdown"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleDownload}>
              <Download size={14} aria-hidden="true" />
              下载 .md
            </Button>
            {onOpenRun && (
              <Button type="button" size="sm" variant="ghost" onClick={() => onOpenRun(publication.runId)}>
                <ArrowUpRight size={14} aria-hidden="true" />
                查看研究任务
              </Button>
            )}
          </div>
        </div>

        <div
          role="note"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          {publication.aiDisclaimer}
        </div>
      </header>

      {isBusiness && !compact && publication.toc.length > 0 && (
        <div className="sticky top-0 z-10 -my-2 bg-card py-2 xl:hidden">
          <select
            aria-label="跳转到业务章节"
            className="h-10 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm text-foreground"
            value=""
            onChange={(event) => document.getElementById(event.currentTarget.value)?.scrollIntoView()}
          >
            <option value="" disabled>跳转到章节</option>
            {publication.toc.map((entry) => (
              <option key={entry.anchor} value={entry.anchor}>
                {entry.level === 3 ? "　· " : ""}{entry.title}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className={compact ? "flex min-w-0 flex-col gap-4" : "grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_15rem]"}>
        <div className={`min-w-0 space-y-4 text-[15px] leading-7 text-foreground ${isBusiness ? "[&_h2]:scroll-mt-16 [&_h3]:scroll-mt-16" : ""}`}>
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
                  <h2 id={id} className="mt-7 border-b border-border/60 pb-1.5 text-lg font-semibold tracking-tight text-foreground">
                    {children}
                  </h2>
                );
              },
              h3: ({ children, id: anchor }) => {
                const text = String(children ?? "").trim();
                const id = isBusiness ? anchor : headingSlugByText.get(text);
                return (
                  <h3 id={id} className="mt-5 text-base font-semibold text-foreground">
                    {children}
                  </h3>
                );
              },
              p: ({ children }) => <p className="leading-7 text-foreground/95">{children}</p>,
              ul: ({ children }) => <ul className="list-disc space-y-1.5 pl-6">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal space-y-1.5 pl-6">{children}</ol>,
              li: ({ children }) => <li className="leading-7">{children}</li>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-2 border-primary/50 bg-muted/40 py-2 pl-4 pr-3 text-sm text-muted-foreground">
                  {children}
                </blockquote>
              ),
              table: ({ children }) => (
                <div className="my-4 w-full overflow-x-auto rounded-md border border-border">
                  <table className={`w-full border-collapse text-sm tabular-nums ${isBusiness ? "[overflow-wrap:anywhere] max-sm:[&_td]:px-2 max-sm:[&_th]:px-2" : "min-w-[32rem]"}`}>{children}</table>
                </div>
              ),
              thead: ({ children }) => <thead className="bg-muted/60 text-left text-xs font-medium text-muted-foreground">{children}</thead>,
              th: ({ children }) => <th className="border-b border-border px-3 py-2 font-semibold">{children}</th>,
              td: ({ children }) => <td className="border-b border-border/60 px-3 py-2 align-top">{children}</td>,
              code: ({ children, className }) => {
                const isBlock = Boolean(className?.includes("language-"));
                return isBlock ? (
                  <code className="block overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-6">{children}</code>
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
                    className="text-primary underline underline-offset-2 hover:opacity-80"
                  >
                    {children}
                  </a>
                );
              },
              hr: () => <hr className="my-6 border-border" />,
            }}
          >
            {publication.bodyMarkdown}
          </ReactMarkdown>
        </div>

        {!compact && publication.toc.length > 0 && (
          <aside className="hidden xl:block">
            <div className="sticky top-6 flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-3">
              <div className="text-xs font-semibold text-muted-foreground">章节目录</div>
              <nav aria-label="报告章节目录" className={`flex flex-col gap-1 ${isBusiness ? "max-h-[calc(100dvh-7rem)] overflow-y-auto [&>a]:shrink-0" : ""}`}>
                {publication.toc.map((entry) => (
                  <a
                    key={entry.anchor}
                    href={`#${entry.anchor}`}
                    title={isBusiness ? entry.title : undefined}
                    className={
                      entry.level === 3
                        ? "truncate pl-3 text-xs text-muted-foreground hover:text-foreground"
                        : "truncate text-xs font-medium text-foreground/85 hover:text-foreground"
                    }
                  >
                    {entry.title}
                  </a>
                ))}
              </nav>
            </div>
          </aside>
        )}
      </div>
    </article>
  );
}
