import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft2, ArrowRight2, Refresh } from "reicon-react";
import type {
  ResearchPublicationDetail,
  ResearchPublicationSummary,
  ResearchSkillId,
} from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { ResearchMarkdownReader } from "./research-markdown-reader";
import { ResearchSkillOptions, skillLabels } from "./research-skill-options";

export function ResearchReportsAdmin({
  initialPublicationId,
  onOpenRun,
  onUnauthorized,
  onAuthenticated,
}: {
  initialPublicationId?: string | null;
  onOpenRun?: (runId: string) => void;
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const [skillFilter, setSkillFilter] = useState<"" | ResearchSkillId>("");
  const [tickerFilter, setTickerFilter] = useState("");
  const [list, setList] = useState<ResearchPublicationSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialPublicationId ?? null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(() => (initialPublicationId ? "detail" : "list"));
  const [detail, setDetail] = useState<ResearchPublicationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

  function clearSelection() {
    listRequest.current++;
    detailRequest.current++;
    setList([]);
    setSelectedId(null);
    setDetail(null);
    setLoading(true);
  }

  const loadList = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (skillFilter) qs.set("skill", skillFilter);
      if (tickerFilter.trim()) qs.set("ticker", tickerFilter.trim().toUpperCase());
      qs.set("limit", "60");
      const res = await adminApi<{ publications: ResearchPublicationSummary[] }>(`research/publications?${qs}`);
      if (request !== listRequest.current) return;
      onAuthenticated?.();
      setList(res.publications);
      setSelectedId((prev) => prev ?? res.publications[0]?.publicationId ?? null);
    } catch (err) {
      if (request !== listRequest.current) return;
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [onAuthenticated, onUnauthorized, skillFilter, tickerFilter]);

  const loadDetail = useCallback(async (publicationId: string, version?: number) => {
    const request = ++detailRequest.current;
    try {
      const qs = version ? `?version=${version}` : "";
      const res = await adminApi<ResearchPublicationDetail>(`research/publications/${encodeURIComponent(publicationId)}${qs}`);
      if (request === detailRequest.current) setDetail(res);
    } catch (err) {
      if (request !== detailRequest.current) return;
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [onUnauthorized]);

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void loadList(); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [loadList]);
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    const t = window.setTimeout(() => { if (active) void loadDetail(selectedId); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [selectedId, loadDetail]);

  const showMobileDetail = mobilePane === "detail" && Boolean(selectedId);

  return (
    <div className="flex min-w-0 flex-col gap-4 sm:gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="按类型筛选"
          className="ra-select max-sm:min-w-0 max-sm:flex-1"
          value={skillFilter}
          onChange={(e) => {
            clearSelection();
            setMobilePane("list");
            setSkillFilter(e.target.value as "" | ResearchSkillId);
          }}
        >
          <option value="">全部类型</option>
          <ResearchSkillOptions reportsOnly />
        </select>
        <Input
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
          placeholder="筛选代码…"
          value={tickerFilter}
          onChange={(e) => {
            const ticker = e.target.value.toUpperCase();
            if (ticker !== tickerFilter) {
              clearSelection();
              setMobilePane("list");
            }
            setTickerFilter(ticker);
          }}
        />
        <Button type="button" variant="outline" onClick={() => void loadList()}>
          <Refresh size={14} aria-hidden="true" />
          刷新
        </Button>
      </div>

      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}

      {showMobileDetail && (
        <div className="ra-mobile-back-bar">
          <button
            type="button"
            className="ra-mobile-back-btn"
            onClick={() => setMobilePane("list")}
          >
            <ArrowLeft2 size={16} strokeWidth={1.7} aria-hidden="true" />
            <span>报告列表 ({list.length})</span>
          </button>
          {detail && (
            <span className="ra-mobile-back-meta tabular-nums">
              {detail.ticker} · v{detail.versionNumber}
            </span>
          )}
        </div>
      )}

      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[20rem_minmax(0,1fr)]">
        <aside
          className={`ra-list-pane lg:sticky lg:top-[70px] lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto ${showMobileDetail ? "hidden lg:flex" : "flex"}`}
          data-mobile-hidden={showMobileDetail ? "true" : undefined}
        >
          {loading && !list.length ? (
            <div className="divide-y divide-border" role="status" aria-label="正在加载报告列表">
              {Array.from({ length: 5 }, (_, idx) => (
                <div key={idx} className="space-y-2 p-3.5">
                  <span className="ra-skeleton-block h-3.5 w-24" />
                  <span className="ra-skeleton-block h-3 w-48" />
                </div>
              ))}
            </div>
          ) : !list.length ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">暂无已发布的研究报告</p>
          ) : list.map((item) => (
            <button
              key={item.publicationId}
              type="button"
              className="ra-list-item"
              data-selected={selectedId === item.publicationId}
              onClick={() => {
                setMobilePane("detail");
                if (window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
                if (selectedId === item.publicationId) return;
                detailRequest.current++;
                setDetail(null);
                setSelectedId(item.publicationId);
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-foreground">{item.ticker}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span>{skillLabels[item.skillId].short} · v{item.versionNumber}</span>
                  <ArrowRight2 size={14} className="lg:hidden" aria-hidden="true" />
                </span>
              </div>
              <div className="line-clamp-2 text-[13px] leading-snug text-foreground/90">{item.title}</div>
              <div className="text-xs text-muted-foreground tabular-nums">{fmtDateTime(item.publishedAt)}</div>
            </button>
          ))}
        </aside>

        <section className={`ra-surface ra-surface-mobile-bleed min-w-0 p-4 sm:p-6 ${showMobileDetail ? "block" : "hidden lg:block"}`}>
          {detail ? (
            <ResearchMarkdownReader
              publication={detail}
              onSelectVersion={(v) => void loadDetail(detail.publicationId, v)}
              onOpenRun={onOpenRun}
            />
          ) : (
            <div className="py-16 text-center text-[13px] text-muted-foreground">选择左侧报告阅读正文</div>
          )}
        </section>
      </div>
    </div>
  );
}
