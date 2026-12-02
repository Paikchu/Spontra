import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Play, Refresh as RefreshCw, Sliders, Undo, Warning as AlertTriangle } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Input } from "@/web/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { Textarea } from "@/web/shared/ui/textarea";
import type {
  CapitalFlowAdminStatus,
  CapitalFlowChartType,
  CapitalFlowHarnessConfig,
  CapitalFlowHarnessConfigRecord,
  CapitalFlowPillar,
  CapitalFlowRegimeStatus,
  CapitalFlowSeriesStatus,
  CapitalFlowStylePreset,
  CapitalFlowSyncResult,
  FlowBasis,
} from "@/src/agents/market/capital-flow/contract";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";

const PILLAR_LIST: Array<{ id: CapitalFlowPillar; label: string }> = [
  { id: "liquidity_plumbing", label: "流动性与管道" },
  { id: "hedge_fund_leverage", label: "对冲基金杠杆" },
  { id: "equity_sector_rotation", label: "美股板块轮动" },
  { id: "commodities", label: "大宗商品" },
  { id: "crypto_liquidity", label: "加密流动性" },
  { id: "corporate_cross_border", label: "企业回购与跨境流动" },
];

const PILLAR_LABEL: Record<CapitalFlowPillar, string> = {
  liquidity_plumbing: "流动性与管道",
  hedge_fund_leverage: "对冲基金杠杆",
  equity_sector_rotation: "美股板块轮动",
  commodities: "大宗商品",
  crypto_liquidity: "加密流动性",
  corporate_cross_border: "企业回购与跨境流动",
};

const BASIS_LABEL: Record<FlowBasis, string> = {
  liquidity: "流动性",
  hf_leverage: "杠杆口径",
  official_flow: "官方流向",
  positioning: "持仓拥挤度",
  market_proxy: "市场代理",
  corporate_flow: "企业资本流",
  web_intel: "联网情报",
};

const REGIME_LABEL: Record<CapitalFlowRegimeStatus, { text: string; status: string }> = {
  risk_on_easing: { text: "宽松扩张", status: "reviewed" },
  neutral_mixed: { text: "中性分化", status: "processing" },
  tightening_fragile: { text: "边际收紧", status: "caution" },
  deleveraging_stress: { text: "去杠杆承压", status: "failed" },
  unavailable: { text: "待生成", status: "" },
};

const STYLE_PRESETS: Array<{ value: CapitalFlowStylePreset; label: string }> = [
  { value: "institutional_minimal", label: "机构极简 (institutional_minimal)" },
  { value: "macro_desk_dense", label: "宏观交易台高密度 (macro_desk_dense)" },
  { value: "executive_brief", label: "管理层简报 (executive_brief)" },
];

const CHART_TYPES: Array<{ value: CapitalFlowChartType; label: string }> = [
  { value: "line", label: "折线图 (line)" },
  { value: "area", label: "面积图 (area)" },
  { value: "stacked_area", label: "堆叠面积 (stacked_area)" },
  { value: "bar", label: "柱状图 (bar)" },
  { value: "dual_axis", label: "双轴对比 (dual_axis)" },
  { value: "waterfall", label: "瀑布拆解 (waterfall)" },
  { value: "percentile_gauge", label: "分位标尺 (percentile_gauge)" },
  { value: "spread_band", label: "利差通道 (spread_band)" },
];

const CADENCE_OPTIONS: Array<{ value: CapitalFlowHarnessConfig["publishing"]["scheduleCadence"]; label: string }> = [
  { value: "daily", label: "每日 (daily)" },
  { value: "twice_weekly", label: "每周两次 (twice_weekly)" },
  { value: "weekly", label: "每周 (weekly)" },
];

const SYNC_STATUS: Record<string, { label: string; badge: string }> = {
  running: { label: "同步中", badge: "processing" },
  completed: { label: "已完成", badge: "reviewed" },
  partial: { label: "部分缺失", badge: "caution" },
  failed: { label: "失败", badge: "failed" },
};

const RUN_STATE: Record<string, { label: string; badge: string }> = {
  queued: { label: "排队中", badge: "processing" },
  running: { label: "运行中", badge: "processing" },
  waiting: { label: "等待中", badge: "processing" },
  succeeded: { label: "已完成", badge: "reviewed" },
  completed: { label: "已完成", badge: "reviewed" },
  published: { label: "已发布", badge: "reviewed" },
  failed: { label: "失败", badge: "failed" },
  cancelled: { label: "已取消", badge: "" },
  stopped: { label: "已停止", badge: "" },
};

const FRESHNESS_LABEL: Record<string, { label: string; badge: string }> = {
  valid: { label: "有效", badge: "reviewed" },
  updating: { label: "更新中", badge: "processing" },
  review_required: { label: "待复核", badge: "caution" },
  stale: { label: "已过期", badge: "caution" },
  unavailable: { label: "不可用", badge: "failed" },
};

const DOMAIN_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/;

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

