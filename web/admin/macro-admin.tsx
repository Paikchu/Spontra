import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Play, Refresh as RefreshCw, Undo, Warning as AlertTriangle } from "reicon-react";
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
import type { PublicReportSummary, PublicResearchList } from "@/src/agents/market/shared/contract";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import {
  LIQUIDITY_REGIME_ZH,
  MACRO_REGIME_ZH,
  PUBLIC_RESEARCH_FRESHNESS_LABEL,
  PublicResearchRunsTable,
  WithdrawReportDialog,
  restorePublicResearchReport,
  stopPublicResearchRun,
  withdrawPublicResearchReport,
  type PublicResearchRunRow,
} from "./public-research-shared";

const PILLARS: Array<{ id: "all" | MacroPillar; label: string }> = [
  { id: "all", label: "全部支柱" },
  { id: "growth", label: "增长" },
  { id: "inflation", label: "通胀" },
  { id: "rates", label: "利率曲线" },
  { id: "credit", label: "信用与 ERP" },
  { id: "fx_commodities", label: "汇率大宗" },
  { id: "policy", label: "货币财政" },
  { id: "liquidity", label: "流动性通道" },
  { id: "positioning", label: "杠杆仓位" },
];

function fetchMacroStatus() {
  return Promise.all([
    adminApi<MacroAdminStatusResponse>("macro/status"),
    adminApi<PublicResearchRunRow[]>("public-research/runs?type=macro&limit=30").catch(() => []),
    adminApi<PublicResearchList>("public-research/reports?type=macro&history=all").catch(() => ({ status: "unavailable" as const, reports: [] })),
  ]);
}

