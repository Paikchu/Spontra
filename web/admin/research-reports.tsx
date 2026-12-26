import { useCallback, useEffect, useRef, useState } from "react";
import { Refresh } from "reicon-react";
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="按类型筛选"
          className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          value={skillFilter}
          onChange={(e) => {
            clearSelection();
            setSkillFilter(e.target.value as "" | ResearchSkillId);
          }}
        >
          <option value="">全部类型</option>
          <ResearchSkillOptions />
        </select>
        <Input
          className="w-40"
          placeholder="筛选 Ticker…"
          value={tickerFilter}
          onChange={(e) => {
            const ticker = e.target.value.toUpperCase();
            if (ticker !== tickerFilter) clearSelection();
            setTickerFilter(ticker);
          }}
        />
        <Button type="button" variant="outline" size="sm" onClick={() => void loadList()}>
          <Refresh size={14} aria-hidden="true" />
          刷新
        </Button>
      </div>

      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}

      <div className="grid min-w-0 gap-5 xl:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className="flex max-h-[calc(100vh-14rem)] flex-col gap-2 overflow-y-auto pr-1">
          {loading && !list.length ? (
            <p className="py-6 text-center text-xs text-muted-foreground">正在加载报告列表…</p>
          ) : !list.length ? (
            <p className="py-6 text-center text-xs text-muted-foreground">暂无已发布的 v2 研究报告</p>
          ) : list.map((item) => (
            <button
              key={item.publicationId}
              type="button"
              className={`flex flex-col items-start gap-1 rounded-md border px-3 py-2.5 text-left transition ${
                selectedId === item.publicationId
                  ? "border-primary bg-primary/5"
                  : "border-border bg-card hover:bg-muted/40"
              }`}
              onClick={() => {
                if (selectedId === item.publicationId) return;
                detailRequest.current++;
                setDetail(null);
                setSelectedId(item.publicationId);
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-foreground">{item.ticker}</span>
                <span className="text-[11px] text-muted-foreground">
                  {skillLabels[item.skillId].short} · v{item.versionNumber}
                </span>
              </div>
              <div className="line-clamp-2 text-xs font-medium text-foreground">{item.title}</div>
              <div className="text-[11px] text-muted-foreground">{fmtDateTime(item.publishedAt)}</div>
            </button>
          ))}
        </aside>

        <section className="min-w-0 rounded-lg border border-border bg-card p-6">
          {detail ? (
            <ResearchMarkdownReader
              publication={detail}
              onSelectVersion={(v) => void loadDetail(detail.publicationId, v)}
              onOpenRun={onOpenRun}
            />
          ) : (
            <div className="py-16 text-center text-sm text-muted-foreground">选择左侧报告阅读正文</div>
          )}
        </section>
      </div>
    </div>
  );
}
