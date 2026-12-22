import { Play, Undo } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { TabsContent } from "@/web/shared/ui/tabs";
import type { MacroAdminStatusResponse } from "@/src/agents/market/macro/contract";
import type { PublicReportSummary } from "@/src/agents/market/shared/contract";
import { fmtDateTime } from "./admin-utils";
import {
  PUBLIC_RESEARCH_FRESHNESS_LABEL,
  PublicResearchRunsTable,
  type PublicResearchRunRow,
} from "./public-research-shared";

export function MacroOpsTab({
  status,
  researchRuns,
  researchReports,
  currentVersionByReport,
  triggering,
  actionBusy,
  onTriggerRun,
  onStopRun,
  onReadReport,
  onRestoreReport,
  onRequestWithdraw,
}: {
  status: MacroAdminStatusResponse | null;
  researchRuns: PublicResearchRunRow[];
  researchReports: PublicReportSummary[];
  currentVersionByReport: Map<string, string>;
  triggering: boolean;
  actionBusy: string;
  onTriggerRun: () => void;
  onStopRun: (runId: string) => void;
  onReadReport: (target: { reportId: string; version: string; title: string; type?: "macro" }) => void;
  onRestoreReport: (reportId: string, version: string) => void;
  onRequestWithdraw: (report: PublicReportSummary) => void;
}) {
  return (
        <TabsContent value="ops" className="space-y-6 pt-3">
          <section className="flex flex-col gap-3" aria-label="宏观硬数据同步记录">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">硬数据同步记录 ({status?.recentRuns.length ?? 0})</h3>
              <Button size="sm" onClick={onTriggerRun} disabled={triggering}>
                <Play className="mr-1.5 h-3.5 w-3.5" />
                {triggering ? "启动研究中..." : "手动触发 Pi 宏观研判"}
              </Button>
            </div>
            <div className="min-w-0 overflow-x-auto" tabIndex={0}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run ID</TableHead>
                    <TableHead>触发</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className="text-right">序列/点位</TableHead>
                    <TableHead>快照 / 研判单</TableHead>
                    <TableHead>开始时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(status?.recentRuns ?? []).map(run => (
                    <TableRow key={run.runId}>
                      <TableCell className="font-mono text-xs">{run.runId}</TableCell>
                      <TableCell className="text-xs">{run.triggerType}</TableCell>
                      <TableCell className="text-xs">{run.status}{run.error ? ` (${run.error.slice(0, 40)})` : ""}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{run.seriesSynced} / {run.pointsUpserted}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {run.snapshotId ?? "--"} {run.scheduledReportId ? `→ ${run.scheduledReportId}` : ""}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">{fmtDateTime(run.startedAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>

          <section className="flex flex-col gap-3" aria-label="宏观公开发研判任务">
            <h3 className="text-sm font-semibold">宏观公开发研判任务 ({researchRuns.length})</h3>
            <PublicResearchRunsTable
              runs={researchRuns}
              emptyText="暂无宏观研判运行记录"
              busyKey={actionBusy}
              onStop={onStopRun}
            />
          </section>

          <section className="flex flex-col gap-3" aria-label="宏观历史版本管理">
            <h3 className="text-sm font-semibold">报告版本 ({researchReports.length})</h3>
            {researchReports.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无已发布宏观研究版本</p>
            ) : (
              <div className="min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="min-w-[48rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">报告 ID / 版本</TableHead>
                      <TableHead scope="col">标题</TableHead>
                      <TableHead scope="col">状态</TableHead>
                      <TableHead scope="col">发布时间</TableHead>
                      <TableHead scope="col">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {researchReports.map(report => {
                      const isCurrent = currentVersionByReport.get(report.reportId) === report.version;
                      const fresh = PUBLIC_RESEARCH_FRESHNESS_LABEL[report.freshnessStatus] ?? { label: report.freshnessStatus, badge: "" };
                      return (
                        <TableRow key={`${report.reportId}:${report.version}`}>
                          <TableCell>
                            <div className="flex flex-col">
                              <code className="ra-mono text-xs font-semibold">{report.reportId}</code>
                              <code className="ra-mono text-xs text-muted-foreground">{report.version.slice(0, 12)}</code>
                            </div>
                          </TableCell>
                          <TableCell className="max-w-sm">
                            <span className="line-clamp-2 text-xs text-foreground">{report.title}</span>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <span className="ra-badge" data-status={fresh.badge}>{fresh.label}</span>
                              {isCurrent && <span className="ra-badge" data-status="reviewed">当前线上</span>}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs">{fmtDateTime(report.publishedAt)}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => onReadReport({ reportId: report.reportId, version: report.version, title: report.title })}
                              >
                                阅读全文
                              </Button>
                              {!isCurrent && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={Boolean(actionBusy)}
                                  onClick={() => onRestoreReport(report.reportId, report.version)}
                                >
                                  {actionBusy === `restore:${report.reportId}:${report.version}` ? "恢复中…" : "恢复"}
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(actionBusy)}
                                onClick={() => onRequestWithdraw(report)}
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
          </section>
        </TabsContent>
  );
}