function parseLines(text: string): string[] {
  return [...new Set(text.split(/[\n,]+/).map(line => line.trim()).filter(Boolean))];
}

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampFloat(raw: string, fallback: number, min: number, max: number): number {
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

type AdminReportRow = CapitalFlowAdminStatus["reports"][number];

/** 资金面六维数据源监控、Harness 配置与研判版本控制台。 */
export function CapitalFlowAdmin({
  onUnauthorized,
  onAuthenticated,
  onMutated,
}: {
  onUnauthorized: () => void;
  onAuthenticated: () => void;
  onMutated?: () => void;
}) {
  const [tab, setTab] = useState("telemetry");
  const [status, setStatus] = useState<CapitalFlowAdminStatus | null>(null);
  const [harnessRecord, setHarnessRecord] = useState<CapitalFlowHarnessConfigRecord | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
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
      adminApi<CapitalFlowAdminStatus>("capital-flow/status", { signal: controller.signal }),
      adminApi<CapitalFlowHarnessConfigRecord>("capital-flow/harness-config", { signal: controller.signal }).catch(() => null),
    ])
      .then(([statusRes, configRes]) => {
        if (controller.signal.aborted) return;
        setStatus(statusRes);
        setHarnessRecord(configRes ?? statusRes.harnessConfig);
        setError("");
        callbacks.current.onAuthenticated();
      })
      .catch(err => {
        if (!controller.signal.aborted) fail(err);
      });
    return () => controller.abort();
  }, [refresh]);

  const hasActiveJob = Boolean(
    status?.syncRuns.some(r => r.status === "running")
    || status?.researchRuns.some(r => ["queued", "running", "waiting"].includes(r.state)),
  );
  const shown = usePageActive();

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden && shown.current && !busy) {
        setRefresh(n => n + 1);
      }
    }, hasActiveJob ? 5000 : 30000);
    return () => clearInterval(timer);
  }, [hasActiveJob, busy, shown]);

  useOnReturn(() => {
    if (!busy) setRefresh(n => n + 1);
  });

  const activeConfig = harnessRecord ?? status?.harnessConfig ?? null;
  const latestSnapshot = status?.latestSnapshot ?? null;
  const latestRegime = REGIME_LABEL[latestSnapshot?.regime ?? "unavailable"];

  return (
    <section className="flex min-w-0 flex-col gap-5" aria-label="资金面与研究">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="ra-badge" data-status={latestRegime.status}>体制状态 · {latestRegime.text}</span>
          <span className="text-muted-foreground">
            快照日期 {latestSnapshot?.asOf ? latestSnapshot.asOf.slice(0, 10) : "—"}
          </span>
          <span className="text-muted-foreground">
            观测覆盖 {latestSnapshot ? `${latestSnapshot.summary.observedCount} / ${latestSnapshot.summary.observedCount + latestSnapshot.summary.missingCount}` : `${status?.series.filter(s => s.latest?.status === "observed").length ?? 0} / ${status?.series.length ?? 0}`}
          </span>
          {activeConfig && (
            <span className="text-muted-foreground">
              Harness v{activeConfig.version}
            </span>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={Boolean(busy)}
          onClick={() => setRefresh(n => n + 1)}
          aria-label="刷新资金面状态"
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

      {!status && !error && <p className="text-sm text-muted-foreground" role="status">正在加载资金面配置与数据源状态…</p>}

      {status && (
        <Tabs value={tab} onValueChange={setTab} className="gap-5">
          <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
            <TabsTrigger value="telemetry">六维数据源健康与同步台</TabsTrigger>
            <TabsTrigger value="harness">Harness 参数与联网白名单控制台</TabsTrigger>
            <TabsTrigger value="runs">自动研判与版本管理台</TabsTrigger>
          </TabsList>

          <TabsContent value="telemetry">
            <TelemetryPanel
              status={status}
              busy={busy}
              setBusy={setBusy}
              onSuccess={msg => { setError(""); setNotice(msg); setRefresh(n => n + 1); callbacks.current.onMutated?.(); }}
              onError={err => { setNotice(""); fail(err); }}
            />
          </TabsContent>

          <TabsContent value="harness">
            {activeConfig && (
              <HarnessPanel
                key={`${activeConfig.version}:${activeConfig.updatedAt}`}
                record={activeConfig}
                busy={busy}
                setBusy={setBusy}
                onSaved={saved => {
                  setHarnessRecord(saved);
                  setError("");
                  setNotice(`已保存为 Harness v${saved.version}`);
                  setRefresh(n => n + 1);
                  callbacks.current.onMutated?.();
                }}
                onError={err => { setNotice(""); fail(err); }}
              />
            )}
          </TabsContent>

          <TabsContent value="runs">
            <RunsAndVersionsPanel
              status={status}
              busy={busy}
              setBusy={setBusy}
              onSuccess={msg => { setError(""); setNotice(msg); setRefresh(n => n + 1); callbacks.current.onMutated?.(); }}
              onError={err => { setNotice(""); fail(err); }}
            />
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}

function TelemetryPanel({
  status,
  busy,
  setBusy,
  onSuccess,
  onError,
}: {
  status: CapitalFlowAdminStatus;
  busy: string;
  setBusy: (value: string) => void;
  onSuccess: (message: string) => void;
  onError: (err: unknown) => void;
}) {
  const [pillarFilter, setPillarFilter] = useState<CapitalFlowPillar | "all">("all");
  const [onlyIssues, setOnlyIssues] = useState(false);

  const pillarStats = useMemo(() => {
    const map = new Map(status.pillars.map(p => [p.pillar, p]));
    return PILLAR_LIST.map(({ id, label }) => {
      const found = map.get(id);
      if (found) return { ...found, label };
      const rows = status.series.filter(s => s.pillar === id);
      const observedCount = rows.filter(s => s.latest?.status === "observed").length;
      return {
        pillar: id,
        labelZh: label,
        labelEn: id,
        seriesCount: rows.length,
        observedCount,
        missingCount: rows.length - observedCount,
        label,
      };
    });
  }, [status.pillars, status.series]);

  const filteredSeries = useMemo(() => {
    return status.series.filter(s => {
      if (pillarFilter !== "all" && s.pillar !== pillarFilter) return false;
      if (onlyIssues && !s.lastError && s.latest?.status === "observed") return false;
      return true;
    });
  }, [status.series, pillarFilter, onlyIssues]);

  const envList: Array<{ label: string; configured: boolean }> = [
    { label: "FRED", configured: status.envProviders.fredConfigured },
    { label: "CFTC Token", configured: status.envProviders.cftcTokenConfigured },
    { label: "FMP", configured: status.envProviders.fmpConfigured },
    { label: "ETF Flow", configured: status.envProviders.etfFlowConfigured },
    { label: "Coinglass", configured: status.envProviders.coinglassConfigured },
    { label: "Options Flow", configured: status.envProviders.optionsFlowConfigured },
    { label: "EPFR", configured: status.envProviders.epfrConfigured },
  ];

  async function runSync(pillars?: CapitalFlowPillar[]) {
    setBusy("sync");
    try {
      const res = await adminApi<CapitalFlowSyncResult>("capital-flow/sync", {
        method: "POST",
        body: JSON.stringify({ trigger: "manual", ...(pillars?.length ? { pillars } : {}) }),
      });
      const hit = res.anomalyTriggered.length ? ` · 异动触发 ${res.anomalyTriggered.join(", ")}` : "";
      onSuccess(`同步${res.status === "failed" ? "失败" : "完成"}：观测 ${res.seriesObserved}/${res.seriesAttempted}，缺失 ${res.seriesMissing}${hit}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy("");
    }
  }

  async function toggleSeries(series: CapitalFlowSeriesStatus, nextEnabled: boolean) {
    setBusy(`toggle:${series.seriesId}`);
    try {
      await adminApi(`capital-flow/series/${encodeURIComponent(series.seriesId)}/toggle`, {
        method: "POST",
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      onSuccess(`${series.labelZh}（${series.seriesId}）已${nextEnabled ? "启用" : "停用"}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">可选凭据配置：</span>
          {envList.map(item => (
            <span key={item.label} className="ra-badge" data-status={item.configured ? "reviewed" : ""}>
              {item.label} · {item.configured ? "已配置" : "未配置"}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch checked={onlyIssues} onCheckedChange={setOnlyIssues} size="sm" aria-label="仅看缺失或异常" />
            仅看缺失 / 异常
          </label>
          {pillarFilter !== "all" && (
            <Button variant="outline" size="sm" type="button" disabled={Boolean(busy)} onClick={() => void runSync([pillarFilter])}>
              同步当前维度
            </Button>
          )}
          <Button size="sm" type="button" disabled={Boolean(busy)} onClick={() => void runSync()}>
            <RefreshCw size={15} strokeWidth={1.5} className={busy === "sync" ? "ra-spin" : ""} aria-hidden="true" />
            {busy === "sync" ? "同步中…" : "手动同步"}
          </Button>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6" role="group" aria-label="六维资金面筛选">
        {pillarStats.map(p => {
          const active = pillarFilter === p.pillar;
          return (
            <button
              key={p.pillar}
              type="button"
              onClick={() => setPillarFilter(cur => cur === p.pillar ? "all" : p.pillar)}
              aria-pressed={active}
              className={`flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                active ? "border-foreground bg-secondary" : "border-border bg-card hover:bg-muted/50"
              }`}
            >
              <span className="text-xs font-medium text-foreground">{p.labelZh || p.label}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                正常 {p.observedCount} / {p.seriesCount}
                {p.missingCount > 0 ? ` · 缺失 ${p.missingCount}` : ""}
              </span>
            </button>
          );
        })}
      </div>

      <div className="min-w-0" role="region" aria-label="资金面数据序列列表" tabIndex={0}>
        <Table className="min-w-[60rem] tabular-nums">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">维度与指标</TableHead>
              <TableHead scope="col">口径</TableHead>
              <TableHead scope="col">数据源</TableHead>
              <TableHead scope="col">最新值</TableHead>
              <TableHead scope="col">最新观测日</TableHead>
              <TableHead scope="col">滞后</TableHead>
              <TableHead scope="col">状态与错误</TableHead>
              <TableHead scope="col">启用</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredSeries.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  当前筛选条件下无匹配指标
                </TableCell>
              </TableRow>
            ) : filteredSeries.map(series => {
              const observed = series.latest?.status === "observed";
              const toggling = busy === `toggle:${series.seriesId}`;
              return (
                <TableRow key={series.seriesId} className={!series.enabled ? "opacity-60" : undefined}>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium text-foreground">{series.labelZh}</span>
                      <span className="text-xs text-muted-foreground">
                        {PILLAR_LABEL[series.pillar]} · <code className="ra-mono">{series.seriesId}</code>
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className="ra-badge">{BASIS_LABEL[series.basis]}</span>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <span className="text-sm">{series.provider}</span>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="ra-badge" data-status={series.isPaidOptional ? "caution" : "reviewed"}>
                          {series.isPaidOptional ? "可选付费" : "免费公开"}
                        </span>
                        {!series.providerConfigured && (
                          <span className="ra-badge" data-status="failed">未配置凭据</span>
                        )}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {series.latest?.formattedValue ?? (series.latest?.value != null ? String(series.latest.value) : "—")}
                  </TableCell>
                  <TableCell>{series.lastObservationDate ?? series.latest?.obsDate ?? "—"}</TableCell>
                  <TableCell>{series.lagDays} 天</TableCell>
                  <TableCell className="max-w-xs">
                    <div className="flex flex-col gap-1">
                      <span className="ra-badge w-fit" data-status={observed ? "reviewed" : series.lastError ? "failed" : "caution"}>
                        {observed ? "已观测" : "缺失"}
                      </span>
                      {series.lastError && (
                        <span className="ra-error break-words text-xs" title={series.lastError}>
                          {series.lastError}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={series.enabled}
                      disabled={Boolean(busy) || toggling}
                      aria-label={`切换 ${series.labelZh} 启用状态`}
                      onCheckedChange={checked => void toggleSeries(series, checked)}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <section className="flex flex-col gap-3 border-t pt-5" aria-label="近期同步记录">
        <h3 className="text-sm font-semibold">近期同步记录</h3>
        {status.syncRuns.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无同步记录</p>
        ) : (
          <div className="min-w-0" tabIndex={0}>
            <Table className="min-w-[44rem] tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">同步 ID</TableHead>
                  <TableHead scope="col">触发方式</TableHead>
                  <TableHead scope="col">状态</TableHead>
                  <TableHead scope="col">观测 / 尝试</TableHead>
                  <TableHead scope="col">缺失</TableHead>
                  <TableHead scope="col">异常数</TableHead>
                  <TableHead scope="col">开始时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {status.syncRuns.slice(0, 12).map(run => {
                  const st = SYNC_STATUS[run.status] ?? { label: run.status, badge: "" };
                  return (
                    <TableRow key={run.syncId}>
                      <TableCell><code className="ra-mono text-xs">{run.syncId}</code></TableCell>
                      <TableCell>{run.triggerKind === "cron" ? "定时" : "手动"}</TableCell>
                      <TableCell><span className="ra-badge" data-status={st.badge}>{st.label}</span></TableCell>
                      <TableCell>{run.seriesObserved} / {run.seriesAttempted}</TableCell>
                      <TableCell>{run.seriesMissing}</TableCell>
                      <TableCell>{run.errors.length}</TableCell>
                      <TableCell>{formatDateTime(run.startedAt)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}

function HarnessPanel({
  record,
  busy,
  setBusy,
  onSaved,
  onError,
}: {
  record: CapitalFlowHarnessConfigRecord;
  busy: string;
  setBusy: (value: string) => void;
  onSaved: (record: CapitalFlowHarnessConfigRecord) => void;
  onError: (err: unknown) => void;
}) {
  const [draft, setDraft] = useState<CapitalFlowHarnessConfig>(() => structuredClone(record.config));
  const [domainsText, setDomainsText] = useState(() => record.config.webResearch.allowedDomains.join("\n"));
  const [topicsText, setTopicsText] = useState(() => record.config.webResearch.mandatoryTopics.join("\n"));
  const [validationError, setValidationError] = useState("");

  function togglePillar(pillar: CapitalFlowPillar) {
    setDraft(prev => {
      const exists = prev.requiredPillars.includes(pillar);
      const next = exists ? prev.requiredPillars.filter(p => p !== pillar) : [...prev.requiredPillars, pillar];
      return { ...prev, requiredPillars: next };
    });
  }

  function toggleChartType(chartType: CapitalFlowChartType) {
    setDraft(prev => {
      const exists = prev.charts.allowedTypes.includes(chartType);
      const next = exists
        ? prev.charts.allowedTypes.filter(t => t !== chartType)
        : [...prev.charts.allowedTypes, chartType];
      return { ...prev, charts: { ...prev.charts, allowedTypes: next } };
    });
  }

  function resetDraft() {
    setDraft(structuredClone(record.config));
    setDomainsText(record.config.webResearch.allowedDomains.join("\n"));
    setTopicsText(record.config.webResearch.mandatoryTopics.join("\n"));
    setValidationError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const allowedDomains = parseLines(domainsText).map(d => d.toLowerCase());
    const mandatoryTopics = parseLines(topicsText);

    if (draft.layout.minBlocks > draft.layout.maxBlocks) {
      setValidationError("minBlocks 不能大于 maxBlocks");
      return;
    }
    if (draft.layout.minCharts > draft.layout.maxCharts) {
      setValidationError("minCharts 不能大于 maxCharts");
      return;
    }
    if (draft.requiredPillars.length === 0) {
      setValidationError("请至少保留 1 个必选维度 (requiredPillars)");
      return;
    }
    if (draft.charts.allowedTypes.length === 0) {
      setValidationError("请至少启用 1 种图表类型 (charts.allowedTypes)");
      return;
    }
    if (allowedDomains.length === 0 || allowedDomains.some(d => !DOMAIN_RE.test(d))) {
      setValidationError("联网白名单域名至少需 1 条，且须为有效小写域名（如 newyorkfed.org）");
      return;
    }
    if (mandatoryTopics.length === 0 || mandatoryTopics.some(t => t.length < 2 || t.length > 120)) {
      setValidationError("强制追踪主题至少需 1 条，每条长度在 2 到 120 字符之间");
      return;
    }

    setValidationError("");
    setBusy("harness");
    const payload: CapitalFlowHarnessConfig = {
      ...draft,
      webResearch: {
        ...draft.webResearch,
        allowedDomains,
        mandatoryTopics,
      },
    };
    try {
      const saved = await adminApi<CapitalFlowHarnessConfigRecord>("capital-flow/harness-config", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      onSaved(saved);
    } catch (err) {
      onError(err);
    } finally {
      setBusy("");
    }
  }

  return (
    <form className="flex min-w-0 flex-col gap-6" onSubmit={e => void submit(e)}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <Sliders size={16} strokeWidth={1.5} aria-hidden="true" />
            当前生效版本 v{record.version}
          </span>
          <span>更新人：{record.updatedBy}</span>
          <span>更新时间：{formatDateTime(record.updatedAt)}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" type="button" disabled={Boolean(busy)} onClick={resetDraft}>
            还原当前版本
          </Button>
          <Button size="sm" type="submit" disabled={Boolean(busy)}>
            {busy === "harness" ? "保存中…" : "保存为新版本"}
          </Button>
        </div>
      </div>

      {validationError && (
        <p className="ra-error ra-error-banner" role="alert">{validationError}</p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">舞台版式与预算 (Layout & Style)</legend>
          <div className="flex flex-col gap-1.5 text-sm font-medium">
            <span>版式预设 (stylePreset)</span>
            <Select
              value={draft.stylePreset}
              onValueChange={value => setDraft(d => ({ ...d, stylePreset: value as CapitalFlowStylePreset }))}
            >
              <SelectTrigger aria-label="版式预设" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STYLE_PRESETS.map(p => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs font-medium">
              最少区块 (minBlocks)
              <Input type="number" min={2} max={16} value={draft.layout.minBlocks}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, minBlocks: clampInt(e.target.value, d.layout.minBlocks, 2, 16) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              最多区块 (maxBlocks)
              <Input type="number" min={3} max={20} value={draft.layout.maxBlocks}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxBlocks: clampInt(e.target.value, d.layout.maxBlocks, 3, 20) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              最少图表 (minCharts)
              <Input type="number" min={1} max={8} value={draft.layout.minCharts}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, minCharts: clampInt(e.target.value, d.layout.minCharts, 1, 8) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              最多图表 (maxCharts)
              <Input type="number" min={1} max={10} value={draft.layout.maxCharts}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxCharts: clampInt(e.target.value, d.layout.maxCharts, 1, 10) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              信号条上限 (maxSignals)
              <Input type="number" min={2} max={12} value={draft.layout.maxSignals}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxSignals: clampInt(e.target.value, d.layout.maxSignals, 2, 12) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              情报卡上限 (maxWebIntelCards)
              <Input type="number" min={1} max={12} value={draft.layout.maxWebIntelCards}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxWebIntelCards: clampInt(e.target.value, d.layout.maxWebIntelCards, 1, 12) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              单图序列上限 (maxSeriesPerChart)
              <Input type="number" min={1} max={6} value={draft.layout.maxSeriesPerChart}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxSeriesPerChart: clampInt(e.target.value, d.layout.maxSeriesPerChart, 1, 6) } }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              单图标注上限 (maxAnnotationsPerChart)
              <Input type="number" min={0} max={8} value={draft.layout.maxAnnotationsPerChart}
                onChange={e => setDraft(d => ({ ...d, layout: { ...d.layout, maxAnnotationsPerChart: clampInt(e.target.value, d.layout.maxAnnotationsPerChart, 0, 8) } }))} />
            </label>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">维度覆盖与图表约束 (Pillars & Charts)</legend>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">必选维度 (requiredPillars)</span>
            <div className="flex flex-wrap gap-2">
              {PILLAR_LIST.map(p => {
                const selected = draft.requiredPillars.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => togglePillar(p.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">允许图表类型 (charts.allowedTypes)</span>
            <div className="flex flex-wrap gap-2">
              {CHART_TYPES.map(ct => {
                const selected = draft.charts.allowedTypes.includes(ct.value);
                return (
                  <button
                    key={ct.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleChartType(ct.value)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    {ct.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-1">
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={draft.requireCrossAssetLinkage}
                onCheckedChange={checked => setDraft(d => ({ ...d, requireCrossAssetLinkage: checked }))}
              />
              强制跨资产传导链论证 (requireCrossAssetLinkage)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={draft.charts.forbidLiteralNumbersInTitles}
                onCheckedChange={checked => setDraft(d => ({ ...d, charts: { ...d.charts, forbidLiteralNumbersInTitles: checked } }))}
              />
              禁止图表标题硬编码数值 (forbidLiteralNumbersInTitles)
            </label>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">联网研究与域名白名单 (Web Research)</legend>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Switch
                checked={draft.webResearch.enabled}
                onCheckedChange={checked => setDraft(d => ({ ...d, webResearch: { ...d.webResearch, enabled: checked } }))}
              />
              启用实时联网机构研究 (webResearch.enabled)
            </label>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs font-medium">
                搜索配额 / 分支
                <Input className="w-20" type="number" min={0} max={20} value={draft.webResearch.maxSearchesPerBranch}
                  onChange={e => setDraft(d => ({ ...d, webResearch: { ...d.webResearch, maxSearchesPerBranch: clampInt(e.target.value, d.webResearch.maxSearchesPerBranch, 0, 20) } }))} />
              </label>
              <label className="flex items-center gap-1.5 text-xs font-medium">
                阅读配额 / 分支
                <Input className="w-20" type="number" min={0} max={25} value={draft.webResearch.maxWebReadsPerBranch}
                  onChange={e => setDraft(d => ({ ...d, webResearch: { ...d.webResearch, maxWebReadsPerBranch: clampInt(e.target.value, d.webResearch.maxWebReadsPerBranch, 0, 25) } }))} />
              </label>
            </div>
          </div>

          <label className="flex flex-col gap-1.5 text-xs font-medium">
            白名单域名 (allowedDomains，每行一个域名)
            <Textarea
              rows={5}
              value={domainsText}
              onChange={e => setDomainsText(e.target.value)}
              placeholder="newyorkfed.org"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium">
            强制追踪研究主题 (mandatoryTopics，每行一条)
            <Textarea
              rows={5}
              value={topicsText}
              onChange={e => setTopicsText(e.target.value)}
              placeholder="Hedge fund prime brokerage leverage & systematic CTA/vol-control positioning"
            />
          </label>
        </fieldset>

        <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">自动发布与异动触发阈值 (Publishing & Anomaly Triggers)</legend>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Switch
                checked={draft.publishing.autoPublishEnabled}
                onCheckedChange={checked => setDraft(d => ({ ...d, publishing: { ...d.publishing, autoPublishEnabled: checked } }))}
              />
              开启自动发布 (autoPublishEnabled)
            </label>
            <div className="flex items-center gap-2 text-xs font-medium">
              <span>定投节奏</span>
              <Select
                value={draft.publishing.scheduleCadence}
                onValueChange={value => setDraft(d => ({ ...d, publishing: { ...d.publishing, scheduleCadence: value as CapitalFlowHarnessConfig["publishing"]["scheduleCadence"] } }))}
              >
                <SelectTrigger aria-label="定投节奏" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CADENCE_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-1.5 text-xs font-medium">
              冷却时间 (小时)
              <Input className="w-20" type="number" min={1} max={336} value={draft.publishing.cooldownHours}
                onChange={e => setDraft(d => ({ ...d, publishing: { ...d.publishing, cooldownHours: clampInt(e.target.value, d.publishing.cooldownHours, 1, 336) } }))} />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium">
              净流动性 4 周变动阈值 ($Bn)
              <Input type="number" step="1" min={1} max={2000} value={draft.publishing.anomalyTriggers.netLiquidityDelta4wBnThreshold}
                onChange={e => setDraft(d => ({
                  ...d,
                  publishing: {
                    ...d.publishing,
                    anomalyTriggers: { ...d.publishing.anomalyTriggers, netLiquidityDelta4wBnThreshold: clampFloat(e.target.value, d.publishing.anomalyTriggers.netLiquidityDelta4wBnThreshold, 1, 2000) },
                  },
                }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              SOFR - IORB 利差阈值 (bps)
              <Input type="number" step="0.5" min={0.5} max={200} value={draft.publishing.anomalyTriggers.sofrIorbSpreadBpsThreshold}
                onChange={e => setDraft(d => ({
                  ...d,
                  publishing: {
                    ...d.publishing,
                    anomalyTriggers: { ...d.publishing.anomalyTriggers, sofrIorbSpreadBpsThreshold: clampFloat(e.target.value, d.publishing.anomalyTriggers.sofrIorbSpreadBpsThreshold, 0.5, 200) },
                  },
                }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              高收益债 OAS 周变动阈值 (bps)
              <Input type="number" step="1" min={1} max={500} value={draft.publishing.anomalyTriggers.hyOasDelta1wBpsThreshold}
                onChange={e => setDraft(d => ({
                  ...d,
                  publishing: {
                    ...d.publishing,
                    anomalyTriggers: { ...d.publishing.anomalyTriggers, hyOasDelta1wBpsThreshold: clampFloat(e.target.value, d.publishing.anomalyTriggers.hyOasDelta1wBpsThreshold, 1, 500) },
                  },
                }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              VIX 期限倒挂阈值 (ratio)
              <Input type="number" step="0.01" min={0.5} max={2} value={draft.publishing.anomalyTriggers.vixTermInversionThreshold}
                onChange={e => setDraft(d => ({
                  ...d,
                  publishing: {
                    ...d.publishing,
                    anomalyTriggers: { ...d.publishing.anomalyTriggers, vixTermInversionThreshold: clampFloat(e.target.value, d.publishing.anomalyTriggers.vixTermInversionThreshold, 0.5, 2) },
                  },
                }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium sm:col-span-2">
              稳定币 7 日增发 / 收缩阈值 (%)
              <Input type="number" step="0.1" min={0.1} max={50} value={draft.publishing.anomalyTriggers.stablecoinMint7dPctThreshold}
                onChange={e => setDraft(d => ({
                  ...d,
                  publishing: {
                    ...d.publishing,
                    anomalyTriggers: { ...d.publishing.anomalyTriggers, stablecoinMint7dPctThreshold: clampFloat(e.target.value, d.publishing.anomalyTriggers.stablecoinMint7dPctThreshold, 0.1, 50) },
                  },
                }))} />
            </label>
          </div>
        </fieldset>
      </div>
    </form>
  );
}

function RunsAndVersionsPanel({
  status,
  busy,
  setBusy,
  onSuccess,
  onError,
}: {
  status: CapitalFlowAdminStatus;
  busy: string;
  setBusy: (value: string) => void;
  onSuccess: (message: string) => void;
  onError: (err: unknown) => void;
}) {
  const [reportId, setReportId] = useState("capital-flow-global");
  const [language, setLanguage] = useState<"zh-CN" | "en">("zh-CN");
  const [model, setModel] = useState("deepseek-v4-pro");
  const [effort, setEffort] = useState<"high" | "max">("high");
  const [question, setQuestion] = useState("");
  const [withdrawTarget, setWithdrawTarget] = useState<AdminReportRow | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");

  async function triggerRun(event: FormEvent) {
    event.preventDefault();
    setBusy("trigger-run");
    try {
      const payload = {
        reportId: reportId.trim() || "capital-flow-global",
        language,
        model: model.trim() || "deepseek-v4-pro",
        effort,
        ...(question.trim().length >= 10 ? { question: question.trim() } : {}),
      };
      const res = await adminApi<{ runId?: string; reused?: boolean; reportId?: string }>("capital-flow/trigger-run", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      onSuccess(res.runId ? `已触发资金面研判任务 ${res.runId}${res.reused ? "（复用进行中任务）" : ""}` : "已提交资金面研判任务");
      setQuestion("");
    } catch (err) {
      onError(err);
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
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(withdrawTarget.reportId)}/withdraw`, {
        method: "POST",
        body: JSON.stringify({ version: withdrawTarget.version, reason }),
      });
      const label = `${withdrawTarget.reportId} (${withdrawTarget.version})`;
      setWithdrawTarget(null);
      setWithdrawReason("");
      onSuccess(`已撤回报告 ${label}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <form className="flex flex-col gap-4 rounded-lg border p-4" onSubmit={e => void triggerRun(e)}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">触发资金面自动研判</h3>
            <p className="text-xs text-muted-foreground">基于当前冻结六维台账与 Harness 参数启动公开资金面研究流水线。</p>
          </div>
          <Button type="submit" size="sm" disabled={Boolean(busy)}>
            <Play size={15} strokeWidth={1.5} aria-hidden="true" />
            {busy === "trigger-run" ? "提交中…" : "立即触发资金面研判"}
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs font-medium">
            报告 ID (reportId)
            <Input value={reportId} onChange={e => setReportId(e.target.value)} required />
          </label>
          <div className="flex flex-col gap-1 text-xs font-medium">
            <span>语言</span>
            <Select value={language} onValueChange={value => setLanguage(value as "zh-CN" | "en")}>
              <SelectTrigger aria-label="研判语言" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="zh-CN">中文 (zh-CN)</SelectItem>
                <SelectItem value="en">English (en)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label className="flex flex-col gap-1 text-xs font-medium">
            模型
            <Input value={model} onChange={e => setModel(e.target.value)} required />
          </label>
          <div className="flex flex-col gap-1 text-xs font-medium">
            <span>推理强度</span>
            <Select value={effort} onValueChange={value => setEffort(value as "high" | "max")}>
              <SelectTrigger aria-label="推理强度" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="high">高 (high)</SelectItem>
                <SelectItem value="max">最高 (max)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <label className="flex flex-col gap-1 text-xs font-medium">
          补充研判指令（可选，至少 10 字符生效）
          <Input
            value={question}
            onChange={e => setQuestion(e.target.value)}
            placeholder="例如：重点核查 FICC Sponsored Repo 扩张与 SOFR-IORB 利差对美股科技拥挤度的边际约束"
          />
        </label>
      </form>

      <section className="flex flex-col gap-3" aria-label="近期资金面研判任务">
        <h3 className="text-sm font-semibold">近期资金面研判任务</h3>
        {status.researchRuns.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无研判运行记录</p>
        ) : (
          <div className="min-w-0" tabIndex={0}>
            <Table className="min-w-[48rem] tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">run_id</TableHead>
                  <TableHead scope="col">状态</TableHead>
                  <TableHead scope="col">calls</TableHead>
                  <TableHead scope="col">版本</TableHead>
                  <TableHead scope="col">错误</TableHead>
                  <TableHead scope="col">更新时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {status.researchRuns.map(run => {
                  const st = RUN_STATE[run.state] ?? { label: run.state, badge: "" };
                  return (
                    <TableRow key={run.runId}>
                      <TableCell>
                        <div className="flex flex-col">
                          <code className="ra-mono text-xs">{run.runId}</code>
                          <span className="text-xs text-muted-foreground">{run.reportId}</span>
                        </div>
                      </TableCell>
                      <TableCell><span className="ra-badge" data-status={st.badge}>{st.label}</span></TableCell>
                      <TableCell>{run.callsReserved} / {run.maxCalls}</TableCell>
                      <TableCell>{run.resultVersion ? <code className="ra-mono text-xs">{run.resultVersion}</code> : "—"}</TableCell>
                      <TableCell className="max-w-xs">
                        {run.error ? <span className="ra-error break-words text-xs">{run.error}</span> : "—"}
                      </TableCell>
                      <TableCell>{formatDateTime(run.updatedAt)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 border-t pt-5" aria-label="已发布资金面报告">
        <h3 className="text-sm font-semibold">已发布资金面研究版本</h3>
        {status.reports.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无已发布的资金面研究报告</p>
        ) : (
          <div className="min-w-0" tabIndex={0}>
            <Table className="min-w-[52rem] tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">报告 ID / 版本</TableHead>
                  <TableHead scope="col">标题</TableHead>
                  <TableHead scope="col">语言 / 口径</TableHead>
                  <TableHead scope="col">时效状态</TableHead>
                  <TableHead scope="col">发布时间</TableHead>
                  <TableHead scope="col">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {status.reports.map(report => {
                  const fresh = FRESHNESS_LABEL[report.freshnessStatus] ?? { label: report.freshnessStatus, badge: "" };
                  return (
                    <TableRow key={`${report.reportId}:${report.version}`}>
                      <TableCell>
                        <div className="flex flex-col">
                          <code className="ra-mono text-xs font-semibold">{report.reportId}</code>
                          <code className="ra-mono text-xs text-muted-foreground">{report.version}</code>
                        </div>
                      </TableCell>
                      <TableCell className="max-w-sm">
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium text-foreground">{report.title}</span>
                          <span className="line-clamp-2 text-xs text-muted-foreground">{report.summary}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-xs">{report.language} · {report.coverage === "complete" ? "完整覆盖" : "部分覆盖"}</span>
                      </TableCell>
                      <TableCell><span className="ra-badge" data-status={fresh.badge}>{fresh.label}</span></TableCell>
                      <TableCell>{formatDateTime(report.publishedAt)}</TableCell>
                      <TableCell>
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
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 border-t pt-5" aria-label="冻结台账快照">
        <h3 className="text-sm font-semibold">冻结台账快照 (Snapshots)</h3>
        {status.snapshots.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无冻结快照</p>
        ) : (
          <div className="min-w-0" tabIndex={0}>
            <Table className="min-w-[52rem] tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">快照 ID</TableHead>
                  <TableHead scope="col">基准日 (asOf)</TableHead>
                  <TableHead scope="col">体制</TableHead>
                  <TableHead scope="col">观测 / 缺失</TableHead>
                  <TableHead scope="col">关联舞台版本</TableHead>
                  <TableHead scope="col">Harness</TableHead>
                  <TableHead scope="col">发布时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {status.snapshots.slice(0, 15).map(snap => {
                  const reg = REGIME_LABEL[snap.regime] ?? REGIME_LABEL.unavailable;
                  return (
                    <TableRow key={snap.snapshotId}>
                      <TableCell><code className="ra-mono text-xs">{snap.snapshotId}</code></TableCell>
                      <TableCell>{snap.asOf.slice(0, 10)}</TableCell>
                      <TableCell><span className="ra-badge" data-status={reg.status}>{reg.text}</span></TableCell>
                      <TableCell>{snap.summary.observedCount} / {snap.summary.missingCount}</TableCell>
                      <TableCell>
                        {snap.stageReportId ? (
                          <code className="ra-mono text-xs">{snap.stageReportId} · {snap.stageVersion ?? "—"}</code>
                        ) : "—"}
                      </TableCell>
                      <TableCell>v{snap.harnessConfigVersion}</TableCell>
                      <TableCell>{formatDateTime(snap.publishedAt ?? snap.createdAt)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <Dialog open={Boolean(withdrawTarget)} onOpenChange={open => { if (!open) { setWithdrawTarget(null); setWithdrawReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回已发布资金面报告</DialogTitle>
            <DialogDescription>
              {withdrawTarget ? `即将撤回 ${withdrawTarget.reportId} 版本 ${withdrawTarget.version}。请填写撤回原因，提交后将立即从对外舞台下线。` : ""}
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
                placeholder="例如：数据源滞后重述，需重新生成验证"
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
    </div>
  );
}
