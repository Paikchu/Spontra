import { useEffect, useId, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type {
  PublicReportSummary,
  PublicReportVersion,
  PublicResearchRead,
} from "@/src/agents/market/shared/contract";
import "./valuation-stage.css";

const RESEARCH_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export const FRESHNESS_BADGE: Record<string, { label: string; tone: "up" | "down" | "warn" | "neutral" }> = {
  valid: { label: "有效", tone: "up" },
  updating: { label: "更新中", tone: "neutral" },
  review_required: { label: "待复核", tone: "warn" },
  stale: { label: "已过期", tone: "warn" },
  unavailable: { label: "不可用", tone: "down" },
};

export function reportKey(r: Pick<PublicReportSummary, "reportId" | "version">): string {
  return `${r.reportId}::${r.version}`;
}

export function fmtDate(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "—";
}

export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function safeHttps(url: string | null | undefined): string | undefined {
  return url && url.startsWith("https://") ? url : undefined;
}

export function usePublicMarketFeed<T>(url: string | null, refreshKey = 0) {
  const [state, setState] = useState<{ url: string; data?: T; failure?: boolean }>();
  useEffect(() => {
    if (!url) return;
    const ctrl = new AbortController();
    void fetch(url, {
      signal: ctrl.signal,
      credentials: "same-origin",
      cache: refreshKey > 0 ? "no-store" : "default",
    })
      .then(async res => {
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json() as T;
        if (!ctrl.signal.aborted) setState({ url, data });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setState({ url, failure: true });
      });
    return () => ctrl.abort();
  }, [url, refreshKey]);
  return url && state?.url === url ? state : undefined;
}

export function initialMarketTargetFromUrl(): { reportId: string; version: string } | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const reportId = params.get("reportId");
    const version = params.get("version");
    if (reportId && version && RESEARCH_ID_RE.test(reportId) && RESEARCH_ID_RE.test(version)) {
      return { reportId, version };
    }
    return null;
  } catch {
    return null;
  }
}

export function syncMarketTargetInUrl(target: { reportId: string; version: string } | null, push = false) {
  try {
    const url = new URL(window.location.href);
    if (target) {
      url.searchParams.set("reportId", target.reportId);
      url.searchParams.set("version", target.version);
    } else {
      url.searchParams.delete("reportId");
      url.searchParams.delete("version");
    }
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      if (push) window.history.pushState(null, "", next);
      else window.history.replaceState(null, "", next);
    }
  } catch {
    /* ignore history errors */
  }
}

