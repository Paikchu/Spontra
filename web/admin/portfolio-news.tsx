import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Refresh } from "reicon-react";
import type { PortfolioNewsItem, PortfolioNewsStatus } from "@/src/agents/user/portfolio-risk/contract";
import { PROFILE_HOST } from "@/src/lib/site";
import { Button } from "@/web/shared/ui/button";
import { adminApi, AdminApiError } from "./admin-api";
import { fmtDateTime, usePolling } from "./admin-utils";
import { NewsFindingView } from "./news-finding";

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

function NewsRow({ item }: { item: PortfolioNewsItem }) {
  return (
    <li className="border-t border-border pt-3.5">
      <NewsFindingView item={item} />
    </li>
  );
}

export function PortfolioNews({ configured, onUnauthorized, standalone = false }: {
  configured: boolean;
  onUnauthorized?: () => void;
  standalone?: boolean;
}) {
  const [status, setStatus] = useState<PortfolioNewsStatus | null>(null);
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
      if (!controller.signal.aborted) setStatus(data);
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
          <p className="text-xs text-muted-foreground">请用持仓账户登录，开启监控或查看调研结果。</p>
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
                    上次采集 <time dateTime={status.checkedAt}>{fmtDateTime(status.checkedAt, { format: "mdhm" })}</time>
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
        <p>调研前先合并重复报道，优先查阅公司披露和监管原文。只有报道和新增事实均在近 24 小时内才提醒，时间不明时仅保留记录。同一进展涉及多只持仓时合并提醒、逐股分析。开启后会产生模型和联网费用。</p>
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
          {status.items.slice(0, 3).map((item) => <NewsRow key={item.eventKey} item={item} />)}
        </ul>
      )}
      {status && status.items.length > 3 && (
        <details>
          <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            更多核查记录（{status.items.length - 3}）
          </summary>
          <ul className="mt-3 space-y-3">
            {status.items.slice(3).map((item) => <NewsRow key={item.eventKey} item={item} />)}
          </ul>
        </details>
      )}
    </section>
  );
}
