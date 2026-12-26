import { useCallback, useEffect, useState } from "react";
import { Play, Refresh } from "reicon-react";
import type { ResearchPublicationDetail, ResearchRunRecord } from "@/src/agents/research/contract";
import type { PublicSecFiling } from "@/src/foundation/sec-filings/filings-contract";
import { Button } from "@/web/shared/ui/button";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { ResearchMarkdownReader } from "./research-markdown-reader";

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
  const [filings, setFilings] = useState<PublicSecFiling[]>([]);
  const [selectedAccession, setSelectedAccession] = useState<string | null>(null);
  const [publication, setPublication] = useState<ResearchPublicationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingPub, setLoadingPub] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadFilings = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/business/v1/companies/${encodeURIComponent(ticker)}/filings`, { cache: "no-store" });
      if (!res.ok) throw new Error(`读取申报列表失败（HTTP ${res.status}）`);
      const body = (await res.json()) as { filings?: { filings?: PublicSecFiling[] } | null };
      const list = body.filings?.filings ?? [];
      setFilings(list);
      setSelectedAccession((prev) => {
        if (prev && list.some((f) => f.accessionNumber === prev)) return prev;
        return list.find((f) => f.publicationId)?.accessionNumber ?? list[0]?.accessionNumber ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [ticker]);

  const loadPublication = useCallback(async (pubId: string | null, version?: number) => {
    if (!pubId) { setPublication(null); return; }
    setLoadingPub(true);
    try {
      const qs = version ? `?version=${version}` : "";
      const res = await fetch(`/api/business/v2/research/${encodeURIComponent(pubId)}${qs}`, { cache: "no-store" });
      if (!res.ok) { setPublication(null); return; }
      setPublication((await res.json()) as ResearchPublicationDetail);
    } catch {
      setPublication(null);
    } finally {
      setLoadingPub(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void loadFilings(); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [loadFilings, refreshKey]);

  const selectedFiling = filings.find((f) => f.accessionNumber === selectedAccession) ?? null;

  useEffect(() => {
    let active = true;
    const pubId = selectedFiling?.publicationId ?? null;
    const t = window.setTimeout(() => { if (active) void loadPublication(pubId); }, 0);
    return () => { active = false; window.clearTimeout(t); };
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">SEC 申报列表与 v2 中文 Markdown 财报分析报告。</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void loadFilings()}>
          <Refresh size={14} aria-hidden="true" />
          刷新
        </Button>
      </div>
      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {notice && <p className="ra-notice" role="status">{notice}</p>}

      <div className="grid min-w-0 gap-5 xl:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className="flex max-h-[calc(100vh-14rem)] flex-col gap-2 overflow-y-auto pr-1">
          {loading && !filings.length ? (
            <p className="py-6 text-center text-xs text-muted-foreground">正在加载 SEC 申报…</p>
          ) : !filings.length ? (
            <p className="py-6 text-center text-xs text-muted-foreground">暂无 SEC 申报记录</p>
          ) : filings.map((f) => (
            <button
              key={f.accessionNumber}
              type="button"
              className={`flex flex-col items-start gap-1 rounded-md border px-3 py-2.5 text-left transition ${
                selectedAccession === f.accessionNumber ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/40"
              }`}
              onClick={() => setSelectedAccession(f.accessionNumber)}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-foreground">{f.form}</span>
                <span className={`ra-badge ${f.publicationId ? "" : "opacity-60"}`} data-status={f.publicationId ? "reviewed" : ""}>
                  {f.publicationId ? `已分析 ${f.reportVersion ?? ""}` : "未分析"}
                </span>
              </div>
              <div className="line-clamp-2 text-xs text-foreground">{f.publicationTitle || f.description || f.form}</div>
              <div className="text-[11px] text-muted-foreground">披露 {f.filingDate} · 报告期 {f.reportDate || "--"}</div>
            </button>
          ))}
        </aside>

        <section className="min-w-0 rounded-lg border border-border bg-card p-6">
          {!selectedFiling ? (
            <p className="py-12 text-center text-sm text-muted-foreground">请选择左侧申报查看详情</p>
          ) : loadingPub ? (
            <p className="py-12 text-center text-sm text-muted-foreground">正在加载报告正文…</p>
          ) : publication ? (
            <div className="flex flex-col gap-4">
              <div className="flex justify-end">
                <Button type="button" size="sm" variant="outline" disabled={running} onClick={() => void handleRerun(selectedFiling.accessionNumber)}>
                  <Play size={14} aria-hidden="true" />
                  重新生成财报分析
                </Button>
              </div>
              <ResearchMarkdownReader
                publication={publication}
                onSelectVersion={(v) => void loadPublication(publication.publicationId, v)}
                onOpenRun={onOpenRun}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <h3 className="text-base font-semibold">{selectedFiling.form} · {selectedFiling.accessionNumber}</h3>
              <p className="max-w-md text-sm text-muted-foreground">
                该申报尚未生成 v2 中文 Markdown 财报分析报告。披露日 {selectedFiling.filingDate}（报告期 {selectedFiling.reportDate || "--"}）。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button type="button" size="sm" disabled={running} onClick={() => void handleRerun(selectedFiling.accessionNumber)}>
                  <Play size={14} aria-hidden="true" />
                  {running ? "启动中…" : "立即运行财报分析"}
                </Button>
                {selectedFiling.edgarUrl && /^https:\/\//i.test(selectedFiling.edgarUrl) && (
                  <a
                    href={selectedFiling.edgarUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-muted"
                  >
                    查看 SEC 原文
                  </a>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">最后检查：{fmtDateTime(selectedFiling.analysisRun?.updatedAt)}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