export function MacroAdmin({
  onUnauthorized,
  onAuthenticated,
  onMutated,
}: {
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
  onMutated?: () => void;
}) {
  const [status, setStatus] = useState<MacroAdminStatusResponse | null>(null);
  const [researchRuns, setResearchRuns] = useState<PublicResearchRunRow[]>([]);
  const [researchReports, setResearchReports] = useState<PublicReportSummary[]>([]);
  const [draftConfig, setDraftConfig] = useState<MacroHarnessConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [actionBusy, setActionBusy] = useState("");
  const [pillarFilter, setPillarFilter] = useState<"all" | MacroPillar>("all");
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<PublicReportSummary | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");

  const handleApiError = useCallback((err: unknown) => {
    if (isAdminUnauthorized(err)) {
      onUnauthorized?.();
    }
    setError(err instanceof Error ? err.message : String(err));
  }, [onUnauthorized]);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, runsRes, reportsRes] = await fetchMacroStatus();
      onAuthenticated?.();
      setStatus(res);
      setResearchRuns(runsRes);
      setResearchReports(reportsRes.reports);
      setDraftConfig(res.config);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  }, [handleApiError, onAuthenticated]);

  useEffect(() => {
    let cancelled = false;
    void fetchMacroStatus()
      .then(([res, runsRes, reportsRes]) => {
        if (cancelled) return;
        onAuthenticated?.();
        setStatus(res);
        setResearchRuns(runsRes);
        setResearchReports(reportsRes.reports);
        setDraftConfig(res.config);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) handleApiError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [handleApiError, onAuthenticated]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setBanner(null);
    try {
      const res = await adminApi<{ snapshotId: string; seriesSynced: number; pointsUpserted: number; materialityDiff: { isMaterial: boolean } }>("macro/sync", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setBanner(`同步完成：${res.seriesSynced} 项序列，更新 ${res.pointsUpserted} 条点位，快照 ${res.snapshotId}（${res.materialityDiff.isMaterial ? "重大变动" : "非重大漂移"}）`);
      await loadStatus();
      onMutated?.();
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
      const res = await adminApi<{ reportId: string; runId: string }>("macro/trigger-run", {
        method: "POST",
        body: JSON.stringify({ reason: "Admin triggered macro & valuation anchor research", force: true }),
      });
      setBanner(`已触发双路宏观研究：${res.reportId} (${res.runId})`);
      await loadStatus();
      onMutated?.();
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
      await adminApi("macro/harness-config", {
        method: "POST",
        body: JSON.stringify(draftConfig),
      });
      setBanner("已保存偏克制宏观策略与重要度阈值配置。");
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleSeries = async (seriesId: string, enabled: boolean) => {
    setError(null);
    try {
      await adminApi(`macro/series/${encodeURIComponent(seriesId)}/toggle`, {
        method: "POST",
        body: JSON.stringify({ enabled }),
      });
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleStopResearchRun = async (runId: string) => {
    setActionBusy(`stop:${runId}`);
    setError(null);
    setBanner(null);
    try {
      await stopPublicResearchRun(runId);
      setBanner(`已停止宏观研判任务 ${runId}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const handleRestoreReport = async (reportId: string, version: string) => {
    setActionBusy(`restore:${reportId}:${version}`);
    setError(null);
    setBanner(null);
    try {
      await restorePublicResearchReport(reportId, version);
      setBanner(`已恢复宏观报告 ${reportId} 至版本 ${version.slice(0, 10)}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const submitWithdraw = async (event: FormEvent) => {
    event.preventDefault();
    if (!withdrawTarget) return;
    const reason = withdrawReason.trim();
    if (!reason) return;
    setActionBusy(`withdraw:${withdrawTarget.reportId}`);
    setError(null);
    setBanner(null);
    try {
      await withdrawPublicResearchReport(withdrawTarget.reportId, withdrawTarget.version, reason);
      const label = `${withdrawTarget.reportId} (${withdrawTarget.version.slice(0, 10)})`;
      setWithdrawTarget(null);
      setWithdrawReason("");
      setBanner(`已撤回宏观报告 ${label}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const filteredSeries = useMemo(() => {
    const items = status?.series ?? [];
    if (pillarFilter === "all") return items;
    return items.filter(s => s.pillar === pillarFilter);
  }, [status, pillarFilter]);

  const snap = status?.latestSnapshot ?? null;
  const currentVersionByReport = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of researchReports) {
      if (!map.has(r.reportId)) map.set(r.reportId, r.version);
    }
    return map;
  }, [researchReports]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">
            {snap ? `最新快照 ${snap.asOf} · ${MACRO_REGIME_ZH[snap.regime] ?? snap.regime} (${Math.round(snap.regimeConfidence * 100)}%)${snap.liquidityRegime ? ` · ${LIQUIDITY_REGIME_ZH[snap.liquidityRegime] ?? snap.liquidityRegime}` : ""} · 锚点哈希 ${snap.materialAnchorHash}` : "尚无冻结宏观快照"}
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

      {error ? (
        <div className="ra-error ra-error-banner" role="alert">
          <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>关闭</button>
        </div>
      ) : null}
      {banner ? (
        <div className="ra-notice" role="status">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner(null)} aria-label="关闭提示">关闭</button>
        </div>
      ) : null}

      <Tabs defaultValue="series">
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
          <TabsTrigger value="series">序列账本 ({status?.series.length ?? 0})</TabsTrigger>
          <TabsTrigger value="gate">调度与阈值</TabsTrigger>
          <TabsTrigger value="runs">同步记录 ({status?.recentRuns.length ?? 0})</TabsTrigger>
          <TabsTrigger value="research">研判与版本 ({researchRuns.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="series" className="space-y-4 pt-3">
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
          <div className="min-w-0 overflow-x-auto" tabIndex={0}>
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
            <div className="grid gap-8 md:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">调度与冷却</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用宏观自动同步与调度</span>
                  <Switch
                    checked={draftConfig.enabled}
                    onCheckedChange={v => setDraftConfig({ ...draftConfig, enabled: v })}
                  />
                </div>
                <label className="block space-y-1 text-sm">
                  <span>遥测同步间隔（分钟）</span>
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

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">重要度阈值</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用重要度过滤</span>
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
                <h3 className="pt-2 text-sm font-semibold">流动性与波动异常触发</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>净流动性 4W 变化 (Bn)</span>
                    <Input
                      type="number"
                      value={draftConfig.anomalyTrigger.netLiquidity4wChangeBnThreshold}
                      onChange={e => setDraftConfig({ ...draftConfig, anomalyTrigger: { ...draftConfig.anomalyTrigger, netLiquidity4wChangeBnThreshold: Number(e.target.value) || 180 } })}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>SOFR-IORB 利差 (bps)</span>
                    <Input
                      type="number"
                      value={draftConfig.anomalyTrigger.sofrIorbSpreadBpsThreshold}
                      onChange={e => setDraftConfig({ ...draftConfig, anomalyTrigger: { ...draftConfig.anomalyTrigger, sofrIorbSpreadBpsThreshold: Number(e.target.value) || 12 } })}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>VIX 期限倒挂比</span>
                    <Input
                      type="number"
                      step="0.01"
                      value={draftConfig.anomalyTrigger.vixTermRatioThreshold}
                      onChange={e => setDraftConfig({ ...draftConfig, anomalyTrigger: { ...draftConfig.anomalyTrigger, vixTermRatioThreshold: Number(e.target.value) || 1.03 } })}
                    />
                  </label>
                </div>
                <h3 className="pt-2 text-sm font-semibold">数据源开关</h3>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  {([
                    ["fredEnabled", "FRED"],
                    ["nyfedEnabled", "NY Fed (SOFR/ON RRP)"],
                    ["treasuryCurveEnabled", "US Treasury Yields"],
                    ["treasuryFiscalEnabled", "Treasury TGA"],
                    ["ofrEnabled", "OFR FSI"],
                    ["cftcEnabled", "CFTC COT"],
                    ["defillamaEnabled", "DefiLlama 稳定币"],
                    ["yahooFallbackEnabled", "Yahoo 市场指标"],
                  ] as const).map(([key, label]) => (
                    <div key={key} className="flex items-center justify-between">
                      <span>{label}</span>
                      <Switch
                        checked={draftConfig.providers[key]}
                        onCheckedChange={v => setDraftConfig({ ...draftConfig, providers: { ...draftConfig.providers, [key]: v } })}
                      />
                    </div>
                  ))}
                </div>
                <Button onClick={() => void handleSaveConfig()} disabled={savingConfig}>
                  {savingConfig ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="runs" className="pt-3">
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

        <TabsContent value="research" className="space-y-6 pt-3">
          <section className="flex flex-col gap-3" aria-label="宏观公开发研判任务">
            <h3 className="text-sm font-semibold">宏观公开发研判任务 ({researchRuns.length})</h3>
            <PublicResearchRunsTable
              runs={researchRuns}
              emptyText="暂无宏观研判运行记录"
              busyKey={actionBusy}
              onStop={runId => void handleStopResearchRun(runId)}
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
                              {!isCurrent && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={Boolean(actionBusy)}
                                  onClick={() => void handleRestoreReport(report.reportId, report.version)}
                                >
                                  {actionBusy === `restore:${report.reportId}:${report.version}` ? "恢复中…" : "恢复"}
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(actionBusy)}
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
          </section>
        </TabsContent>
      </Tabs>

      <WithdrawReportDialog
        target={withdrawTarget}
        title="撤回宏观报告"
        placeholder="例如：硬数据口径修正，需重算后重新发布"
        reason={withdrawReason}
        onReasonChange={setWithdrawReason}
        busyKey={actionBusy}
        onClose={() => { setWithdrawTarget(null); setWithdrawReason(""); }}
        onSubmit={e => void submitWithdraw(e)}
      />
    </div>
  );
}
