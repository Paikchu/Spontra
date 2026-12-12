import type { FormEvent, ReactNode } from "react";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Textarea } from "@/web/shared/ui/textarea";
import type { PublicReportSummary } from "@/src/agents/market/shared/contract";
import { adminApi } from "./admin-api";
import { fmtDateTime } from "./admin-utils";

export type PublicResearchRunRow = {
  run_id: string;
  report_id: string;
  report_type?: string | null;
  industry_id?: string | null;
  state: string;
  result_version: string | null;
  error: string | null;
  calls_reserved: number;
  max_calls: number;
  max_tokens?: number;
  created_at?: string;
  updated_at: string;
};

export const MACRO_REGIME_ZH: Record<string, string> = {
  goldilocks: "温和增长低通胀",
  reflation: "再通胀扩张",
  stagflation: "滞胀压力",
  recession_risk: "衰退防御",
  neutral_transition: "中性换挡",
};

export const LIQUIDITY_REGIME_ZH: Record<string, string> = {
  risk_on_easing: "流动性净释放",
  neutral_mixed: "流动性分化",
  tightening_fragile: "流动性收紧",
  deleveraging_stress: "去杠杆承压",
  unavailable: "暂无数据",
};

export const PUBLIC_RESEARCH_RUN_STATE: Record<string, { label: string; badge: string }> = {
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

export const PUBLIC_RESEARCH_FRESHNESS_LABEL: Record<string, { label: string; badge: string }> = {
  valid: { label: "有效", badge: "reviewed" },
  updating: { label: "更新中", badge: "processing" },
  review_required: { label: "待复核", badge: "caution" },
  stale: { label: "已过期", badge: "caution" },
  unavailable: { label: "不可用", badge: "failed" },
};

export function stopPublicResearchRun(runId: string) {
  return adminApi(`public-research/runs/${encodeURIComponent(runId)}/stop`, {
    method: "POST",
    body: "{}",
  });
}

export function restorePublicResearchReport(reportId: string, version: string) {
  return adminApi(`public-research/reports/${encodeURIComponent(reportId)}/restore`, {
    method: "POST",
    body: JSON.stringify({ version }),
  });
}

export function withdrawPublicResearchReport(reportId: string, version: string, reason: string) {
  return adminApi(`public-research/reports/${encodeURIComponent(reportId)}/withdraw`, {
    method: "POST",
    body: JSON.stringify({ version, reason }),
  });
}

export function PublicResearchRunsTable<T extends PublicResearchRunRow>({
  runs,
  emptyText,
  busyKey,
  onStop,
  extraActions,
  tableMinWidthClass = "min-w-[46rem]",
}: {
  runs: readonly T[];
  emptyText: string;
  busyKey: string;
  onStop: (runId: string) => void;
  extraActions?: (run: T) => ReactNode;
  tableMinWidthClass?: string;
}) {
  if (runs.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  }
  return (
    <div className="min-w-0 overflow-x-auto" tabIndex={0}>
      <Table className={`${tableMinWidthClass} tabular-nums`}>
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
            const st = PUBLIC_RESEARCH_RUN_STATE[run.state] ?? { label: run.state, badge: "" };
            const active = run.state === "queued" || run.state === "running";
            const extra = extraActions?.(run);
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
                <TableCell><span className="ra-badge" data-status={st.badge}>{st.label}</span></TableCell>
                <TableCell>{run.calls_reserved} / {run.max_calls}</TableCell>
                <TableCell>
                  {run.result_version ? <code className="ra-mono text-xs">{run.result_version.slice(0, 12)}</code> : "—"}
                </TableCell>
                <TableCell className="max-w-xs">
                  {run.error ? <span className="ra-error break-words text-xs">{run.error}</span> : "—"}
                </TableCell>
                <TableCell className="text-xs">{fmtDateTime(run.updated_at, { format: "mdhms" })}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    {extra}
                    {active && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(busyKey)}
                        onClick={() => onStop(run.run_id)}
                      >
                        {busyKey === `stop:${run.run_id}` ? "停止中…" : "停止"}
                      </Button>
                    )}
                    {!extra && !active && "—"}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export function WithdrawReportDialog({
  target,
  title,
  placeholder,
  reason,
  onReasonChange,
  busyKey,
  onClose,
  onSubmit,
}: {
  target: PublicReportSummary | null;
  title: string;
  placeholder: string;
  reason: string;
  onReasonChange: (value: string) => void;
  busyKey: string;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {target ? `${target.reportId} · ${target.version.slice(0, 12)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={onSubmit}>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            撤回原因
            <Textarea
              rows={3}
              required
              value={reason}
              onChange={e => onReasonChange(e.target.value)}
              placeholder={placeholder}
            />
          </label>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={onClose}>取消</Button>
            <Button variant="destructive" type="submit" disabled={!reason.trim() || Boolean(busyKey)}>
              {busyKey.startsWith("withdraw:") ? "撤回中…" : "确认撤回"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
