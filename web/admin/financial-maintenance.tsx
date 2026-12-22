import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { FinancialStatementsInspector } from "./financial-statements-inspector";
import { useEffect, useRef, useState } from "react";
import { Check, ArrowDown2 as ChevronDown, Database, SearchNormal as FileSearch, History, Refresh as LoaderCircle, Refresh as RefreshCw, Xmark as X } from "reicon-react";
import type {
  FinancialMaintenanceActionResponse, FinancialMaintenanceCompanyDetail,
  FinancialMaintenanceCompanyList, FinancialMaintenanceTask,
} from "@/src/foundation/financials/maintenance-contract";
import { adminApi, AdminApiError } from "./admin-api";
import { fmtDateTime, getSessionStorage, isAdminUnauthorized, usePolling } from "./admin-utils";
import { FinancialQuarterSummary } from "./financial-quarter-summary";
import { FinancialUpdateHistory } from "./financial-update-history";
import { completeRequestId, pendingRequestId } from "./financial-maintenance-state";
import "./financial-maintenance.css";

type Action = "extract" | "analyze" | "reread" | "retry";
type Operation = { ticker: string; action: Action; retryTaskId?: string; accessionNumber?: string };
const actionLabels: Record<Action, string> = { extract: "更新财报数据", analyze: "生成财报分析", reread: "重新读取报告", retry: "重试更新" };
type Filing = { accession: string; form: string; filedAt: string; reportDate: string };
/** One entry per filing (a filing archives its primary document and exhibits separately), newest filing first. */
function filingsOf(detail: FinancialMaintenanceCompanyDetail): Filing[] {
  const byAccession = new Map<string, Filing>();
  for (const { source } of detail.documents) if (!byAccession.has(source.accessionNumber)) byAccession.set(source.accessionNumber, { accession: source.accessionNumber, form: source.form, filedAt: source.filedAt, reportDate: source.reportDate });
  return [...byAccession.values()].sort((a, b) => b.filedAt.localeCompare(a.filedAt) || b.accession.localeCompare(a.accession));
}
const filingLabel = (filing: Filing) => `${filing.filedAt} · ${filing.form}${filing.reportDate && filing.reportDate !== filing.filedAt ? ` · 期末 ${filing.reportDate}` : ""} · ${filing.accession}`;
const activeStatuses = new Set(["queued", "running", "cancel_requested"]);

