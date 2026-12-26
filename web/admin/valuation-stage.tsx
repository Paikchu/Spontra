import { useEffect, useState } from "react";
import { Play, Refresh } from "reicon-react";
import type { ResearchPublicationDetail, ResearchRunRecord } from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { adminApi, AdminApiError } from "./admin-api";
import { isAdminUnauthorized } from "./admin-utils";
import { ResearchMarkdownReader } from "./research-markdown-reader";

export function AppValuation({ ticker, onOpenRun, onUnauthorized }: {
  ticker: string;
  onOpenRun: (runId: string) => void;
  onUnauthorized: () => void;
}) {
  const symbol = ticker.trim().toUpperCase().replaceAll("-", ".");
  const subject = `expectations:${symbol}`;
  const [publication, setPublication] = useState<ResearchPublicationDetail | null>(null);
  const [version, setVersion] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [task, setTask] = useState<{ runId: string; reused: boolean } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = version ? `?version=${version}` : "";
    void adminApi<ResearchPublicationDetail>(`research/publications/${encodeURIComponent(subject)}${query}`, { signal })
      .then(report => {
        if (signal.aborted) return;
        if (report.skillId !== "expectations" || report.subjectKey !== subject || report.ticker !== symbol
          || (version !== undefined && report.versionNumber !== version)) {
          throw new Error("报告与当前股票、研究类型或版本不匹配。");
        }
        setPublication(report);
      })
      .catch(err => {
        if (signal.aborted) return;
        if (err instanceof AdminApiError && err.status === 404 && !version) {
          setPublication(null);
          return;
        }
        if (isAdminUnauthorized(err)) onUnauthorized();
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [subject, symbol, version, refresh, onUnauthorized]);

  function readVersion(next?: number) {
    setError("");
    setLoading(true);
    setVersion(next);
    setRefresh(n => n + 1);
  }

  async function startResearch() {
    setSubmitting(true);
    setError("");
    setTask(null);
    try {
      const { run, reused } = await adminApi<{ run: ResearchRunRecord; reused?: boolean }>("research/runs", {
        method: "POST", body: JSON.stringify({ skillId: "expectations", ticker: symbol }),
      });
      if (run.skillId !== "expectations" || run.subjectKey !== subject || run.ticker !== symbol) {
        throw new Error("返回的任务与当前股票或研究类型不匹配。");
      }
      setTask({ runId: run.runId, reused: Boolean(reused) });
    } catch (err) {
      if (isAdminUnauthorized(err)) onUnauthorized();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">调查当前股价已反映的经营预期、风险和后续催化剂。研究由管理员手动发起，刷新只读取已发布报告。</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => readVersion()}>
            <Refresh size={14} aria-hidden="true" />刷新
          </Button>
          <Button type="button" size="sm" disabled={submitting} onClick={() => void startResearch()}>
            <Play size={14} aria-hidden="true" />{submitting ? "启动中…" : "发起市场预期研究"}
          </Button>
        </div>
      </div>
      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {task && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{symbol} 的市场预期研究{task.reused ? "正在进行，已复用现有任务" : "已提交"}。</span>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenRun(task.runId)}>查看任务进度</Button>
        </div>
      )}
      <section className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-6">
        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">正在读取市场预期报告…</p>
        ) : publication ? (
          <ResearchMarkdownReader publication={publication} onSelectVersion={readVersion} onOpenRun={onOpenRun} />
        ) : !error && (
          <p className="py-12 text-center text-sm text-muted-foreground">{symbol} 暂无已发布的市场预期报告。</p>
        )}
      </section>
    </div>
  );
}
