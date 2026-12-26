import { useCallback, useEffect, useState } from "react";
import { Play, Refresh } from "reicon-react";
import type {
  ResearchPublicationDetail,
  ResearchPublicationSummary,
  ResearchRunRecord,
} from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { adminApi } from "./admin-api";
import { isAdminUnauthorized } from "./admin-utils";
import { ResearchMarkdownReader } from "./research-markdown-reader";

export function AppBusiness({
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
  const [publication, setPublication] = useState<ResearchPublicationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (version?: number) => {
    setLoading(true);
    setError("");
    try {
      const listRes = await fetch(
        `/api/business/v2/research?skill=business&ticker=${encodeURIComponent(ticker)}&limit=1`,
        { cache: "no-store" },
      );
      if (!listRes.ok) throw new Error(`读取报告列表失败（HTTP ${listRes.status}）`);
      const listBody = (await listRes.json()) as { publications?: ResearchPublicationSummary[] };
      const latest = listBody.publications?.[0];
      if (!latest) {
        setPublication(null);
        return;
      }
      const qs = version ? `?version=${version}` : "";
      const detailRes = await fetch(`/api/business/v2/research/${encodeURIComponent(latest.publicationId)}${qs}`, {
        cache: "no-store",
      });
      if (!detailRes.ok) { setPublication(null); return; }
      setPublication((await detailRes.json()) as ResearchPublicationDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [ticker]);

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void load(); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [load, refreshKey]);

  async function handleRun() {
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const res = await adminApi<{ run: ResearchRunRecord; reused?: boolean }>("research/runs", {
        method: "POST",
        body: JSON.stringify({ skillId: "business", ticker }),
      });
      setNotice(res.reused ? `已有进行中的业务分析任务：${res.run.runId}` : `已启动公司业务分析任务：${res.run.runId}（使用预设模板）`);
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
        <div className="min-w-0 space-y-1">
          <p className="text-sm">客户为什么买这些产品？公司靠什么赚钱？哪些变化会加深或削弱它的护城河？</p>
          <p className="text-xs text-muted-foreground">
            开启「公司业务」或财报更新后，系统会自动分析。也可以手动重新运行。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
            <Refresh size={14} aria-hidden="true" />
            刷新
          </Button>
          <Button type="button" size="sm" disabled={running} onClick={() => void handleRun()}>
            <Play size={14} aria-hidden="true" />
            {running ? "启动中…" : "重新运行业务分析"}
          </Button>
        </div>
      </div>

      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {notice && <p className="ra-notice" role="status">{notice}</p>}

      <section className="min-w-0 rounded-lg border border-border bg-card p-6">
        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">正在加载公司业务分析报告…</p>
        ) : publication ? (
          <ResearchMarkdownReader
            publication={publication}
            onSelectVersion={(v) => void load(v)}
            onOpenRun={onOpenRun}
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <h3 className="text-base font-semibold">{ticker} 暂无公司业务分析报告</h3>
            <p className="max-w-md text-sm text-muted-foreground">
              点击「重新运行业务分析」，开始研究 {ticker} 的主要产品、客户和竞争优势。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