export function FinancialMaintenance({
  onUnauthorized,
  onAuthenticated,
  onMutated,
  companyTicker,
}: {
  onUnauthorized: () => void;
  onAuthenticated: () => void;
  onMutated?: () => void;
  companyTicker: string;
}) {
  const ticker = companyTicker;
  const [environment, setEnvironment] = useState<FinancialMaintenanceCompanyList["environment"] | null>(null);
  const [detail, setDetail] = useState<FinancialMaintenanceCompanyDetail | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [envRefresh, setEnvRefresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mutation, setMutation] = useState("");
  const [operation, setOperation] = useState<Operation | null>(null);
  const [rereadAccession, setRereadAccession] = useState("");
  const mutationLock = useRef(false);
  const mounted = useRef(true);
  const unauthorized = useRef(onUnauthorized);
  const authenticated = useRef(onAuthenticated);
  useEffect(() => { unauthorized.current = onUnauthorized; authenticated.current = onAuthenticated; }, [onUnauthorized, onAuthenticated]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void adminApi<FinancialMaintenanceCompanyList>("financials/companies", { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setEnvironment(result.environment);
      authenticated.current();
      if (!result.companies.length) setLoading(false);
    }).catch((err: Error) => {
      if (controller.signal.aborted) return;
      if (isAdminUnauthorized(err)) unauthorized.current();
      else { setError(err.message); setLoading(false); }
    });
    return () => controller.abort();
  }, [envRefresh]);

  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    void adminApi<FinancialMaintenanceCompanyDetail>(`financials/companies/${ticker}`, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setDetail(result);
    }).catch((err: Error) => {
      if (controller.signal.aborted) return;
      if (isAdminUnauthorized(err)) unauthorized.current();
      else setError(err.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [ticker, refresh]);

  usePolling(() => {
    if (!mutationLock.current) setRefresh(value => value + 1);
  }, 10_000);

  function requestRefresh() { setError(""); setRefresh(value => value + 1); setEnvRefresh(value => value + 1); }

  async function performOperation() {
    if (!operation || mutationLock.current) return;
    const current = operation;
    const key = `${current.ticker}:${current.action}:${current.retryTaskId ?? ""}:${current.accessionNumber ?? ""}`;
    const requestId = pendingRequestId(key, getSessionStorage());
    mutationLock.current = true; setMutation(key); setError("");
    try {
      const result = await adminApi<FinancialMaintenanceActionResponse>(`financials/companies/${current.ticker}/actions`, {
        method: "POST", headers: { "idempotency-key": requestId }, body: JSON.stringify({ ...current, requestId }),
      });
      completeRequestId(key, getSessionStorage());
      if (!mounted.current) return;
      setOperation(null);
      setDetail(previous => previous ? { ...previous, tasks: [result.task, ...previous.tasks.filter(task => task.id !== result.task.id)] } : previous);
      setNotice(result.reused ? "更新进行中" : "更新已开始");
      setRefresh(value => value + 1); setEnvRefresh(value => value + 1);
      onMutated?.();
    } catch (err) {
      if (!mounted.current) return;
      if (isAdminUnauthorized(err)) unauthorized.current();
      else {
        const definiteRejection = err instanceof AdminApiError && err.status >= 400 && err.status < 500;
        if (definiteRejection) completeRequestId(key, getSessionStorage());
        setError(`${(err as Error).message}${definiteRejection ? "" : " · 状态未确认"}`);
        setRefresh(value => value + 1);
      }
    } finally {
      mutationLock.current = false;
      if (mounted.current) setMutation("");
    }
  }

  async function cancelTask(task: FinancialMaintenanceTask) {
    if (mutationLock.current) return;
    mutationLock.current = true; setMutation(task.id); setError("");
    try {
      const result = await adminApi<{ task: FinancialMaintenanceTask }>(`financials/tasks/${task.id}/cancel`, { method: "POST", body: "{}" });
      if (!mounted.current) return;
      setDetail(previous => previous ? { ...previous, tasks: previous.tasks.map(item => item.id === task.id ? result.task : item) } : previous);
      setNotice(result.task.status === "cancelled" ? "已停止" : "停止中");
      setRefresh(value => value + 1);
      onMutated?.();
    } catch (err) {
      if (!mounted.current) return;
      if (isAdminUnauthorized(err)) unauthorized.current();
      else setError((err as Error).message);
    } finally { mutationLock.current = false; if (mounted.current) setMutation(""); }
  }

  const activeTask = detail?.tasks.find(task => activeStatuses.has(task.status));
  const canAnalyze = Boolean(environment?.aiEnabled && environment.workflowAvailable);
  const filings = detail ? filingsOf(detail) : [];
  const rereadFiling = filings.find(filing => filing.accession === rereadAccession) ?? filings[0];
  const operationFiling = operation?.accessionNumber ? filings.find(filing => filing.accession === operation.accessionNumber) : undefined;

  return <div className="fm-workspace">
    <div className="min-w-0">
      <div className="fm-detail" aria-busy={loading}>
        {notice && <div className="ra-notice fm-notice" role="status"><Check size={18} strokeWidth={1.5} />{notice}<button aria-label="关闭" onClick={() => setNotice("")}><X size={18} strokeWidth={1.5} /></button></div>}
        {error && <div className="ra-error ra-error-banner" role="alert">{error}<button onClick={requestRefresh}>重新加载</button></div>}
        {loading && !detail ? <div className="ra-empty" role="status"><LoaderCircle className="ra-spin" />加载中</div> : detail ? <>
          <header className="fm-company-header">
            <div><h2>{detail.company.name || ticker}{detail.company.name && detail.company.name !== ticker && <span>{ticker}</span>}</h2><p>{detail.company.lastUpdatedAt ? `最近更新 ${fmtDateTime(detail.company.lastUpdatedAt, { format: "ymdhm", fallback: "时间未知" })}` : "无数据"}</p></div>
            <div className="fm-actions">
              <button className="ra-primary" disabled={!!mutation || !!activeTask || !environment} onClick={() => setOperation({ ticker, action: "extract" })}>{activeTask ? <LoaderCircle className="ra-spin" size={18} strokeWidth={1.5} /> : <RefreshCw size={18} strokeWidth={1.5} />}{activeTask ? "更新中" : "更新数据"}</button>
              <button className="fm-button" onClick={() => setHistoryOpen(true)}><History size={18} strokeWidth={1.5} />{activeTask ? "查看进度" : "更新记录"}</button>
            </div>
          </header>
          <FinancialStatementsInspector key={`statements:${ticker}`} ticker={ticker} documents={detail.documents} onUnauthorized={() => unauthorized.current()} onRequestUpdate={activeTask || mutation ? undefined : () => setOperation({ ticker, action: "extract" })} />
          {filings.length > 0 && <div className="fm-reread"><label htmlFor="fm-reread-filing">重新读取单份报告</label><Select value={rereadFiling?.accession ?? ""} onValueChange={setRereadAccession}><SelectTrigger id="fm-reread-filing" className="min-w-0 max-w-md"><SelectValue /></SelectTrigger><SelectContent>{filings.map(filing => <SelectItem key={filing.accession} value={filing.accession}>{filingLabel(filing)}</SelectItem>)}</SelectContent></Select><button className="fm-button" disabled={!!mutation || !!activeTask || !rereadFiling} onClick={() => rereadFiling && setOperation({ ticker, action: "reread", accessionNumber: rereadFiling.accession })}><RefreshCw size={18} strokeWidth={1.5} />重新读取</button></div>}
          <details className="fm-summary" key={`summary:${ticker}`}><summary><span>季度摘要</span><ChevronDown size={18} strokeWidth={1.5} /></summary><FinancialQuarterSummary periods={detail.periods} /></details>
          {canAnalyze && <div className="fm-analysis-action"><button className="ra-text-button" disabled={!!mutation || !!activeTask} onClick={() => setOperation({ ticker, action: "analyze" })}><FileSearch size={18} strokeWidth={1.5} />生成财报分析</button></div>}
          <FinancialUpdateHistory open={historyOpen} onClose={() => setHistoryOpen(false)} tasks={detail.tasks} ticker={ticker} busy={!!mutation} hasActiveTask={!!activeTask} onRetry={task => setOperation({ ticker, action: "retry", retryTaskId: task.id })} onCancel={task => void cancelTask(task)} />
        </> : <div className="ra-empty"><Database size={18} strokeWidth={1.5} /><h3>{error ? "加载失败" : "未选择公司"}</h3></div>}
      </div>
    </div>
    {!detail && !loading && <Button variant="outline" disabled={!!mutation} onClick={() => setOperation({ ticker, action: "extract" })}>采集所选公司财报</Button>}
    <Dialog open={Boolean(operation)} onOpenChange={open => { if (!open && !mutation) setOperation(null); }}>
      <DialogContent className="sm:max-w-md" showCloseButton={!mutation} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{operation ? `${actionLabels[operation.action]} · ${operation.ticker}？` : ""}</DialogTitle>
        </DialogHeader>
        {operation?.accessionNumber && <p className="fm-confirm-filing text-sm text-muted-foreground">{operationFiling ? filingLabel(operationFiling) : operation.accessionNumber}</p>}
        {error && <p className="ra-error" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={!!mutation} onClick={() => setOperation(null)}>取消</Button>
          <Button type="button" disabled={!!mutation} onClick={() => void performOperation()}>
            {mutation && <LoaderCircle className="ra-spin" size={16} strokeWidth={1.5} />}
            {mutation ? "提交中" : "确认"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
