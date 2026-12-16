import { useEffect, useRef, useState } from "react";
import { Button } from "@/web/shared/ui/button";
import { adminApi } from "./admin-api";
import { isAdminUnauthorized } from "./admin-utils";

type ResearchState = {
  enabled: boolean;
  request: null | {
    id: string;
    status: "queued" | "throttled" | "running" | "review" | "published" | "failed";
    message?: string;
  };
};

export function BusinessResearchControl({ ticker, onPublished, onUnauthorized }: {
  ticker: string; onPublished: () => void; onUnauthorized?: () => void;
}) {
  const path = "business-map/companies/" + encodeURIComponent(ticker) + "/guide";
  const [data, setData] = useState<ResearchState>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const watching = useRef<string | null>(null);
  const stage = data?.request?.status;
  const pending = stage === "queued" || stage === "throttled" || stage === "running" || stage === "review";
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      try {
        const next = await adminApi<ResearchState>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(next);
        setError("");
        const run = next.request;
        if (run && (run.status === "queued" || run.status === "throttled" || run.status === "running" || run.status === "review")) {
          watching.current = run.id;
          timer = window.setTimeout(read, 6000);
        } else if (run?.status === "published" && watching.current === run.id) {
          watching.current = null;
          onPublished();
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (isAdminUnauthorized(e)) onUnauthorized?.();
        else setError("无法读取研究状态");
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, refresh, onPublished, onUnauthorized]);

  async function start() {
    if (pending || sending || !data?.enabled) return;
    setSending(true);
    setError("");
    try {
      const next = await adminApi<ResearchState>(path, { method: "POST", body: "{}" });
      setData(next);
      watching.current = next.request?.id ?? null;
      setRefresh(n => n + 1);
    } catch (e) {
      if (isAdminUnauthorized(e)) onUnauthorized?.();
      else setError((e as Error).message);
    } finally { setSending(false); }
  }

  if (error) return <div className="flex items-center gap-2 text-xs"><span role="alert">{error}</span>
    <Button type="button" size="sm" variant="outline" onClick={() => setRefresh(n => n + 1)}>刷新状态</Button></div>;
  if (!data) return null;
  if (!data.enabled) return <span className="text-xs text-muted-foreground">请先在公司设置开启公司业务</span>;
  return <div className="flex items-center gap-2">
    {stage === "failed" && <span role="alert" className="max-w-[35vw] truncate text-xs" title={data.request?.message}>研究未完成</span>}
    <Button type="button" size="sm" variant="outline" disabled={sending || pending} onClick={() => void start()}>
      {sending ? "正在提交" : stage === "throttled" ? "等待模型服务" : stage === "queued" ? "研究已排队" : stage === "running" ? "正在研究" : stage === "review" ? "等待复核" : "生成公司研究"}
    </Button>
  </div>;
}
