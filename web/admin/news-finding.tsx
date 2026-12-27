import { ArrowUpRight } from "reicon-react";
import type { NewsEvidence, NewsFinding } from "@/src/agents/research/news-contract";
import { fmtDateTime } from "./admin-utils";

const verdictLabels = {
  confirmed: "已核实",
  clarified: "已澄清",
  reported: "媒体报道，尚待官方确认",
  unverified: "待核实",
  unchanged: "没有新进展",
} satisfies Record<NewsFinding["research"]["verdict"], string>;

const sourceLabels = {
  filing: "监管申报",
  company: "公司公告",
  regulator: "监管公告",
  media: "媒体报道",
} satisfies Record<NewsEvidence["kind"], string>;

export function newsUrl(value: string): URL | null {
  if (typeof value !== "string" || !value.startsWith("https://") || value.length > 4096 || /[\s\p{Cc}\p{Cf}\\<>]/u.test(value)
      || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname)
      || /\.(localhost|internal|local|test|invalid)$/.test(url.hostname)) return null;
  return url;
}

function SourceLink({ label, url, title, date }: { label: string; url: URL; title: string; date: string }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
      <a
        href={url.href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-w-0 items-center gap-0.5 underline underline-offset-4 hover:text-foreground"
        aria-label={`在新标签页查看${label}《${title}》，来源 ${url.hostname}`}
      >
        {label} · {url.hostname.replace(/^www\./, "")}
        <ArrowUpRight size={13} aria-hidden="true" />
      </a>
      <time dateTime={date} className="tabular-nums">
        {/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : fmtDateTime(date, { fallback: "时间未知" })}
      </time>
    </span>
  );
}

export function NewsFindingView({ item }: { item: NewsFinding }) {
  const { research } = item;
  const report = newsUrl(item.sourceUrl);
  const sources = (research?.sources ?? []).flatMap(source => {
    const url = newsUrl(source?.url);
    if (!url || !Object.hasOwn(sourceLabels, source.kind)) return [];
    return [{ ...source, url }];
  });
  const originalLinks = new Map(sources.map(source => [source.url.href, source]));
  const quotes = sources.filter(source => source.quote?.trim());
  const verdict = research?.verdict ?? "unverified";
  const quiet = verdict === "unchanged" || verdict === "unverified";
  return (
    <article className="space-y-1.5 text-[13px] leading-relaxed wrap-anywhere">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="font-semibold text-foreground">{item.ticker}</span>
        <span className="text-xs text-muted-foreground">{verdictLabels[verdict]}{quiet && " · 不推送"}</span>
        <h3 className="min-w-0 flex-1 basis-48 text-sm font-semibold text-foreground">{item.title}</h3>
      </div>
      <p>{item.summary}</p>
      {item.impact && <p><span className="mr-2 font-medium">可能影响</span>{item.impact}</p>}
      {research?.watchFor && <p><span className="mr-2 font-medium">接下来关注</span>{research.watchFor}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        {Array.from(originalLinks.values(), source => (
          <SourceLink key={source.url.href} label={sourceLabels[source.kind]} title={source.title} url={source.url}
            date={source.publishedAt || (source.url.href === report?.href ? item.publishedAt : "")} />
        ))}
        {report && !originalLinks.has(report.href) && <SourceLink label="原始报道" title={item.title} url={report} date={item.publishedAt} />}
      </div>
      {quotes.length > 0 && (
        <details>
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">原文摘录</summary>
          {quotes.map((source, index) => (
            <figure key={source.url.href + index} className="mt-2 border-l-2 border-border pl-3">
              <figcaption className="font-medium">{source.title}</figcaption>
              <blockquote className="text-muted-foreground">{source.quote}</blockquote>
            </figure>
          ))}
        </details>
      )}
    </article>
  );
}
