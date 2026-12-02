import { useEffect, useRef, useState, type FormEvent } from "react";
import { Refresh as RefreshCw, Undo, Warning as AlertTriangle } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { Textarea } from "@/web/shared/ui/textarea";
import type {
  PublicReportSummary,
  PublicReportVersion,
  PublicResearchList,
  PublicResearchRead,
} from "@/src/agents/market/shared/contract";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";

type PublicResearchRunRow = {
  run_id: string;
  report_id: string;
  report_type: string | null;
  industry_id: string | null;
  state: string;
  result_version: string | null;
  error: string | null;
  calls_reserved: number;
  max_calls: number;
  max_tokens: number;
  created_at: string;
  updated_at: string;
};

const FRESHNESS_LABEL: Record<string, { label: string; badge: string }> = {
  valid: { label: "有效", badge: "reviewed" },
  updating: { label: "更新中", badge: "processing" },
  review_required: { label: "待复核", badge: "caution" },
  stale: { label: "已过期", badge: "caution" },
  unavailable: { label: "不可用", badge: "failed" },
};

const CLAIM_STATE_LABEL: Record<string, { label: string; badge: string }> = {
  valid: { label: "有效", badge: "reviewed" },
  review_required: { label: "待复核", badge: "caution" },
  unavailable: { label: "不可用", badge: "failed" },
};

const CLAIM_KIND_LABEL: Record<string, string> = {
  fact: "事实",
  inference: "推断",
  scenario: "情景",
};

