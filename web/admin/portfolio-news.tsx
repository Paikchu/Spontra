import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Refresh } from "reicon-react";
import type { PortfolioNewsEvidence, PortfolioNewsItem, PortfolioNewsStatus } from "@/src/agents/user/portfolio-risk/contract";
import { PROFILE_HOST } from "@/src/lib/site";
import { Button } from "@/web/shared/ui/button";
import { adminApi, AdminApiError } from "./admin-api";
import { fmtDateTime, usePolling } from "./admin-utils";

const stateLabels = {
  disabled: "已关闭",
  waiting: "等待检查",
  running: "检查中",
  ok: "监控中",
  partial: "部分完成",
  error: "检查失败",
} satisfies Record<PortfolioNewsStatus["state"], string>;

type Action = "load" | "enable" | "disable" | "run";
const accountRequired = "请使用持仓账户登录查看新闻。";

const verdictLabels = {
  confirmed: "已核实",
  clarified: "已澄清",
  unverified: "待核实",
  unchanged: "没有新进展",
} satisfies Record<PortfolioNewsItem["research"]["verdict"], string>;

const sourceLabels = {
  filing: "监管申报",
  company: "公司公告",
  regulator: "监管公告",
} satisfies Record<PortfolioNewsEvidence["kind"], string>;

