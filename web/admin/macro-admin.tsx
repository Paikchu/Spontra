import { useCallback, useEffect, useMemo, useState } from "react";
import { Play, Refresh as RefreshCw } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  MacroAdminStatusResponse,
  MacroHarnessConfig,
  MacroPillar,
} from "@/src/agents/market/macro/contract";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";

const PILLARS: Array<{ id: "all" | MacroPillar; label: string }> = [
  { id: "all", label: "全部支柱" },
  { id: "growth", label: "增长" },
  { id: "inflation", label: "通胀" },
  { id: "rates", label: "利率曲线" },
  { id: "credit", label: "信用与 ERP" },
  { id: "fx_commodities", label: "汇率大宗" },
  { id: "policy", label: "货币财政" },
];

const REGIME_ZH: Record<string, string> = {
  goldilocks: "温和增长低通胀",
  reflation: "再通胀扩张",
  stagflation: "滞胀压力",
  recession_risk: "衰退防御",
  neutral_transition: "中性换挡",
};

const fmtPct = (v: number | null | undefined, digits = 2) =>
  typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : "--";

export function MacroAdmin({
  onUnauthorized,
  onAuthenticated,
}: {
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const activeRef = usePageActive();
  const [status, setStatus] = useState<MacroAdminStatusResponse | null>(null);
  const [draftConfig, setDraftConfig] = useState<MacroHarnessConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [pillarFilter, setPillarFilter] = useState<"all" | MacroPillar>("all");
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
      onUnauthorized?.();
    }
    setError(err instanceof Error ? err.message : String(err));
  }, [onUnauthorized]);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi<MacroAdminStatusResponse>("/api/admin/macro/status");
      onAuthenticated?.();
      setStatus(res);
      setDraftConfig(res.config);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  }, [handleApiError, onAuthenticated]);

  useEffect(() => {
    if (activeRef.current) void loadStatus();
  }, [activeRef, loadStatus]);

  useOnReturn(() => {
    void loadStatus();
  });

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setBanner(null);
    try {
      const res = await adminApi<{ snapshotId: string; seriesSynced: number; pointsUpserted: number; materialityDiff: { isMaterial: boolean } }>("/api/admin/macro/sync", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setBanner(`同步完成：${res.seriesSynced} 项序列，更新 ${res.pointsUpserted} 条点位，快照 ${res.snapshotId}（${res.materialityDiff.isMaterial ? "重大变动" : "非重大漂移"}）`);
      await loadStatus();
    } catch (err) {
      handleApiError(err);
    } finally {
      setSyncing(false);
    }
  };

  const handleTriggerRun = async () => {
    setTriggering(true);
    setError(null);
    setBanner(null);
    try {
      const res = await adminApi<{ reportId: string; runId: string }>("/api/admin/macro/trigger-run", {
        method: "POST",
        body: JSON.stringify({ reason: "Admin triggered macro & valuation anchor research", force: true }),
      });
      setBanner(`已触发双路宏观研究：${res.reportId} (${res.runId})`);
      await loadStatus();
    } catch (err) {
      handleApiError(err);
    } finally {
      setTriggering(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!draftConfig) return;
    setSavingConfig(true);
    setError(null);
    setBanner(null);
    try {
      await adminApi("/api/admin/macro/harness-config", {
        method: "POST",
        body: JSON.stringify(draftConfig),
      });
      setBanner("已保存偏克制宏观策略与重要度阈值配置。");
      await loadStatus();
    } catch (err) {
      handleApiError(err);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleSeries = async (seriesId: string, enabled: boolean) => {
    setError(null);
    try {
      await adminApi(`/api/admin/macro/series/${encodeURIComponent(seriesId)}/toggle`, {
        method: "POST",
        body: JSON.stringify({ enabled }),
      });
      await loadStatus();
    } catch (err) {
      handleApiError(err);
    }
  };

  const filteredSeries = useMemo(() => {
    const items = status?.series ?? [];
    if (pillarFilter === "all") return items;
    return items.filter(s => s.pillar === pillarFilter);
  }, [status, pillarFilter]);

  const pack = status?.valuationPack ?? null;
  const snap = status?.latestSnapshot ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">
            {snap ? `最新快照 ${snap.asOf} · ${REGIME_ZH[snap.regime] ?? snap.regime} (${Math.round(snap.regimeConfidence * 100)}%) · 锚点哈希 ${snap.materialAnchorHash}` : "尚无冻结宏观快照"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadStatus()} disabled={loading}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleSync()} disabled={syncing}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {syncing ? "同步硬数据中..." : "同步宏观硬数据"}
          </Button>
          <Button size="sm" onClick={() => void handleTriggerRun()} disabled={triggering}>
            <Play className="mr-1.5 h-3.5 w-3.5" />
            {triggering ? "启动研究中..." : "手动触发 Pi 宏观研判"}
          </Button>
        </div>
      </div>

      {error ? <div className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-600">{error}</div> : null}
      {banner ? <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-700">{banner}</div> : null}

      {pack ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">10Y 无风险锚</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPct(pack.discountAnchors.riskFree10y)}</div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">10Y TIPS 实际利率</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPct(pack.discountAnchors.realRate10y)}</div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">隐含 ERP ({pack.discountAnchors.erpSource})</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPct(pack.discountAnchors.impliedErp)}</div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">HY / BBB 信用利差</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">
              {pack.discountAnchors.hyOasBps != null ? `${Math.round(pack.discountAnchors.hyOasBps)}` : "--"} / {pack.discountAnchors.bbbOasBps != null ? `${Math.round(pack.discountAnchors.bbbOasBps)}` : "--"} bps
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">长期名义增长锚</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPct(pack.growthAnchors.longRunNominalGrowth)}</div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">永续增长护栏上限</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{fmtPct(pack.growthAnchors.terminalGrowthCeiling)}</div>
          </div>
        </div>
      ) : null}

      <Tabs defaultValue="series">
        <TabsList>
          <TabsTrigger value="series">确定性序列账本 ({status?.series.length ?? 0})</TabsTrigger>
          <TabsTrigger value="gate">偏克制阈值与调度策略</TabsTrigger>
          <TabsTrigger value="runs">同步与调度记录 ({status?.recentRuns.length ?? 0})</TabsTrigger>
        </TabsList>

        <TabsContent value="series" className="space-y-3 pt-3">
          <div className="flex flex-wrap gap-2">
            {PILLARS.map(p => (
              <Button
                key={p.id}
                variant={pillarFilter === p.id ? "default" : "outline"}
                size="sm"
                onClick={() => setPillarFilter(p.id)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>启用</TableHead>
                  <TableHead>支柱</TableHead>
                  <TableHead>指标</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead className="text-right">最新值</TableHead>
                  <TableHead className="text-right">变动</TableHead>
                  <TableHead className="text-right">3Y Z-Score</TableHead>
                  <TableHead>日期</TableHead>
                  <TableHead>状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSeries.map(row => (
                  <TableRow key={row.seriesId}>
                    <TableCell>
                      <Switch checked={row.enabled} onCheckedChange={v => void handleToggleSeries(row.seriesId, v)} />
                    </TableCell>
                    <TableCell className="text-xs">{row.pillar}</TableCell>
                    <TableCell>
                      <div className="font-medium text-sm">{row.titleZh}</div>
                      <div className="text-xs text-muted-foreground">{row.seriesId}</div>
                    </TableCell>
                    <TableCell className="text-xs">{row.sourceName}</TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {row.latestValue != null ? `${row.latestValue.toFixed(2)} ${row.unit}` : "--"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {row.deltaAbs != null ? `${row.deltaAbs >= 0 ? "+" : ""}${row.deltaAbs.toFixed(2)}` : "--"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      {row.zScore3y != null ? row.zScore3y.toFixed(2) : "--"}
                    </TableCell>
                    <TableCell className="text-xs">{row.latestDate ?? "--"}</TableCell>
                    <TableCell className="text-xs">{row.lastError ? `err: ${row.lastError.slice(0, 32)}` : row.status}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="gate" className="space-y-4 pt-3">
          {draftConfig ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-3 rounded-lg border p-4">
                <h3 className="font-medium">克制调度与冷却窗口</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用宏观自动同步与调度</span>
                  <Switch
                    checked={draftConfig.enabled}
                    onCheckedChange={v => setDraftConfig({ ...draftConfig, enabled: v })}
                  />
                </div>
                <label className="block space-y-1 text-sm">
                  <span>Telemetry 同步间隔（分钟）</span>
                  <Input
                    type="number"
                    value={draftConfig.telemetrySyncIntervalMinutes}
                    onChange={e => setDraftConfig({ ...draftConfig, telemetrySyncIntervalMinutes: Number(e.target.value) || 360 })}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>周度研判周期（小时）</span>
                  <Input
                    type="number"
                    value={draftConfig.researchCadenceHours}
                    onChange={e => setDraftConfig({ ...draftConfig, researchCadenceHours: Number(e.target.value) || 168 })}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>最小冷却时间（小时）</span>
                  <Input
                    type="number"
                    value={draftConfig.researchCooldownHours}
                    onChange={e => setDraftConfig({ ...draftConfig, researchCooldownHours: Number(e.target.value) || 120 })}
                  />
                </label>
              </div>

              <div className="space-y-3 rounded-lg border p-4">
                <h3 className="font-medium">估值级联失效重要度闸门 (Materiality Gate)</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用重要度过滤（微小漂移不触发估值重算）</span>
                  <Switch
                    checked={draftConfig.materialityGate.enabled}
                    onCheckedChange={v => setDraftConfig({ ...draftConfig, materialityGate: { ...draftConfig.materialityGate, enabled: v } })}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>10Y 无风险阈值 (bps)</span>
                    <Input
                      type="number"
                      value={draftConfig.materialityGate.riskFree10yBps}
                      onChange={e => setDraftConfig({ ...draftConfig, materialityGate: { ...draftConfig.materialityGate, riskFree10yBps: Number(e.target.value) || 50 } })}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>隐含 ERP 阈值 (bps)</span>
                    <Input
                      type="number"
                      value={draftConfig.materialityGate.impliedErpBps}
                      onChange={e => setDraftConfig({ ...draftConfig, materialityGate: { ...draftConfig.materialityGate, impliedErpBps: Number(e.target.value) || 50 } })}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>HY OAS 阈值 (bps)</span>
                    <Input
                      type="number"
                      value={draftConfig.materialityGate.hyOasBps}
                      onChange={e => setDraftConfig({ ...draftConfig, materialityGate: { ...draftConfig.materialityGate, hyOasBps: Number(e.target.value) || 100 } })}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>长期名义增长阈值 (bps)</span>
                    <Input
                      type="number"
                      value={draftConfig.materialityGate.longRunNominalGrowthBps}
                      onChange={e => setDraftConfig({ ...draftConfig, materialityGate: { ...draftConfig.materialityGate, longRunNominalGrowthBps: Number(e.target.value) || 40 } })}
                    />
                  </label>
                </div>
                <Button onClick={() => void handleSaveConfig()} disabled={savingConfig}>
                  {savingConfig ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="runs" className="pt-3">
          <div className="rounded-lg border">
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
                    <TableCell className="text-right text-xs">{run.seriesSynced} / {run.pointsUpserted}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {run.snapshotId ?? "--"} {run.scheduledReportId ? `→ ${run.scheduledReportId}` : ""}
                    </TableCell>
                    <TableCell className="text-xs">{run.startedAt}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