const RUN_STATE: Record<string, { label: string; badge: string }> = {
  queued: { label: "排队中", badge: "processing" },
  running: { label: "运行中", badge: "processing" },
  waiting: { label: "等待中", badge: "processing" },
  succeeded: { label: "已完成", badge: "reviewed" },
  completed: { label: "已完成", badge: "reviewed" },
  published: { label: "已发布", badge: "reviewed" },
  failed: { label: "失败", badge: "failed" },
  review_failed: { label: "复核未通过", badge: "failed" },
  cancelled: { label: "已取消", badge: "" },
  stopped: { label: "已停止", badge: "" },
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function safeHttps(url: string | null | undefined): string | undefined {
  return url && url.startsWith("https://") ? url : undefined;
}

/** 行业研究已发布报告与研判任务控制台。 */
export function IndustryAdmin({
  onUnauthorized,
  onAuthenticated,
}: {
  onUnauthorized: () => void;
  onAuthenticated: () => void;
}) {
  const [tab, setTab] = useState("reports");
  const [reports, setReports] = useState<PublicReportSummary[] | null>(null);
  const [runs, setRuns] = useState<PublicResearchRunRow[] | null>(null);
  const [detail, setDetail] = useState<{ reportId: string; read: PublicResearchRead } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [withdrawTarget, setWithdrawTarget] = useState<PublicReportSummary | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const callbacks = useRef({ onUnauthorized, onAuthenticated });

  useEffect(() => {
    callbacks.current = { onUnauthorized, onAuthenticated };
  }, [onUnauthorized, onAuthenticated]);

  const fail = (err: unknown) => {
    if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
      callbacks.current.onUnauthorized();
    } else {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      adminApi<PublicResearchList>("public-research/reports", { signal: controller.signal }),
      adminApi<PublicResearchRunRow[]>("public-research/runs", { signal: controller.signal }),
    ])
      .then(([reportsRes, runsRes]) => {
        if (controller.signal.aborted) return;
        setReports(reportsRes.reports.filter(r => r.type === "industry"));
        setRuns(runsRes.filter(r => r.report_type === "industry"));
        setError("");
        callbacks.current.onAuthenticated();
      })
      .catch(err => {
        if (!controller.signal.aborted) fail(err);
      });
    return () => controller.abort();
  }, [refresh]);

  const hasActiveRun = Boolean(runs?.some(r => r.state === "queued" || r.state === "running"));
  const shown = usePageActive();

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden && shown.current && !busy) {
        setRefresh(n => n + 1);
      }
    }, hasActiveRun ? 5000 : 30000);
    return () => clearInterval(timer);
  }, [hasActiveRun, busy, shown]);

  useOnReturn(() => {
    if (!busy) setRefresh(n => n + 1);
  });

  async function openDetail(reportId: string) {
    setBusy(`detail:${reportId}`);
    setError("");
    try {
      const read = await adminApi<PublicResearchRead>(`public-research/reports/${encodeURIComponent(reportId)}`);
      setDetail({ reportId, read });
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  }

  async function restoreVersion(reportId: string, version: string) {
    setBusy(`restore:${reportId}:${version}`);
    setError("");
    setNotice("");
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(reportId)}/restore`, {
        method: "POST",
        body: JSON.stringify({ version }),
      });
      const read = await adminApi<PublicResearchRead>(`public-research/reports/${encodeURIComponent(reportId)}`);
      setDetail({ reportId, read });
      setNotice(`已恢复报告 ${reportId} 至版本 ${version.slice(0, 10)}`);
      setRefresh(n => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  }

  async function submitWithdraw(event: FormEvent) {
    event.preventDefault();
    if (!withdrawTarget) return;
    const reason = withdrawReason.trim();
    if (!reason) return;
    setBusy(`withdraw:${withdrawTarget.reportId}`);
    setError("");
    setNotice("");
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(withdrawTarget.reportId)}/withdraw`, {
        method: "POST",
        body: JSON.stringify({ version: withdrawTarget.version, reason }),
      });
      const label = `${withdrawTarget.reportId} (${withdrawTarget.version.slice(0, 10)})`;
      if (detail?.reportId === withdrawTarget.reportId) {
        setDetail(null);
      }
      setWithdrawTarget(null);
      setWithdrawReason("");
      setNotice(`已撤回报告 ${label}`);
      setRefresh(n => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  }

  async function stopRun(runId: string) {
    setBusy(`stop:${runId}`);
    setError("");
    setNotice("");
    try {
      await adminApi(`public-research/runs/${encodeURIComponent(runId)}/stop`, {
        method: "POST",
        body: "{}",
      });
      setNotice(`已停止任务 ${runId}`);
      setRefresh(n => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  }

  const loaded = reports !== null && runs !== null;

  return (
    <section className="flex min-w-0 flex-col gap-5" aria-label="行业研究管理">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>已发布 {reports?.length ?? 0} 份</span>
          <span>运行记录 {runs?.length ?? 0} 条</span>
        </div>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={Boolean(busy)}
          onClick={() => setRefresh(n => n + 1)}
          aria-label="刷新行业研究状态"
        >
          <RefreshCw size={16} strokeWidth={1.5} className={busy ? "ra-spin" : ""} aria-hidden="true" />
          刷新
        </Button>
      </header>

      {notice && (
        <div className="ra-notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label="关闭提示">关闭</button>
        </div>
      )}
      {error && (
        <div className="ra-error ra-error-banner" role="alert">
          <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" onClick={() => setError("")}>关闭</button>
        </div>
      )}

      {!loaded && !error && (
        <p className="text-sm text-muted-foreground" role="status">正在加载行业研报与运行记录…</p>
      )}

      {loaded && (
        <Tabs value={tab} onValueChange={next => { setTab(next); if (next !== "reports") setDetail(null); }} className="gap-5">
          <TabsList className="w-full justify-start overflow-x-auto sm:w-fit">
            <TabsTrigger value="reports">已发布行业研报 ({reports.length})</TabsTrigger>
            <TabsTrigger value="runs">行业研判任务 ({runs.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="reports">
            {detail ? (
              <IndustryReportDetailView
                reportId={detail.reportId}
                read={detail.read}
                busy={busy}
                onBack={() => setDetail(null)}
                onRestore={version => void restoreVersion(detail.reportId, version)}
              />
            ) : reports.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无已发布的行业研报</p>
            ) : (
              <div className="min-w-0" tabIndex={0}>
                <Table className="min-w-[54rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">报告 ID / 行业</TableHead>
                      <TableHead scope="col">标题与摘要</TableHead>
                      <TableHead scope="col">口径与范围</TableHead>
                      <TableHead scope="col">时效状态</TableHead>
                      <TableHead scope="col">基准日 / 发布时间</TableHead>
                      <TableHead scope="col">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {reports.map(report => {
                      const fresh = FRESHNESS_LABEL[report.freshnessStatus] ?? { label: report.freshnessStatus, badge: "" };
                      return (
                        <TableRow key={`${report.reportId}:${report.version}`}>
                          <TableCell>
                            <div className="flex flex-col gap-0.5">
                              <code className="ra-mono text-xs font-semibold">{report.reportId}</code>
                              <span className="text-xs text-muted-foreground">
                                {report.scope.industryId ?? "—"} · <code className="ra-mono">{report.version.slice(0, 10)}</code>
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="max-w-md">
                            <div className="flex flex-col gap-0.5">
                              <span className="font-medium text-foreground">{report.title}</span>
                              <span className="line-clamp-2 text-xs text-muted-foreground">{report.summary}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-0.5 text-xs">
                              <span>{report.language} · {report.coverage === "complete" ? "完整覆盖" : "有限覆盖"}</span>
                              <span className="text-muted-foreground">{report.scope.regions.join(" / ") || "—"}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className="ra-badge" data-status={fresh.badge}>{fresh.label}</span>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-0.5 text-xs">
                              <span>{report.asOf.slice(0, 10)}</span>
                              <span className="text-muted-foreground">{formatDateTime(report.publishedAt)}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() => void openDetail(report.reportId)}
                              >
                                {busy === `detail:${report.reportId}` ? "读取中…" : "详情"}
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() => { setWithdrawTarget(report); setWithdrawReason(""); }}
                              >
                                <Undo size={14} strokeWidth={1.5} aria-hidden="true" />
                                撤回
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="runs">
            {runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无行业研判任务记录</p>
            ) : (
              <div className="min-w-0" tabIndex={0}>
                <Table className="min-w-[52rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">run_id</TableHead>
                      <TableHead scope="col">状态</TableHead>
                      <TableHead scope="col">calls</TableHead>
                      <TableHead scope="col">结果版本</TableHead>
                      <TableHead scope="col">错误</TableHead>
                      <TableHead scope="col">更新时间</TableHead>
                      <TableHead scope="col">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {runs.map(run => {
                      const st = RUN_STATE[run.state] ?? { label: run.state, badge: "" };
                      const active = run.state === "queued" || run.state === "running";
                      return (
                        <TableRow key={run.run_id}>
                          <TableCell>
                            <div className="flex flex-col">
                              <code className="ra-mono text-xs">{run.run_id}</code>
                              <span className="text-xs text-muted-foreground">
                                {run.report_id}{run.industry_id ? ` · ${run.industry_id}` : ""}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className="ra-badge" data-status={st.badge}>{st.label}</span>
                          </TableCell>
                          <TableCell>{run.calls_reserved} / {run.max_calls}</TableCell>
                          <TableCell>
                            {run.result_version ? <code className="ra-mono text-xs">{run.result_version.slice(0, 12)}</code> : "—"}
                          </TableCell>
                          <TableCell className="max-w-xs">
                            {run.error ? <span className="ra-error break-words text-xs">{run.error}</span> : "—"}
                          </TableCell>
                          <TableCell>{formatDateTime(run.updated_at)}</TableCell>
                          <TableCell>
                            {active ? (
                              <Button
                                variant="outline"
                                size="sm"
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() => void stopRun(run.run_id)}
                              >
                                {busy === `stop:${run.run_id}` ? "停止中…" : "停止"}
                              </Button>
                            ) : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={Boolean(withdrawTarget)} onOpenChange={open => { if (!open) { setWithdrawTarget(null); setWithdrawReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回已发布行业报告</DialogTitle>
            <DialogDescription>
              {withdrawTarget ? `即将撤回 ${withdrawTarget.reportId} 版本 ${withdrawTarget.version.slice(0, 12)}。请填写撤回原因，提交后将立即下线。` : ""}
            </DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-4" onSubmit={e => void submitWithdraw(e)}>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              撤回原因
              <Textarea
                rows={3}
                required
                value={withdrawReason}
                onChange={e => setWithdrawReason(e.target.value)}
                placeholder="例如：上游宏观声明失效或核心产能口径需复核"
              />
            </label>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => { setWithdrawTarget(null); setWithdrawReason(""); }}>
                取消
              </Button>
              <Button variant="destructive" type="submit" disabled={!withdrawReason.trim() || Boolean(busy)}>
                {busy.startsWith("withdraw:") ? "撤回中…" : "确认撤回"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function IndustryReportDetailView({
  reportId,
  read,
  busy,
  onBack,
  onRestore,
}: {
  reportId: string;
  read: PublicResearchRead;
  busy: string;
  onBack: () => void;
  onRestore: (version: string) => void;
}) {
  const report: PublicReportVersion | null = read.report;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" type="button" onClick={onBack}>返回列表</Button>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <code className="ra-mono font-semibold text-foreground">{reportId}</code>
          {report && <span>当前版本 <code className="ra-mono">{report.version.slice(0, 12)}</code></span>}
          {report && <span>截至 {report.asOf.slice(0, 10)}</span>}
        </div>
      </div>

      {report ? (
        <>
          <section className="flex flex-col gap-2 rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-foreground">{report.title}</h2>
              <span className="ra-badge" data-status={(FRESHNESS_LABEL[report.freshnessStatus] ?? { badge: "" }).badge}>
                {(FRESHNESS_LABEL[report.freshnessStatus] ?? { label: report.freshnessStatus }).label}
              </span>
            </div>
            <p className="text-sm text-foreground">{report.summary}</p>
            <div className="flex flex-wrap gap-4 pt-1 text-xs text-muted-foreground">
              <span>行业：{report.scope.industryId ?? "—"}</span>
              <span>区域：{report.scope.regions.join(" / ") || "—"}</span>
              <span>复核：{report.review.mode === "automatic" ? "自动复核" : "人工复核"} · {report.review.reviewer} · {formatDateTime(report.review.reviewedAt)}</span>
            </div>
            {report.changes.length > 0 && (
              <div className="border-t pt-2">
                <div className="text-xs font-medium text-muted-foreground">本期变动</div>
                <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-foreground">
                  {report.changes.map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="行业声明清单">
            <h3 className="text-sm font-semibold">核心声明 ({report.claims.length})</h3>
            <div className="flex flex-col gap-3">
              {report.claims.map(claim => {
                const stateKey = report.claimStates[claim.id] ?? "valid";
                const stateMeta = CLAIM_STATE_LABEL[stateKey] ?? { label: stateKey, badge: "" };
                return (
                  <div key={claim.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <code className="ra-mono text-xs text-muted-foreground">{claim.id}</code>
                        <span className="ra-badge">{CLAIM_KIND_LABEL[claim.kind] ?? claim.kind}</span>
                        <span className="font-medium text-foreground">{claim.title}</span>
                      </div>
                      <span className="ra-badge" data-status={stateMeta.badge}>{stateMeta.label}</span>
                    </div>
                    <p className="text-sm leading-relaxed text-foreground">{claim.statement}</p>
                    <p className="text-xs text-muted-foreground">验证节点：{claim.verification}</p>
                  </div>
                );
              })}
            </div>
          </section>

          {report.sources.length > 0 && (
            <section className="flex flex-col gap-2" aria-label="引用来源">
              <h3 className="text-sm font-semibold">引用来源 ({report.sources.length})</h3>
              <ul className="flex flex-col gap-1.5 text-xs">
                {report.sources.map(src => {
                  const href = safeHttps(src.uri);
                  return (
                    <li key={src.id} className="flex flex-wrap items-center gap-2">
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
            </section>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">当前版本不可用（状态：{read.status}）</p>
      )}

      {read.history.length > 0 && (
        <section className="flex flex-col gap-3 border-t pt-4" aria-label="历史版本">
          <h3 className="text-sm font-semibold">历史版本 ({read.history.length})</h3>
          <div className="min-w-0" tabIndex={0}>
            <Table className="min-w-[44rem] tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">版本</TableHead>
                  <TableHead scope="col">标题</TableHead>
                  <TableHead scope="col">时效状态</TableHead>
                  <TableHead scope="col">发布时间</TableHead>
                  <TableHead scope="col">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {read.history.map(item => {
                  const isCurrent = report?.version === item.version;
                  const fresh = FRESHNESS_LABEL[item.freshnessStatus] ?? { label: item.freshnessStatus, badge: "" };
                  return (
                    <TableRow key={item.version}>
                      <TableCell><code className="ra-mono text-xs">{item.version.slice(0, 12)}</code></TableCell>
                      <TableCell className="max-w-sm truncate">{item.title}</TableCell>
                      <TableCell><span className="ra-badge" data-status={fresh.badge}>{fresh.label}</span></TableCell>
                      <TableCell>{formatDateTime(item.publishedAt)}</TableCell>
                      <TableCell>
                        {isCurrent ? (
                          <span className="text-xs text-muted-foreground">当前生效</span>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() => onRestore(item.version)}
                          >
                            {busy === `restore:${reportId}:${item.version}` ? "恢复中…" : "恢复此版本"}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
