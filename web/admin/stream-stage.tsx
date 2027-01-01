import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft2, ArrowRight2, Play, Refresh } from "reicon-react";
import type { ResearchPublicationDetail, ResearchRunRecord } from "@/src/agents/research/contract";
import type { PublicSecFiling } from "@/src/foundation/sec-filings/filings-contract";
import { Button } from "@/web/shared/ui/button";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { ResearchMarkdownReader } from "./research-markdown-reader";
import { EarningsHighlights, EarningsSignal } from "./earnings-card";

type Notice = {
  id: string; form: string; filedAt: string; acceptedAt?: string; eventDate: string; title?: string;
  edgarUrl: string; analysisStatus?: "pending" | "unavailable" | "ready"; financial?: boolean;
  summary?: { headline: string; analystView: string };
};
type StreamEntry = Pick<PublicSecFiling, "accessionNumber" | "form" | "filingDate" | "reportDate" | "acceptedAt" |
  "publicationId" | "publicationTitle" | "reportVersion" | "overallSignal" | "highlights" | "description" | "edgarUrl"> &
  Partial<Pick<PublicSecFiling, "analysisRun">> & { notice?: Notice };

export function AppStream({
  ticker,
  refreshKey = 0,
  onOpenRun,
  onUnauthorized,
}: {
  ticker: string;
  refreshKey?: number;
  onOpenRun?: (runId: string) => void;
  onUnauthorized?: () => void;
}) {
  const [filings, setFilings] = useState<StreamEntry[]>([]);
  const [selectedAccession, setSelectedAccession] = useState<string | null>(null);
  const [publication, setPublication] = useState<ResearchPublicationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingPub, setLoadingPub] = useState(false);
  const [running, setRunning] = useState(false);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("detail");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const listRequest = useRef<AbortController | null>(null);
  const articleRequest = useRef<AbortController | null>(null);

  const loadFilings = useCallback(async () => {
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setLoading(true);
    setError("");
    try {
      const base = "/api/business/v1/companies/" + encodeURIComponent(ticker);
      const options = { cache: "no-store", signal: request.signal } as const;
      const [res, events] = await Promise.all([
        fetch(base + "/filings", options),
        fetch(base + "/events", options).then(async r => r.ok ? await r.json() as { events?: { events?: Notice[] } } : null)
          .catch(() => null),
      ]);
      if (!res.ok) throw new Error(`读取申报列表失败（HTTP ${res.status}）`);
      const body = (await res.json()) as { filings?: { filings?: PublicSecFiling[] } | null };
      const entries = new Map<string, StreamEntry>((body.filings?.filings ?? []).map(f => [f.accessionNumber, f]));
      for (const n of events?.events?.events ?? []) {
        const prior = entries.get(n.id);
        if (!n.analysisStatus || prior?.publicationId) continue;
        entries.set(n.id, {
          accessionNumber: n.id, form: n.form, filingDate: n.filedAt, reportDate: n.eventDate, acceptedAt: n.acceptedAt,
          description: n.summary?.headline ?? n.title ?? "等待核实原文", reportVersion: null, edgarUrl: n.edgarUrl, notice: n,
        });
      }
      const list = [...entries.values()].sort((a,b) => b.filingDate.localeCompare(a.filingDate)
        || (b.acceptedAt ?? "").localeCompare(a.acceptedAt ?? "") || b.accessionNumber.localeCompare(a.accessionNumber));
      if (request.signal.aborted) return;
      setFilings(list);
      setSelectedAccession((prev) => {
        if (prev && list.some((f) => f.accessionNumber === prev)) return prev;
        return list[0]?.accessionNumber ?? null;
      });
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [ticker]);

  const loadPublication = useCallback(async (pubId: string | null, version?: number) => {
    articleRequest.current?.abort();
    if (!pubId) { setPublication(null); setLoadingPub(false); return; }
    const request = new AbortController();
    articleRequest.current = request;
    setLoadingPub(true);
    try {
      const qs = version ? `?version=${version}` : "";
      const res = await fetch(`/api/business/v2/research/${encodeURIComponent(pubId)}${qs}`, { cache: "no-store", signal: request.signal });
      const detail = res.ok ? (await res.json()) as ResearchPublicationDetail : null;
      if (!request.signal.aborted) setPublication(detail);
    } catch {
      if (!request.signal.aborted) setPublication(null);
    } finally {
      if (!request.signal.aborted) setLoadingPub(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void loadFilings(); }, 0);
    return () => { active = false; window.clearTimeout(t); listRequest.current?.abort(); };
  }, [loadFilings, refreshKey]);

  const selectedFiling = filings.find((f) => f.accessionNumber === selectedAccession) ?? null;

  useEffect(() => {
    let active = true;
    const pubId = selectedFiling?.publicationId ?? null;
    const t = window.setTimeout(() => { if (active) void loadPublication(pubId); }, 0);
    return () => { active = false; window.clearTimeout(t); articleRequest.current?.abort(); };
  }, [selectedFiling?.publicationId, loadPublication]);

  async function handleRerun(accessionNumber: string) {
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const res = await adminApi<{ run: ResearchRunRecord; reused?: boolean }>("research/runs", {
        method: "POST",
        body: JSON.stringify({ skillId: "earnings", ticker, accessionNumber }),
      });
      setNotice(res.reused ? `该申报已有研究任务进行中：${res.run.runId}` : `已启动财报分析任务：${res.run.runId}`);
    } catch (err) {
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  // A background score can arrive after the article. A refresh may fill its card,
  // but must never attach the current card to a past version in the reader.
  const article = publication && publication.ticker === ticker && publication.accessionNumber === selectedFiling?.accessionNumber
    ? publication : null;
  const refreshedCard = article?.isCurrent && article.publicationId === selectedFiling?.publicationId
    && selectedFiling.reportVersion === `v${article.versionNumber}`
    && selectedFiling.highlights?.length && selectedFiling.overallSignal !== undefined
    ? { overallSignal: selectedFiling.overallSignal, highlights: selectedFiling.highlights } : undefined;
  const showMobileDetail = mobilePane === "detail" && Boolean(selectedFiling);

  return (
    <div className="flex min-w-0 flex-col gap-3.5 sm:gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">SEC 申报、公告解读和财报分析。</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void loadFilings()}>
          <Refresh size={14} aria-hidden="true" />
          刷新
        </Button>
      </div>
      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {notice && <p className="ra-notice" role="status">{notice}</p>}

      {showMobileDetail && selectedFiling && (
        <div className="ra-mobile-back-bar">
          <button
            type="button"
            className="ra-mobile-back-btn"
            onClick={() => setMobilePane("list")}
          >
            <ArrowLeft2 size={16} strokeWidth={1.7} aria-hidden="true" />
            <span>全部申报 ({filings.length})</span>
          </button>
          <span className="ra-mobile-back-meta tabular-nums">
            {selectedFiling.form} · {selectedFiling.filingDate}
          </span>
        </div>
      )}

      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[20rem_minmax(0,1fr)]">
        <aside
          className={`ra-list-pane lg:sticky lg:top-[70px] lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto ${showMobileDetail ? "hidden lg:flex" : "flex"}`}
          data-mobile-hidden={showMobileDetail ? "true" : undefined}
        >
          {loading && !filings.length ? (
            <div className="divide-y divide-border" role="status" aria-label="正在加载 SEC 申报">
              {Array.from({ length: 5 }, (_, idx) => (
                <div key={idx} className="space-y-2 p-3.5">
                  <span className="ra-skeleton-block h-3.5 w-20" />
                  <span className="ra-skeleton-block h-3 w-48" />
                </div>
              ))}
            </div>
          ) : !filings.length ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">暂无 SEC 申报记录</p>
          ) : filings.map((f) => (
            <button
              key={f.accessionNumber}
              type="button"
              className="ra-list-item"
              data-selected={selectedAccession === f.accessionNumber}
              onClick={() => {
                setSelectedAccession(f.accessionNumber);
                setMobilePane("detail");
                if (window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  {f.form}
                  <EarningsSignal signal={f.overallSignal} />
                </span>
                <span className="flex items-center gap-1.5">
                  <span className={`ra-badge ${f.publicationId || f.notice?.summary ? "" : "opacity-65"}`} data-status={f.publicationId || f.notice?.summary ? "reviewed" : ""}>
                    {f.publicationId ? `已分析 ${f.reportVersion ?? ""}` : f.notice?.summary ? "已解读" : f.notice?.analysisStatus === "pending" ? "分析中" : "未分析"}
                  </span>
                  <ArrowRight2 size={14} className="text-muted-foreground lg:hidden" aria-hidden="true" />
                </span>
              </div>
              <div className="line-clamp-2 text-[13px] leading-snug text-foreground/90">{f.publicationTitle || f.notice?.summary?.headline || (f.description && /[一-龥]/.test(f.description) ? f.description : "等待核实原文")}</div>
              <EarningsHighlights points={f.highlights} compact />
              <div className="text-xs text-muted-foreground tabular-nums">披露 {f.filingDate} · 报告期 {f.reportDate || "--"}</div>
            </button>
          ))}
        </aside>

        <section className={`ra-surface ra-surface-mobile-bleed min-w-0 p-4 sm:p-6 ${showMobileDetail ? "block" : "hidden lg:block"}`}>
          {!selectedFiling ? (
            <p className="py-14 text-center text-[13px] text-muted-foreground">请选择左侧申报查看详情</p>
          ) : loadingPub ? (
            <div className="space-y-3 py-4" role="status" aria-label="正在加载报告正文">
              <span className="ra-skeleton-block h-5 w-60" />
              <span className="ra-skeleton-block h-3.5 w-full max-w-xl" />
              <span className="ra-skeleton-block h-3.5 w-4/5 max-w-lg" />
            </div>
          ) : selectedFiling.notice ? (
            <article className="flex flex-col gap-4">
              <h3 className="text-lg font-semibold">{selectedFiling.description}</h3>
              <p className="text-xs text-muted-foreground">{selectedFiling.form} · {selectedFiling.filingDate} · {selectedFiling.accessionNumber}</p>
              <p className="whitespace-pre-wrap text-sm leading-7">{selectedFiling.notice.summary?.analystView ??
                (selectedFiling.notice.analysisStatus === "pending" ? "正在分析这份申报。" : "暂时无法提供解读。")}</p>
              <a href={selectedFiling.edgarUrl} target="_blank" rel="noopener noreferrer" className="text-sm underline">查看 SEC 原文</a>
            </article>
          ) : article ? (
            <div className="flex flex-col gap-4">
              <div className="flex justify-end">
                <Button type="button" size="sm" variant="outline" disabled={running} onClick={() => void handleRerun(selectedFiling.accessionNumber)}>
                  <Play size={14} aria-hidden="true" />
                  重新生成财报分析
                </Button>
              </div>
              <ResearchMarkdownReader
                publication={refreshedCard && !article.reportCard ? { ...article, reportCard: refreshedCard } : article}
                onSelectVersion={(v) => void loadPublication(article.publicationId, v)}
                onOpenRun={onOpenRun}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3.5 py-16 text-center">
              <h3 className="text-base font-semibold">{selectedFiling.form} · {selectedFiling.accessionNumber}</h3>
              <p className="max-w-md text-[13px] leading-relaxed text-muted-foreground">
                该申报尚未生成中文财报分析报告。披露日 {selectedFiling.filingDate}（报告期 {selectedFiling.reportDate || "--"}）。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button type="button" size="sm" disabled={running} onClick={() => void handleRerun(selectedFiling.accessionNumber)}>
                  <Play size={14} aria-hidden="true" />
                  {running ? "启动中…" : "立即运行财报分析"}
                </Button>
                {selectedFiling.edgarUrl && /^https:\/\//i.test(selectedFiling.edgarUrl) && (
                  <Button type="button" size="sm" variant="outline" asChild>
                    <a href={selectedFiling.edgarUrl} target="_blank" rel="noopener noreferrer">
                      查看 SEC 原文
                    </a>
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">最后检查：{fmtDateTime(selectedFiling.analysisRun?.updatedAt)}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
