import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminMessage, AdminMessages } from "@/src/api/admin/types/admin-messages";
import type { Feature } from "@/src/foundation/policy/features-contract";
import { adminApi } from "./admin-api";
import { fmtDateTime, usePolling } from "./admin-utils";
import { Button } from "@/web/shared/ui/button";

const FEATURE_LABEL: Record<Feature, string> = { filings: "财报分析", tree: "公司业务", valuation: "估值与市场预期" };
const OUTCOME: Record<AdminMessage["outcome"], string> = { succeeded: "生成成功", failed: "研究未完成" };

export function useInbox() {
  const [inbox, setInbox] = useState<AdminMessages | null>(null), [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    void adminApi<AdminMessages>("business-map/messages", { signal: c.signal }).then(setInbox).catch(() => {});
    return () => c.abort();
  }, [refresh]);
  usePolling(() => setRefresh((n) => n + 1), 30_000);
  const read = useCallback(async (ids?: string[]) => {
    setInbox(await adminApi<AdminMessages>("business-map/messages/read", { method: "POST", body: JSON.stringify(ids ? { ids } : {}) }));
  }, []);
  return { inbox, read };
}

export function AdminInbox({
  inbox,
  read,
  onOpen,
}: {
  inbox: AdminMessages | null;
  read: (ids?: string[]) => Promise<void>;
  onOpen: (ticker: string) => void;
}) {
  const [error, setError] = useState(""), busy = useRef(false);
  const act = async (ids?: string[]) => {
    if (busy.current) return; busy.current = true; setError("");
    try { await read(ids); } catch (e) { setError((e as Error).message); } finally { busy.current = false; }
  };
  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label="消息">
      {inbox && inbox.messages.length > 0 && (
        <header className="flex flex-wrap items-center justify-between gap-3">
          <span role="status" className="text-[13px] text-muted-foreground">
            {inbox.unread > 0 ? `${inbox.unread} 条未读消息` : "已全部阅读"}
          </span>
          <Button variant="outline" size="sm" type="button" disabled={!inbox.unread} onClick={() => void act()}>
            全部标为已读
          </Button>
        </header>
      )}
      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {!inbox ? (
        <div className="ra-list-pane divide-y divide-border" role="status" aria-label="正在加载消息">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 p-4">
              <span className="ra-skeleton-block h-3.5 w-36" />
              <span className="ra-skeleton-block h-3 w-48" />
              <span className="ra-skeleton-block h-3 w-24" />
            </div>
          ))}
        </div>
      ) : !inbox.messages.length ? (
        <div className="ra-surface ra-empty">
          <h3>暂无运维消息</h3>
          <p className="text-[13px] text-muted-foreground">当公司研报完成或任务出现异常时，会在这里汇总通知。</p>
        </div>
      ) : (
        <ul className="ra-list-pane">
          {inbox.messages.map((m) => {
            const unread = !m.readAt;
            return (
              <li
                key={m.id}
                data-unread={unread || undefined}
                className={`border-b border-border last:border-b-0 transition-colors duration-150 ${
                  unread ? "bg-primary/[0.045]" : "bg-transparent"
                }`}
              >
                <button
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-muted/50 sm:grid-cols-[minmax(10rem,1fr)_minmax(7rem,0.9fr)_minmax(0,2fr)_auto]"
                  type="button"
                  onClick={() => { if (unread) void act([m.id]); onOpen(m.ticker); }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`size-2 shrink-0 rounded-full ${unread ? "bg-primary" : "bg-transparent"}`}
                      aria-hidden="true"
                    />
                    {unread && <span className="sr-only">未读</span>}
                    <strong className="text-[13px] font-semibold text-foreground">{m.ticker}</strong>
                    <span className="truncate text-[13px] text-[var(--ink-soft)]">{FEATURE_LABEL[m.feature]}</span>
                  </span>
                  <time dateTime={m.updatedAt} className="text-xs text-muted-foreground tabular-nums text-right sm:order-4">
                    {fmtDateTime(m.updatedAt, { format: "ymdhm", fallback: "时间未知" })}
                  </time>
                  <span
                    className="ra-badge col-span-2 pl-4.5 sm:col-span-1 sm:order-2 sm:pl-0"
                    data-status={m.outcome === "succeeded" ? "reviewed" : "failed"}
                    data-outcome={m.outcome}
                  >
                    {OUTCOME[m.outcome]}{m.count > 1 ? `（${m.count} 次）` : ""}
                  </span>
                  <span className="col-span-2 min-w-0 break-words pl-4.5 text-[13px] leading-relaxed text-muted-foreground sm:col-span-1 sm:order-3 sm:pl-0">
                    {m.detail || "—"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
