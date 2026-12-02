import { useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/web/shared/ui/button";
import type { PublicReportSummary, PublicResearchList, PublicResearchRead } from "@/src/agents/market/shared/contract";
import {
  fmtDate,
  fmtDateTime,
  FRESHNESS_BADGE,
  initialMarketTargetFromUrl,
  MarketReportHistoryTable,
  MarketVersionBar,
  reportKey,
  ResearchMarkdownBody,
  safeHttps,
  syncMarketTargetInUrl,
  usePublicMarketFeed,
} from "./market-research-common";

export function AppIndustry({ children }: { children?: ReactNode }) {
  const topRef = useRef<HTMLDivElement>(null);
  const [selectedTarget, setSelectedTarget] = useState<{ reportId: string; version: string } | null>(initialMarketTargetFromUrl);
  const [industryFilter, setIndustryFilter] = useState<string>("all");

  const listFeed = usePublicMarketFeed<PublicResearchList>("/api/business/v1/research?type=industry&history=all");
  const allReports = useMemo(() => listFeed?.data?.reports ?? [], [listFeed?.data?.reports]);

  const industries = useMemo(() => {
    const ids = new Set<string>();
    for (const r of allReports) {
      if (r.scope.industryId) ids.add(r.scope.industryId);
    }
    return [...ids].sort();
  }, [allReports]);

  const filteredReports = useMemo(() => {
    if (industryFilter === "all") return allReports;
    return allReports.filter(r => r.scope.industryId === industryFilter);
  }, [allReports, industryFilter]);

  const currentKeySet = useMemo(() => {
    const set = new Set<string>();
    const seen = new Set<string>();
    for (const r of allReports) {
      if (!seen.has(r.reportId)) {
        seen.add(r.reportId);
        set.add(reportKey(r));
      }
    }
    return set;
  }, [allReports]);

  const activeSummary = useMemo(() => {
    if (selectedTarget) {
      const hit = filteredReports.find(r => r.reportId === selectedTarget.reportId && r.version === selectedTarget.version);
      if (hit) return hit;
    }
    return filteredReports[0] ?? null;
  }, [selectedTarget, filteredReports]);

  const activeReportKey = activeSummary ? reportKey(activeSummary) : null;
  const isHistorical = Boolean(activeReportKey && !currentKeySet.has(activeReportKey));

  const detailUrl = activeSummary
    ? `/api/business/v1/research/${encodeURIComponent(activeSummary.reportId)}?version=${encodeURIComponent(activeSummary.version)}`
    : null;
  const detailFeed = usePublicMarketFeed<PublicResearchRead>(detailUrl);
  const fullReport = detailFeed?.data?.report ?? null;

  function selectReport(next: PublicReportSummary | null) {
    if (!next) {
      setSelectedTarget(null);
      syncMarketTargetInUrl(null);
    } else {
      const target = { reportId: next.reportId, version: next.version };
      setSelectedTarget(target);
      syncMarketTargetInUrl(target);
    }
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div ref={topRef} className="val-stage">
      {industries.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="按行业筛选">
          <Button
            type="button"
            size="sm"
            variant={industryFilter === "all" ? "default" : "outline"}
            onClick={() => {
              setIndustryFilter("all");
              setSelectedTarget(null);
              syncMarketTargetInUrl(null);
            }}
          >
            全部行业
          </Button>
          {industries.map(id => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={industryFilter === id ? "default" : "outline"}
              onClick={() => {
                setIndustryFilter(id);
                setSelectedTarget(null);
                syncMarketTargetInUrl(null);
              }}
            >
              {id}
            </Button>
          ))}
        </div>
      )}

      <MarketVersionBar
        label="行业研报"
        reports={filteredReports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        isHistorical={isHistorical}
        onSelect={selectReport}
        onResetCurrent={() => {
          const sameReportLatest = activeSummary
            ? allReports.find(r => r.reportId === activeSummary.reportId && currentKeySet.has(reportKey(r)))
            : null;
          selectReport(sameReportLatest ?? null);
        }}
      />

      {isHistorical && activeSummary && (
        <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="info" role="status">
          <span>
            当前正查看历史行业研报（截至 {fmtDate(activeSummary.asOf)} · 发布 {fmtDateTime(activeSummary.publishedAt)} · {activeSummary.title}）。
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              const sameReportLatest = allReports.find(r => r.reportId === activeSummary.reportId && currentKeySet.has(reportKey(r)));
              selectReport(sameReportLatest ?? null);
            }}
          >
            切换回当前线上版本
          </Button>
        </div>
      )}

      {!listFeed && <p className="text-sm text-muted-foreground" role="status">正在加载行业研报…</p>}
      {listFeed?.failure && <p className="text-sm text-destructive" role="alert">读取行业研报列表失败，请刷新重试。</p>}
      {listFeed?.data && filteredReports.length === 0 && (
        <p className="text-sm text-muted-foreground" role="status">暂无已发布的行业研报</p>
      )}

      {activeSummary && (
        <article className="flex min-w-0 flex-col gap-5 rounded-lg border bg-card p-5">
          <header className="flex flex-col gap-2 border-b pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {activeSummary.scope.industryId && (
                  <span className="val-badge" data-tone="neutral">{activeSummary.scope.industryId}</span>
                )}
                <span>{activeSummary.scope.regions.join(" / ") || "全局"}</span>
                <span>{activeSummary.coverage === "complete" ? "完整覆盖" : "有限样本"}</span>
              </div>
              <span
                className="val-badge"
                data-tone={(FRESHNESS_BADGE[activeSummary.freshnessStatus] ?? { tone: "neutral" as const }).tone}
              >
                {(FRESHNESS_BADGE[activeSummary.freshnessStatus] ?? { label: activeSummary.freshnessStatus }).label}
              </span>
            </div>
            <h2 className="text-lg font-semibold text-foreground">{fullReport?.title ?? activeSummary.title}</h2>
            <p className="max-w-[78ch] text-sm leading-relaxed text-muted-foreground">
              {fullReport?.summary ?? activeSummary.summary}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span>截至 {fmtDate(activeSummary.asOf)}</span>
              <span>发布 {fmtDateTime(activeSummary.publishedAt)}</span>
              <span>版本 <code className="ra-mono">{activeSummary.version.slice(0, 12)}</code></span>
            </div>
          </header>

          {(fullReport?.changes ?? activeSummary.changes).length > 0 && (
            <div className="rounded-md border bg-secondary/40 p-3">
              <div className="text-xs font-semibold text-foreground">本期边际变化</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                {(fullReport?.changes ?? activeSummary.changes).map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}

          {detailUrl && !detailFeed && (
            <p className="text-sm text-muted-foreground" role="status">正在加载研报正文…</p>
          )}
          {detailFeed?.failure && (
            <p className="text-sm text-destructive" role="alert">读取研报正文失败，请刷新重试。</p>
          )}
          {detailFeed?.data && !fullReport && (
            <p className="text-sm text-muted-foreground" role="status">该版本暂不可读（状态：{detailFeed.data.status}）。</p>
          )}

          {fullReport && (
            <>
              <ResearchMarkdownBody markdown={fullReport.bodyMarkdown} />

              {fullReport.sources.length > 0 && (
                <details className="val-disclosure">
                  <summary><span className="val-disclosure-label">引用来源（{fullReport.sources.length} 项）</span></summary>
                  <ul className="val-disclosure-body space-y-1.5 text-xs">
                    {fullReport.sources.map(src => {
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

              <details className="val-disclosure">
                <summary><span className="val-disclosure-label">复核信息</span></summary>
                <div className="val-disclosure-body space-y-1 text-xs text-muted-foreground">
                  <div>复核模式：{fullReport.review.mode === "automatic" ? "自动复核" : "人工复核"} · 复核人：{fullReport.review.reviewer}</div>
                  <div>复核时间：{fmtDateTime(fullReport.review.reviewedAt)} · 结论：{fullReport.review.conclusion === "approved" ? "通过" : "驳回"}</div>
                  <div>说明：{fullReport.review.notes}</div>
                </div>
              </details>
            </>
          )}
        </article>
      )}

      <MarketReportHistoryTable
        caption="历史行业研报"
        reports={filteredReports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        onSelect={selectReport}
      />

      {children && (
        <details className="val-disclosure min-w-0">
          <summary><span className="val-disclosure-label">行业管理</span></summary>
          <div className="val-disclosure-body">{children}</div>
        </details>
      )}
    </div>
  );
}
