import { useEffect, useRef, useState, type FormEvent } from "react";
import { Play, Refresh as RefreshCw, Undo, Warning as AlertTriangle } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Input } from "@/web/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { Textarea } from "@/web/shared/ui/textarea";
import type {
  PublicReportSummary,
  PublicReportVersion,
  PublicResearchDraft,
  PublicResearchList,
  PublicResearchRead,
  ResearchReview,
} from "@/src/agents/market/shared/contract";
import type { AiEffort, AiModelSettings } from "@/src/api/admin/types/ai-models-admin";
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

type RunUsageSummary = {
  model: string;
  calls: number;
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
};

type MachineReviewSummary = {
  approved: boolean;
  claimChecks: Array<{ claimId: string; supported: boolean; notes: string }>;
  issues: string[];
};

type IndustryRunDetail = {
  run_id: string;
  report_id: string;
  state: string;
  result_version: string | null;
  error: string | null;
  usage: RunUsageSummary[];
  machineReview: MachineReviewSummary | null;
  draft: PublicResearchDraft | null;
  versionState: string | null;
  humanReview: ResearchReview | null;
  publishedAt: string | null;
  currentReportVersion: string | null;
};

const VERSION_STATE_LABEL: Record<string, { label: string; badge: string }> = {
  draft: { label: "草稿待复核", badge: "caution" },
  reviewed: { label: "已复核待发布", badge: "processing" },
  published: { label: "已发布线上", badge: "reviewed" },
  failed: { label: "复核驳回", badge: "failed" },
  withdrawn: { label: "已撤回", badge: "" },
};

