import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { TabsContent } from "@/web/shared/ui/tabs";
import type { MacroAdminStatusResponse } from "@/src/foundation/macro/contract";
import { fmtDateTime } from "./admin-utils";

/** Pure deterministic macro data sync history (Macro Research Agent removed). */
export function MacroOpsTab({
  status,
}: {
  status: MacroAdminStatusResponse | null;
}) {
  return (
    <TabsContent value="ops" className="space-y-6 pt-3">
      <section className="flex flex-col gap-3" aria-label="宏观硬数据同步记录">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">硬数据同步记录 ({status?.recentRuns.length ?? 0})</h3>
          <span className="text-xs text-muted-foreground">宏观分析 Agent 已移除，当前仅保留确定性指标采集与监控数据</span>
        </div>
        <div className="min-w-0 overflow-x-auto" tabIndex={0}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Run ID</TableHead>
                <TableHead>触发</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">序列 / 点位</TableHead>
                <TableHead>快照 ID</TableHead>
                <TableHead>开始时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(status?.recentRuns ?? []).map((run) => (
                <TableRow key={run.runId}>
                  <TableCell className="font-mono text-xs">{run.runId}</TableCell>
                  <TableCell className="text-xs">{run.triggerType}</TableCell>
                  <TableCell className="text-xs">{run.status}{run.error ? ` (${run.error.slice(0, 40)})` : ""}</TableCell>
                  <TableCell className="text-right text-xs tabular-nums">{run.seriesSynced} / {run.pointsUpserted}</TableCell>
                  <TableCell className="font-mono text-xs">{run.snapshotId ?? "--"}</TableCell>
                  <TableCell className="text-xs tabular-nums">{fmtDateTime(run.startedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </TabsContent>
  );
}