export function useMarketUrlTarget() {
  const [selectedTarget, setSelectedTarget] = useState<{ reportId: string; version: string } | null>(initialMarketTargetFromUrl);
  useEffect(() => {
    const onPopState = () => setSelectedTarget(initialMarketTargetFromUrl());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const updateTarget = (target: { reportId: string; version: string } | null, push = true) => {
    setSelectedTarget(target);
    syncMarketTargetInUrl(target, push);
  };
  return [selectedTarget, updateTarget] as const;
}

function optionText(r: PublicReportSummary, isCurrent: boolean): string {
  const prefix = isCurrent ? "[当前] " : "";
  const scope = r.scope.industryId ? ` · ${r.scope.industryId}` : "";
  const fresh = FRESHNESS_BADGE[r.freshnessStatus]?.label ?? r.freshnessStatus;
  return `${prefix}${fmtDateTime(r.publishedAt)}${scope} · ${r.title} · ${fresh}`;
}

export function MarketVersionBar({
  label,
  reports,
  activeKey,
  currentKeySet,
  isHistorical,
  onSelect,
  onResetCurrent,
}: {
  label: string;
  reports: PublicReportSummary[];
  activeKey: string | null;
  currentKeySet: ReadonlySet<string>;
  isHistorical: boolean;
  onSelect: (report: PublicReportSummary | null) => void;
  onResetCurrent?: () => void;
}) {
  const selectId = useId();
  if (!reports.length) return null;
  const byKey = new Map(reports.map(r => [reportKey(r), r]));
  const selectedKey = activeKey && byKey.has(activeKey) ? activeKey : reportKey(reports[0]!);

  return (
    <div className="val-version-bar" role="region" aria-label={`${label}版本切换`}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="shrink-0 text-xs font-semibold text-muted-foreground">{label}版本</label>
        <div className="min-w-0 max-w-2xl flex-1">
          <Select value={selectedKey} onValueChange={val => onSelect(byKey.get(val) ?? null)}>
            <SelectTrigger id={selectId} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {reports.map(r => {
                const key = reportKey(r);
                return (
                  <SelectItem key={key} value={key}>
                    {optionText(r, currentKeySet.has(key))}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </div>
      {isHistorical && (
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => (onResetCurrent ? onResetCurrent() : onSelect(null))}
        >
          返回当前版本
        </Button>
      )}
    </div>
  );
}

export function MarketReportHistoryTable({
  caption,
  reports,
  activeKey,
  currentKeySet,
  onSelect,
  onOpenReader,
}: {
  caption: string;
  reports: PublicReportSummary[];
  activeKey: string | null;
  currentKeySet: ReadonlySet<string>;
  onSelect: (report: PublicReportSummary) => void;
  onOpenReader?: (report: PublicReportSummary) => void;
}) {
  if (!reports.length) return null;
  return (
    <div className="val-table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <Table className="min-w-[48rem] tabular-nums">
        <TableCaption className="caption-top px-3 py-2 text-left text-sm font-semibold text-foreground">
          {caption}（共 {reports.length} 期）
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">发布时间 / 截止日</TableHead>
            <TableHead scope="col">报告 ID / 范围</TableHead>
            <TableHead scope="col">标题与摘要</TableHead>
            <TableHead scope="col">时效状态</TableHead>
            <TableHead scope="col" className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {reports.map(report => {
            const key = reportKey(report);
            const isViewing = key === activeKey;
            const isCurrent = currentKeySet.has(key);
            const badge = FRESHNESS_BADGE[report.freshnessStatus] ?? { label: report.freshnessStatus, tone: "neutral" as const };
            return (
              <TableRow key={key} data-active={isViewing ? "true" : undefined}>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{fmtDateTime(report.publishedAt)}</span>
                      {isCurrent && <span className="val-badge" data-tone="up">当前线上</span>}
                    </div>
                    <span className="text-xs text-muted-foreground">截至 {fmtDate(report.asOf)}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <code className="ra-mono text-xs font-semibold">{report.reportId}</code>
                    <span className="text-xs text-muted-foreground">
                      {report.scope.industryId ?? (report.scope.regions.join(" / ") || "全局")} · <code className="ra-mono">{report.version.slice(0, 10)}</code>
                    </span>
                  </div>
                </TableCell>
                <TableCell className="max-w-md">
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium text-foreground">{report.title}</span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{report.summary}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <span className="val-badge" data-tone={badge.tone}>{badge.label}</span>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    {isViewing ? (
                      <span className="val-badge" data-tone="neutral">查看中</span>
                    ) : (
                      <Button type="button" size="sm" variant="outline" onClick={() => onSelect(report)}>
                        查看
                      </Button>
                    )}
                    {onOpenReader && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => onOpenReader(report)}>
                        全文
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function safeMarkdownUrl(url: string): string {
  return /^https:\/\//i.test(url) ? url : "";
}

const markdownComponents: Components = {
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  h2: ({ children }) => <h2 className="mt-5 mb-2 border-t pt-4 text-base font-semibold text-foreground first:mt-0 first:border-t-0 first:pt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-4 mb-1.5 text-sm font-semibold text-foreground">{children}</h3>,
  p: ({ children }) => <p className="my-2 text-sm leading-relaxed text-foreground">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-foreground">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-foreground">{children}</ol>,
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children, style }) => <TableHead style={style}>{children}</TableHead>,
  td: ({ children, style }) => <TableCell className="whitespace-normal" style={style}>{children}</TableCell>,
  table: ({ children }) => (
    <div className="my-3 min-w-0 overflow-x-auto" role="region" aria-label="研报表格" tabIndex={0}>
      <Table>{children}</Table>
    </div>
  ),
};

export function ResearchMarkdownBody({ markdown }: { markdown: string }) {
  return (
    <article className="min-w-0 max-w-[78ch]">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={markdownComponents} urlTransform={safeMarkdownUrl}>
        {markdown}
      </Markdown>
    </article>
  );
}

export function ResearchReportDialog({
  target,
  onClose,
}: {
  target: { reportId: string; version: string; title?: string } | null;
  onClose: () => void;
}) {
  const url = target
    ? `/api/business/v1/research/${encodeURIComponent(target.reportId)}?version=${encodeURIComponent(target.version)}`
    : null;
  const feed = usePublicMarketFeed<PublicResearchRead>(url);
  const report: PublicReportVersion | null = feed?.data?.report ?? null;

  return (
    <Dialog open={Boolean(target)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{report?.title ?? target?.title ?? "研报全文"}</DialogTitle>
          <DialogDescription>
            {report
              ? `截至 ${fmtDate(report.asOf)} · 发布 ${fmtDateTime(report.publishedAt)} · 版本 ${report.version.slice(0, 12)}`
              : target
                ? `${target.reportId} · ${target.version.slice(0, 12)}`
                : ""}
          </DialogDescription>
        </DialogHeader>

        {!feed && <p className="text-sm text-muted-foreground" role="status">正在加载研报正文…</p>}
        {feed?.failure && <p className="text-sm text-destructive" role="alert">读取研报正文失败，请关闭重试。</p>}
        {feed?.data && !report && (
          <p className="text-sm text-muted-foreground" role="status">当前版本不可用（状态：{feed.data.status}）。</p>
        )}

        {report && (
          <div className="flex min-w-0 flex-col gap-4">
            <p className="text-sm leading-relaxed text-muted-foreground">{report.summary}</p>
            {report.changes.length > 0 && (
              <div className="rounded-md border bg-secondary/40 p-3">
                <div className="text-xs font-semibold text-foreground">本期边际变化</div>
                <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                  {report.changes.map((c, idx) => <li key={idx}>{c}</li>)}
                </ul>
              </div>
            )}
            <div className="border-t pt-2">
              <ResearchMarkdownBody markdown={report.bodyMarkdown} />
            </div>
            {report.sources.length > 0 && (
              <details className="val-disclosure">
                <summary><span className="val-disclosure-label">引用来源（{report.sources.length} 项）</span></summary>
                <ul className="val-disclosure-body space-y-1.5 text-xs">
                  {report.sources.map(src => {
                    const href = safeHttps(src.uri);
                    return (
                      <li key={src.id} className="flex flex-wrap items-baseline gap-2">
                        <code className="ra-mono text-muted-foreground">{src.id}</code>
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer" className="underline">{src.title}</a>
                        ) : (
                          <span>{src.title}</span>
                        )}
                        <span className="text-muted-foreground">· {src.locator}</span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
