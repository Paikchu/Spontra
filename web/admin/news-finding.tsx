import { ArrowUpRight } from "reicon-react";
import type { NewsEvidence, NewsFinding } from "@/src/agents/research/news-contract";
import type { PortfolioNewsImpact, PortfolioNewsItem } from "@/src/agents/user/portfolio-risk/contract";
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

function FindingEvidence({ item, sharedReport }: { item: NewsFinding; sharedReport?: URL }) {
  const { research } = item;
  const report = newsUrl(item.sourceUrl);
  const sources = (research?.sources ?? []).flatMap(source => {
    const url = newsUrl(source?.url);
    if (!url || !Object.hasOwn(sourceLabels, source.kind)) return [];
    return [{ ...source, url }];
  });
  const originalLinks = new Map(sources.map(source => [source.url.href, source]));
  const quotes = sources.filter(source => source.quote?.trim());
  const includeReport = report && !sharedReport && !originalLinks.has(report.href);
  return (
    <>
      {(originalLinks.size > 0 || includeReport) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {Array.from(originalLinks.values(), source => (
            <SourceLink key={source.url.href} label={sourceLabels[source.kind]} title={source.title} url={source.url}
              date={source.publishedAt || (source.url.href === report?.href ? item.publishedAt : "")} />
          ))}
          {includeReport && <SourceLink label="原始报道" title={item.title} url={report} date={item.publishedAt} />}
        </div>
      )}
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
    </>
  );
}

function FindingDetails({ item, grouped, sharedReport, sharedSummary, commonEvidence }: {
  item: PortfolioNewsImpact;
  grouped: boolean;
  sharedReport?: URL;
  sharedSummary: boolean;
  commonEvidence?: boolean;
}) {
  const verdict = item.research?.verdict ?? "unverified";
  const quiet = verdict === "unchanged" || verdict === "unverified";
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="font-semibold text-foreground">{item.ticker}</span>
        {!commonEvidence && <span className="text-xs text-muted-foreground">{item.eventEvidence && "事件核查 · "}{verdictLabels[verdict]}{quiet && " · 不推送"}</span>}
        {!grouped && <h3 className="min-w-0 flex-1 basis-48 text-sm font-semibold text-foreground">{item.title}</h3>}
      </div>
      {!sharedSummary && <p>{item.summary}</p>}
      {item.impact && <p><span className="mr-2 font-medium">可能影响</span>{item.impact}</p>}
      {item.research?.watchFor && <p><span className="mr-2 font-medium">接下来关注</span>{item.research.watchFor}</p>}
      {!commonEvidence && <FindingEvidence item={item} sharedReport={sharedReport} />}
    </>
  );
}

export function NewsFindingView({ item }: { item: PortfolioNewsItem }) {
  const companies = new Map<string, PortfolioNewsImpact>([[item.ticker, item]]);
  for (const other of item.related ?? []) {
    if (!companies.has(other.ticker)) companies.set(other.ticker, other);
  }
  const findings = [...companies.values()];
  const grouped = findings.length > 1;
  const sharedSummary = grouped && findings.every(other => other.summary === item.summary);
  const sharedReport = grouped && findings.every(other => other.sourceUrl === item.sourceUrl)
    ? newsUrl(item.sourceUrl) ?? undefined : undefined;
  const commonEvidence = !!sharedReport && sharedSummary && findings.every(finding =>
    finding.research.verdict === item.research.verdict &&
    JSON.stringify(finding.research.sources) === JSON.stringify(item.research.sources));
  return (
    <article className="space-y-1.5 text-[13px] leading-relaxed wrap-anywhere">
      {item.developmentAt && (
        <p className="text-xs text-muted-foreground">
          进展披露时间 · <time dateTime={item.developmentAt}>
            {item.developmentAt.length === 10 ? item.developmentAt : fmtDateTime(item.developmentAt)}
          </time>
        </p>
      )}
      {item.change && !item.summary.includes(item.change) && <p><strong>本次变化</strong>　{item.change}</p>}
      {grouped && (
        <>
          <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
          {commonEvidence && <p className="text-xs text-muted-foreground">事件核查 · {verdictLabels[item.research.verdict]}</p>}
          {sharedSummary && <p>{item.summary}</p>}
          {commonEvidence && <FindingEvidence item={item} sharedReport={sharedReport} />}
          {sharedReport && (
            <div className="text-xs text-muted-foreground">
              <SourceLink label="原始报道" title={item.title} url={sharedReport} date={item.publishedAt} />
            </div>
          )}
        </>
      )}
      {grouped ? (
        <div className="divide-y divide-border">
          {findings.map(finding => (
            <section key={finding.ticker} aria-label={`${finding.ticker} 影响分析`} className="space-y-1.5 py-3 last:pb-0">
              <FindingDetails item={finding} grouped sharedReport={sharedReport} sharedSummary={sharedSummary} commonEvidence={commonEvidence} />
            </section>
          ))}
        </div>
      ) : <FindingDetails item={item} grouped={false} sharedSummary={false} />}
    </article>
  );
}