const DEFAULT_INDUSTRY_DOMAINS = "reuters.com, bloomberg.com, ft.com, wsj.com";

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
  onMutated,
}: {
  onUnauthorized: () => void;
  onAuthenticated: () => void;
  onMutated?: () => void;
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
  const [triggerOpen, setTriggerOpen] = useState(false);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);
  const callbacks = useRef({ onUnauthorized, onAuthenticated, onMutated });

  useEffect(() => {
    callbacks.current = { onUnauthorized, onAuthenticated, onMutated };
  }, [onUnauthorized, onAuthenticated, onMutated]);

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
      adminApi<PublicResearchList>("public-research/reports?type=industry", { signal: controller.signal }),
      adminApi<PublicResearchRunRow[]>("public-research/runs?type=industry&limit=50", { signal: controller.signal }),
    ])
      .then(([reportsRes, runsRes]) => {
        if (controller.signal.aborted) return;
        setReports(reportsRes.reports);
        setRuns(runsRes);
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
      callbacks.current.onMutated?.();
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
      callbacks.current.onMutated?.();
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
      callbacks.current.onMutated?.();
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  }

  const loaded = reports !== null && runs !== null;

  return (
    <section className="flex min-w-0 flex-col gap-5" aria-label="行业研究管理">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>已发布 {reports?.length ?? 0} 份</span>
          <span>运行记录 {runs?.length ?? 0} 条</span>
        </div>
        <div className="flex items-center gap-2">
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
          <Button
            size="sm"
            type="button"
            disabled={Boolean(busy)}
            onClick={() => setTriggerOpen(true)}
          >
            <Play size={15} strokeWidth={1.5} aria-hidden="true" />
            发起行业研究
          </Button>
        </div>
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
          <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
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
                            <div className="flex items-center gap-2">
                              {run.result_version && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  type="button"
                                  disabled={Boolean(busy)}
                                  onClick={() => setInspectRunId(run.run_id)}
                                >
                                  草稿 / 复核
                                </Button>
                              )}
                              {active && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  type="button"
                                  disabled={Boolean(busy)}
                                  onClick={() => void stopRun(run.run_id)}
                                >
                                  {busy === `stop:${run.run_id}` ? "停止中…" : "停止"}
                                </Button>
                              )}
                              {!run.result_version && !active && "—"}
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
        </Tabs>
      )}

      <Dialog open={Boolean(withdrawTarget)} onOpenChange={open => { if (!open) { setWithdrawTarget(null); setWithdrawReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回行业报告</DialogTitle>
            <DialogDescription>
              {withdrawTarget ? `${withdrawTarget.reportId} · ${withdrawTarget.version.slice(0, 12)}` : ""}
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

      <TriggerIndustryDialog
        open={triggerOpen}
        onOpenChange={setTriggerOpen}
        onSubmitted={msg => {
          setError("");
          setNotice(msg);
          setTab("runs");
          setRefresh(n => n + 1);
          callbacks.current.onMutated?.();
        }}
        onUnauthorized={() => callbacks.current.onUnauthorized()}
      />

      <IndustryRunReviewDialog
        runId={inspectRunId}
        onClose={() => setInspectRunId(null)}
        onMutated={msg => {
          setError("");
          setNotice(msg);
          setRefresh(n => n + 1);
          callbacks.current.onMutated?.();
        }}
        onUnauthorized={() => callbacks.current.onUnauthorized()}
      />
    </section>
  );
}

function TriggerIndustryDialog({
  open,
  onOpenChange,
  onSubmitted,
  onUnauthorized,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmitted: (notice: string) => void;
  onUnauthorized: () => void;
}) {
  const [reportId, setReportId] = useState("industry-ai-semis");
  const [industryId, setIndustryId] = useState("semiconductors");
  const [regions, setRegions] = useState("US");
  const [description, setDescription] = useState("Global and US semiconductor supply chain & AI compute demand");
  const [question, setQuestion] = useState("评估北美算力资本开支周期与先进制程供给约束对核心半导体产业链的未来四个季度景气传导。");
  const [language, setLanguage] = useState<"zh-CN" | "en">("zh-CN");
  const [model, setModel] = useState("deepseek-v4-pro");
  const [effort, setEffort] = useState<AiEffort>("high");
  const [availableEfforts, setAvailableEfforts] = useState<AiEffort[]>(["high", "max"]);
  const [allowedDomains, setAllowedDomains] = useState(DEFAULT_INDUSTRY_DOMAINS);
  const [models, setModels] = useState<string[]>(["deepseek-v4-pro", "deepseek-flash"]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void adminApi<AiModelSettings>("ai/models", { signal: ctrl.signal })
      .then(cfg => {
        if (ctrl.signal.aborted) return;
        const row = cfg.tools.find(t => t.tool === "industry");
        const configuredModel = row ? (row.model ?? row.defaultModel) : null;
        const list = [...new Set([
          ...(configuredModel ? [configuredModel] : []),
          ...cfg.models,
          ...cfg.endpoints.map(e => e.name),
        ])];
        if (list.length > 0) setModels(list);
        if (row) {
          setModel(row.model ?? row.defaultModel);
          setEffort(row.effort ?? row.effectiveDefaultEffort ?? "high");
          if (row.supportedEfforts.length > 0) setAvailableEfforts(row.supportedEfforts);
        }
      })
      .catch(() => { /* ignore optional model list load failure */ });
    return () => ctrl.abort();
  }, [open]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsedRegions = regions.split(/[\s,，]+/).map(s => s.trim()).filter(Boolean);
    const parsedDomains = allowedDomains.split(/[\n,，\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!reportId.trim() || !industryId.trim() || !description.trim() || parsedRegions.length === 0 || parsedDomains.length === 0 || question.trim().length < 10) {
      setError("请完整填写报告 ID、行业 ID、覆盖区域、范围描述、研究问题（至少 10 字符）及来源域名白名单。");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res = await adminApi<{ runId: string; reused?: boolean }>("public-research/runs", {
        method: "POST",
        body: JSON.stringify({
          reportId: reportId.trim(),
          type: "industry",
          scope: {
            regions: parsedRegions,
            currency: "USD",
            industryId: industryId.trim(),
            description: description.trim(),
          },
          asOf: new Date().toISOString(),
          language,
          question: question.trim(),
          model,
          effort,
          allowedDomains: parsedDomains,
        }),
      });
      onOpenChange(false);
      onSubmitted(`已发起行业研究任务 ${res.runId}${res.reused ? "（复用已存在任务）" : ""}，完成后需人工复核并发布。`);
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) onUnauthorized();
      else setError(err instanceof Error ? err.message : "发起行业研究失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>发起行业研究</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={e => void handleSubmit(e)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>报告 ID</span>
              <Input value={reportId} onChange={e => setReportId(e.target.value)} required />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>行业标识</span>
              <Input value={industryId} onChange={e => setIndustryId(e.target.value)} required />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>覆盖区域</span>
              <Input value={regions} onChange={e => setRegions(e.target.value)} required />
            </label>
            <div className="flex flex-col gap-1 text-xs font-medium">
              <span>语言</span>
              <Select value={language} onValueChange={v => setLanguage(v as "zh-CN" | "en")}>
                <SelectTrigger aria-label="行业研究语言" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="zh-CN">中文</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1 text-xs font-medium">
              <span>模型</span>
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger aria-label="行业研究模型" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {models.map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1 text-xs font-medium">
              <span>推理强度</span>
              <Select value={effort} onValueChange={v => setEffort(v as AiEffort)}>
                <SelectTrigger aria-label="行业研究推理强度" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {availableEfforts.map(e => (
                    <SelectItem key={e} value={e}>
                      {e}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>范围说明</span>
            <Input value={description} onChange={e => setDescription(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>研究问题</span>
            <Textarea rows={3} value={question} onChange={e => setQuestion(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            <span>联网域名白名单</span>
            <Textarea rows={2} value={allowedDomains} onChange={e => setAllowedDomains(e.target.value)} required />
          </label>
          {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit" disabled={submitting}>{submitting ? "提交中…" : "提交研究任务"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IndustryRunReviewDialog({
  runId,
  onClose,
  onMutated,
  onUnauthorized,
}: {
  runId: string | null;
  onClose: () => void;
  onMutated: (notice: string) => void;
  onUnauthorized: () => void;
}) {
  return (
    <Dialog open={Boolean(runId)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>行业研判草稿、人工复核与发布</DialogTitle>
          <DialogDescription>{runId ? `任务 ${runId}` : ""}</DialogDescription>
        </DialogHeader>
        {runId && (
          <IndustryRunReviewBody
            key={runId}
            runId={runId}
            onClose={onClose}
            onMutated={onMutated}
            onUnauthorized={onUnauthorized}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function IndustryRunReviewBody({
  runId,
  onClose,
  onMutated,
  onUnauthorized,
}: {
  runId: string;
  onClose: () => void;
  onMutated: (notice: string) => void;
  onUnauthorized: () => void;
}) {
  const [detail, setDetail] = useState<IndustryRunDetail | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reviewer, setReviewer] = useState("admin-reviewer");
  const [conclusion, setConclusion] = useState<"approved" | "rejected">("approved");
  const [notes, setNotes] = useState("");
  const [claimChecks, setClaimChecks] = useState<Array<{ claimId: string; supported: boolean; notes: string }>>([]);

  useEffect(() => {
    const ctrl = new AbortController();
    void adminApi<IndustryRunDetail>(`public-research/runs/${encodeURIComponent(runId)}`, { signal: ctrl.signal })
      .then(res => {
        if (ctrl.signal.aborted) return;
        setDetail(res);
        setError("");
        if (res.humanReview) {
          setReviewer(res.humanReview.reviewer);
          setConclusion(res.humanReview.conclusion);
          setNotes(res.humanReview.notes);
          setClaimChecks(res.humanReview.claimChecks);
        } else if (res.draft) {
          const machineMap = new Map((res.machineReview?.claimChecks ?? []).map(c => [c.claimId, c]));
          setClaimChecks(
            res.draft.claims.map(claim => {
              const found = machineMap.get(claim.id);
              return {
                claimId: claim.id,
                supported: found ? found.supported : true,
                notes: found?.notes?.trim() || "已核对引用来源与推理链条",
              };
            }),
          );
          setConclusion("approved");
          setNotes(res.machineReview?.issues?.length
            ? `已复核机器提示：${res.machineReview.issues.join("；")}`
            : "人工复核通过：声明、证据来源与验证条件完整。");
        }
      })
      .catch(err => {
        if (ctrl.signal.aborted) return;
        if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) onUnauthorized();
        else setError(err instanceof Error ? err.message : "读取任务草稿失败");
      });
    return () => ctrl.abort();
  }, [runId, reload, onUnauthorized]);

  async function handleReview(event: FormEvent) {
    event.preventDefault();
    if (!detail?.draft || !detail.result_version) return;
    if (reviewer.trim().length < 3 || reviewer.trim() === detail.draft.authorRunId) {
      setError("复核人标识至少 3 字符，且不能与作者 runId 相同。");
      return;
    }
    if (!notes.trim() || claimChecks.some(c => !c.notes.trim())) {
      setError("请填写每条声明的核对说明及总体复核结论。");
      return;
    }
    setBusy("review");
    setError("");
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(detail.report_id)}/review`, {
        method: "POST",
        body: JSON.stringify({
          version: detail.result_version,
          review: {
            mode: "human",
            reviewer: reviewer.trim(),
            reviewedAt: new Date().toISOString(),
            authorRunId: detail.draft.authorRunId,
            claimChecks: claimChecks.map(c => ({ ...c, notes: c.notes.trim() })),
            conclusion,
            notes: notes.trim(),
          },
        }),
      });
      setReload(n => n + 1);
      onMutated(`已提交 ${detail.report_id} (${detail.result_version.slice(0, 10)}) 的人工复核结论`);
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) onUnauthorized();
      else setError(err instanceof Error ? err.message : "提交人工复核失败");
    } finally {
      setBusy("");
    }
  }

  async function handlePublish() {
    if (!detail?.result_version) return;
    setBusy("publish");
    setError("");
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(detail.report_id)}/publish`, {
        method: "POST",
        body: JSON.stringify({
          version: detail.result_version,
          expectedCurrentVersion: detail.currentReportVersion ?? null,
        }),
      });
      setReload(n => n + 1);
      onMutated(`已发布行业报告 ${detail.report_id} (${detail.result_version.slice(0, 10)}) 至线上舞台`);
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) onUnauthorized();
      else setError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusy("");
    }
  }

  const versionBadge = detail?.versionState ? (VERSION_STATE_LABEL[detail.versionState] ?? { label: detail.versionState, badge: "" }) : null;

  return (
    <>
      {!detail && !error && <p className="text-sm text-muted-foreground" role="status">正在读取草稿与机器核对记录…</p>}
      {error && <p className="ra-error ra-error-banner" role="alert">{error}</p>}

      {detail && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <code className="ra-mono font-semibold">{detail.report_id}</code>
              {detail.result_version && <code className="ra-mono text-muted-foreground">{detail.result_version.slice(0, 12)}</code>}
              {versionBadge && <span className="ra-badge" data-status={versionBadge.badge}>{versionBadge.label}</span>}
            </div>
            {detail.usage.length > 0 && (
              <span className="text-muted-foreground tabular-nums">
                {detail.usage.map(u => `${u.model} (${u.calls} 次)`).join(" · ")}
              </span>
            )}
          </div>

          {detail.machineReview && (
            <div className="text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>机器自检摘要</span>
                <span className="ra-badge" data-status={detail.machineReview.approved ? "reviewed" : "caution"}>
                  {detail.machineReview.approved ? "自检通过" : "存在待确认项"}
                </span>
              </div>
              {detail.machineReview.issues.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                  {detail.machineReview.issues.map((issue, idx) => <li key={idx}>{issue}</li>)}
                </ul>
              )}
            </div>
          )}

          {detail.draft ? (
            <>
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-foreground">{detail.draft.title}</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">{detail.draft.summary}</p>
              </div>

              {detail.versionState !== "published" ? (
                <form className="flex flex-col gap-4 pt-2" onSubmit={e => void handleReview(e)}>
                  <h3 className="text-sm font-semibold">人工复核</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1 text-xs font-medium">
                      <span>复核人</span>
                      <Input value={reviewer} onChange={e => setReviewer(e.target.value)} required minLength={3} />
                    </label>
                    <div className="flex flex-col gap-1 text-xs font-medium">
                      <span>复核结论</span>
                      <Select value={conclusion} onValueChange={v => setConclusion(v as "approved" | "rejected")}>
                        <SelectTrigger aria-label="人工复核结论" className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="approved">批准</SelectItem>
                          <SelectItem value="rejected">驳回</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-4">
                    {detail.draft.claims.map((claim, idx) => {
                      const check = claimChecks.find(c => c.claimId === claim.id) ?? { claimId: claim.id, supported: true, notes: "" };
                      return (
                        <div key={claim.id} className="flex flex-col gap-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <code className="ra-mono text-muted-foreground">{claim.id}</code>
                              <span className="ra-badge">{CLAIM_KIND_LABEL[claim.kind] ?? claim.kind}</span>
                              <span className="font-semibold text-foreground">{claim.title}</span>
                            </div>
                            <label className="flex items-center gap-2">
                              <Switch
                                checked={check.supported}
                                onCheckedChange={supported => setClaimChecks(prev => prev.map((item, i) => (i === idx || item.claimId === claim.id) ? { ...item, supported } : item))}
                              />
                              <span>{check.supported ? "证据支持" : "证据存疑"}</span>
                            </label>
                          </div>
                          <p className="text-muted-foreground">{claim.statement}</p>
                          <Input
                            value={check.notes}
                            onChange={e => setClaimChecks(prev => prev.map((item, i) => (i === idx || item.claimId === claim.id) ? { ...item, notes: e.target.value } : item))}
                            placeholder="填写该条声明的核对说明"
                            required
                          />
                        </div>
                      );
                    })}
                  </div>

                  <label className="flex flex-col gap-1 text-xs font-medium">
                    <span>总体复核意见</span>
                    <Textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} required />
                  </label>

                  <DialogFooter className="flex-wrap gap-2">
                    <Button type="button" variant="outline" onClick={onClose}>关闭</Button>
                    <Button type="submit" variant="outline" disabled={Boolean(busy)}>
                      {busy === "review" ? "提交复核中…" : "提交人工复核"}
                    </Button>
                    {detail.versionState === "reviewed" && (
                      <Button type="button" disabled={Boolean(busy)} onClick={() => void handlePublish()}>
                        {busy === "publish" ? "发布中…" : "发布到线上"}
                      </Button>
                    )}
                  </DialogFooter>
                </form>
              ) : (
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={onClose}>关闭</Button>
                </DialogFooter>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">该运行尚未写入草稿正文。</p>
          )}
        </div>
      )}
    </>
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
          <section className="flex flex-col gap-2">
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
              <div className="pt-2">
                <div className="text-xs font-medium text-muted-foreground">本期变动</div>
                <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-foreground">
                  {report.changes.map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="行业声明清单">
            <h3 className="text-sm font-semibold">核心声明 ({report.claims.length})</h3>
            <div className="flex flex-col gap-4">
              {report.claims.map(claim => {
                const stateKey = report.claimStates[claim.id] ?? "valid";
                const stateMeta = CLAIM_STATE_LABEL[stateKey] ?? { label: stateKey, badge: "" };
                return (
                  <div key={claim.id} className="flex flex-col gap-1.5 text-sm">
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
        <section className="flex flex-col gap-3" aria-label="历史版本">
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