function newsUrl(value: string): URL | null {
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

function NewsRow({ item, asOf }: { item: PortfolioNewsItem; asOf: number }) {
  const { research } = item;
  const report = newsUrl(item.sourceUrl);
  const rawSources = Array.isArray(research?.sources) ? research.sources : [];
  const sources = rawSources.flatMap(source => {
    const url = newsUrl(source?.url);
    if (!url || !Object.hasOwn(sourceLabels, source.kind) || typeof source.title !== "string" || !source.title.trim()
        || typeof source.quote !== "string" || source.quote.trim().length < 16 || source.quote.length > 240
        || !(Date.parse(source.publishedAt) <= asOf)) return [];
    return [{ ...source, url }];
  });
  const originalLinks = new Map(sources.map(source => [source.url.href, source]));
  const verified = sources.length > 0 && sources.length === rawSources.length && !!research.watchFor?.trim()
    && (research.verdict === "confirmed" || research.verdict === "clarified");
  const verdict = verified || research?.verdict === "unchanged" ? research.verdict : "unverified";
  const complete = research?.verdict === verdict;
  return (
    <li className="space-y-1.5 border-t border-border pt-3.5 text-[13px] leading-relaxed wrap-anywhere">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="font-semibold text-foreground">{item.ticker}</span>
        <span className="text-xs text-muted-foreground">{verdictLabels[verdict]}{!verified && " · 仅后台记录"}</span>
        <h3 className="min-w-0 flex-1 basis-48 text-sm font-semibold text-foreground">{complete ? item.title : "报道缺少完整核查记录"}</h3>
      </div>
      {complete && <p>{item.summary}</p>}
      {verified && <p><span className="mr-2 font-medium">可能影响</span>{item.impact}</p>}
      {complete && research.watchFor && <p><span className="mr-2 font-medium">接下来关注</span>{research.watchFor}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        {Array.from(originalLinks.values(), source => (
          <SourceLink key={source.url.href} label={sourceLabels[source.kind]} title={source.title} url={source.url} date={source.publishedAt} />
        ))}
        {report && <SourceLink label="报道" title={complete ? item.title : item.ticker} url={report} date={item.publishedAt} />}
      </div>
      {sources.length > 0 && (
        <details>
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">原文摘录</summary>
          {sources.map((source, index) => (
            <figure key={source.url.href + index} className="mt-2 border-l-2 border-border pl-3">
              <figcaption className="font-medium">{source.title}</figcaption>
              <blockquote className="text-muted-foreground">{source.quote}</blockquote>
            </figure>
          ))}
        </details>
      )}
    </li>
  );
}

export function PortfolioNews({ configured, onUnauthorized, standalone = false }: {
  configured: boolean;
  onUnauthorized?: () => void;
  standalone?: boolean;
}) {
  const [status, setStatus] = useState<(PortfolioNewsStatus & { asOf: number }) | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const pending = useRef<AbortController | null>(null);

  const request = useCallback(async (action: Action) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(action);
    setError(null);
    try {
      const data = await adminApi<PortfolioNewsStatus>(action === "run" ? "portfolio/news/run" : "portfolio/news", {
        signal: controller.signal,
        method: action === "run" ? "POST" : action === "load" ? "GET" : "PUT",
        body: action === "enable" || action === "disable" ? JSON.stringify({ enabled: action === "enable" }) : undefined,
      });
      if (!controller.signal.aborted) setStatus({ ...data, asOf: Date.now() });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
        setStatus(null);
        if (err.status === 401) onUnauthorized?.();
      }
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }, [onUnauthorized]);

  useEffect(() => {
    const timer = window.setTimeout(() => void request("load"), 0);
    return () => {
      window.clearTimeout(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [request]);

  const running = status?.state === "running" || busy === "run";
  const warning = status?.state === "partial" || status?.state === "error";
  usePolling(() => void request("load"), running ? 5000 : 120_000, !!status?.enabled && !busy && !error);

  if (!standalone && error instanceof AdminApiError && error.status === 503 && error.message === accountRequired) {
    return (
      <section aria-label="持仓新闻" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">持仓新闻</h2>
          <p className="text-xs text-muted-foreground">请用持仓账户登录，开启监控或查看已核实的动态。</p>
        </div>
        <Button size="sm" variant="outline" asChild>
          <a href={`https://${PROFILE_HOST}/portfolio-news`} target="_blank" rel="noopener noreferrer">
            登录查看持仓新闻 <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </Button>
      </section>
    );
  }

  return (
    <section aria-label="持仓新闻" className={`flex min-w-0 flex-col gap-3.5 rounded-[var(--sp-radius-md)] border border-border bg-card p-5 ${standalone ? "sm:p-6 [&_button]:min-h-10 [&_summary]:py-2 [&_li]:text-sm [&_li]:pt-5 [&_h3]:text-base" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {standalone ? <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em]">持仓新闻</h1> : <h2 className="text-sm font-semibold">持仓新闻</h2>}
          <div role="status" className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
            {status ? (
              <>
                <span className="ra-badge" data-status={error ? "caution" : running ? "running" : warning ? "caution" : status.state === "ok" ? "reviewed" : "unreviewed"}>
                  {error ? "状态待确认" : running ? "检查中" : stateLabels[status.state]}
                </span>
                {status.checkedAt && (
                  <span className="tabular-nums">
                    上次检查 <time dateTime={status.checkedAt}>{fmtDateTime(status.checkedAt, { format: "mdhm" })}</time>
                    {" · "}覆盖 {status.checkedCount}/{status.totalCount} 个标的
                  </span>
                )}
              </>
            ) : !error && "正在读取监控状态…"}
          </div>
        </div>
        {status && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void request(status.enabled ? "disable" : "enable")}
              disabled={!!busy || !!error || (!configured && !status.enabled)}
            >
              {busy === "enable" || busy === "disable" ? "保存中…" : status.enabled ? "暂停监控" : "开启监控"}
            </Button>
            {status.enabled && (
              <Button size="sm" onClick={() => void request("run")} disabled={!!busy || !!error || running || !configured}>
                <Refresh size={14} aria-hidden="true" />
                {running ? "检查中…" : "立即检查"}
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
        <p>每小时检查持仓新闻，对照公司公告、监管文件等原文查证。个人助手只提醒已核实或澄清的新进展。开启后会产生模型和联网查证费用。</p>
        {!configured ? <p>请先配置 SnapTrade Personal 并连接券商。</p> : !error && status?.message && (
          <p role="status" className={warning ? "text-[var(--caution)]" : undefined}>{status.message}</p>
        )}
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-[var(--danger)]">
          {error.message}
          <Button variant="outline" size="sm" onClick={() => void request("load")} disabled={!!busy}>重新读取状态</Button>
        </div>
      )}
      {!!status?.items.length && (
        <ul className="space-y-3" aria-label="近期新闻核查记录">
          {status.items.slice(0, 3).map((item) => <NewsRow key={item.eventKey} item={item} asOf={status.asOf} />)}
        </ul>
      )}
      {status && status.items.length > 3 && (
        <details>
          <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            更多核查记录（{status.items.length - 3}）
          </summary>
          <ul className="mt-3 space-y-3">
            {status.items.slice(3).map((item) => <NewsRow key={item.eventKey} item={item} asOf={status.asOf} />)}
          </ul>
        </details>
      )}
    </section>
  );
}
