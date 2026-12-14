import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from "recharts";
import {
  AlertTriangle,
  ArrowUpRight,
  BriefcaseDollar,
  CheckCircle,
  Play,
  Refresh,
} from "reicon-react";
import type {
  PortfolioAiDiagnosis,
  PortfolioDashboardResponse,
  PortfolioDiagnosisSummary,
  PortfolioPosition,
} from "@/src/agents/user/portfolio-risk/contract";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { adminApi, AdminApiError } from "./admin-api";
import { usePageActive } from "./admin-page";

type Props = {
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
  onOpenCompany?: (ticker: string) => void;
};

const ASSET_CLASS_LABEL: Record<string, string> = {
  equity: "股票",
  etf: "指数与 ETF",
  option: "期权",
  cash: "现金",
  cash_equivalent: "现金等价物",
  crypto: "数字资产",
  bond: "债券",
  other: "其他",
};

const MARGIN_STATUS_META: Record<string, { label: string; toneClass: string }> = {
  healthy: { label: "安全边际充足", toneClass: "bg-[var(--gain-soft)] text-[var(--gain)]" },
  watch: { label: "杠杆偏高 · 关注", toneClass: "bg-[var(--caution-soft)] text-[var(--caution)]" },
  breach: { label: "保证金预警", toneClass: "bg-[var(--danger-soft)] text-[var(--danger)]" },
};

const RISK_RATING_META: Record<string, { label: string; toneClass: string }> = {
  low: { label: "低风险", toneClass: "bg-[var(--gain-soft)] text-[var(--gain)]" },
  moderate: { label: "中等风险", toneClass: "bg-secondary text-secondary-foreground" },
  elevated: { label: "偏高风险", toneClass: "bg-[var(--caution-soft)] text-[var(--caution)]" },
  high: { label: "高风险", toneClass: "bg-[var(--danger-soft)] text-[var(--danger)]" },
};

const MACRO_REGIME_LABEL: Record<string, string> = {
  goldilocks: "温和增长低通胀",
  reflation: "再通胀扩张",
  stagflation: "滞胀压力",
  recession_risk: "衰退防御",
  neutral_transition: "中性换挡",
};

const LIQUIDITY_REGIME_LABEL: Record<string, string> = {
  risk_on_easing: "流动性净释放",
  neutral_mixed: "流动性分化",
  tightening_fragile: "流动性收紧",
  deleveraging_stress: "去杠杆承压",
  unavailable: "暂无数据",
};

const VALUATION_POS_LABEL: Record<string, { label: string; toneClass: string }> = {
  below: { label: "低于估值区间", toneClass: "bg-[var(--gain-soft)] text-[var(--gain)]" },
  within: { label: "位于区间内", toneClass: "bg-secondary text-secondary-foreground" },
  above: { label: "高于估值区间", toneClass: "bg-[var(--caution-soft)] text-[var(--caution)]" },
};

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--primary)",
];

function fmtMoney(value: number | null | undefined, currency = "USD"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function fmtSignedMoney(value: number | null | undefined, currency = "USD"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${fmtMoney(value, currency)}`;
}

function fmtPct(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const prefix = signed && value > 0 ? "+" : "";
  return `${prefix}${value.toFixed(2)}%`;
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function PortfolioAdmin({ onUnauthorized, onAuthenticated, onOpenCompany }: Props) {
  const activeRef = usePageActive();
  const [dashboard, setDashboard] = useState<PortfolioDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [diagnosing, setDiagnosing] = useState(false);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [assetFilter, setAssetFilter] = useState("all");
  const swrPolledKeyRef = useRef<string | null>(null);

  const loadDashboard = useCallback(
    async (diagnosisId?: string, showSpinner = true, forceRefresh = false) => {
      if (showSpinner) {
        setLoading(true);
        setError("");
      }
      try {
        const params = new URLSearchParams();
        if (diagnosisId) params.set("diagnosisId", diagnosisId);
        if (forceRefresh) params.set("refresh", "1");
        const qs = params.toString();
        const query = qs ? `?${qs}` : "";
        const data = await adminApi<PortfolioDashboardResponse>(`portfolio/dashboard${query}`);
        if (!activeRef.current) return;
        setDashboard(data);
        setError("");
        onAuthenticated?.();
      } catch (err) {
        if (!activeRef.current) return;
        if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
          onUnauthorized?.();
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeRef.current) setLoading(false);
      }
    },
    [activeRef, onAuthenticated, onUnauthorized],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDashboard(undefined, false, false);
    }, 0);
    return () => clearTimeout(timer);
  }, [loadDashboard]);

  useEffect(() => {
    const cacheMeta = dashboard?.cache;
    if (!cacheMeta?.refreshing) {
      swrPolledKeyRef.current = null;
      return;
    }
    const pollKey = cacheMeta.syncedAt ?? dashboard?.retrievedAt ?? "refreshing";
    if (swrPolledKeyRef.current === pollKey) return;
    swrPolledKeyRef.current = pollKey;
    const timer = setTimeout(() => {
      void loadDashboard(undefined, false, false);
    }, 3500);
    return () => clearTimeout(timer);
  }, [dashboard?.cache, dashboard?.retrievedAt, loadDashboard]);

  async function handleRunDiagnosis() {
    setDiagnosing(true);
    setError("");
    setStatusMessage("");
    try {
      const res = await adminApi<{
        diagnosis: PortfolioAiDiagnosis;
        diagnosisHistory: PortfolioDiagnosisSummary[];
        retrievedAt: string;
      }>("portfolio/diagnose", { method: "POST" });
      if (!activeRef.current) return;
      setDashboard((prev) =>
        prev
          ? {
              ...prev,
              retrievedAt: res.retrievedAt,
              diagnosis: res.diagnosis,
              diagnosisHistory: res.diagnosisHistory,
            }
          : prev,
      );
      setStatusMessage("已生成并保存最新 AI 组合风控诊断。");
    } catch (err) {
      if (!activeRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (activeRef.current) setDiagnosing(false);
    }
  }

  const positions = useMemo(
    () => dashboard?.snapshot?.positions ?? [],
    [dashboard?.snapshot?.positions],
  );
  const filteredPositions = useMemo(() => {
    return positions.filter((pos) => {
      if (accountFilter !== "all" && pos.accountId !== accountFilter) return false;
      if (assetFilter === "equity_etf" && pos.assetType !== "equity" && pos.assetType !== "etf") return false;
      if (assetFilter === "option" && pos.assetType !== "option") return false;
      if (assetFilter === "other" && (pos.assetType === "equity" || pos.assetType === "etf" || pos.assetType === "option")) return false;
      return true;
    });
  }, [positions, accountFilter, assetFilter]);

  const filteredOrders = useMemo(() => {
    const rows = dashboard?.recentOrders ?? [];
    return accountFilter === "all" ? rows : rows.filter((o) => o.accountId === accountFilter);
  }, [dashboard?.recentOrders, accountFilter]);

  const filteredTransactions = useMemo(() => {
    const rows = dashboard?.transactions ?? [];
    return accountFilter === "all" ? rows : rows.filter((t) => t.accountId === accountFilter);
  }, [dashboard?.transactions, accountFilter]);

  const sectorChartData = useMemo(() => {
    const weights = dashboard?.snapshot?.exposure.sectorWeights ?? {};
    return Object.entries(weights)
      .slice(0, 7)
      .map(([name, value], idx) => ({
        name,
        value,
        fill: CHART_COLORS[idx % CHART_COLORS.length],
      }));
  }, [dashboard?.snapshot?.exposure.sectorWeights]);

  const assetClassChartData = useMemo(() => {
    const weights = dashboard?.snapshot?.exposure.assetClassWeights ?? {};
    return Object.entries(weights).map(([key, value], idx) => ({
      name: ASSET_CLASS_LABEL[key] ?? key,
      value,
      fill: CHART_COLORS[idx % CHART_COLORS.length],
    }));
  }, [dashboard?.snapshot?.exposure.assetClassWeights]);

  const stressChartData = useMemo(() => {
    const combined = [
      ...(dashboard?.snapshot?.stressTests ?? []),
      ...(dashboard?.marketContext?.macroStressTests ?? []),
    ];
    return combined.map((item) => ({
      label: item.label.replace("与波动率飙升", "· 升波").replace(/（.*?）/g, ""),
      drawdown: Math.abs(item.estimatedDrawdownPct),
      rawDrawdown: item.estimatedDrawdownPct,
      estimatedPnl: item.estimatedPnl,
    }));
  }, [dashboard?.snapshot?.stressTests, dashboard?.marketContext]);

  const brokenConnections = (dashboard?.connections ?? []).filter((c) => c.disabled);
  const staleAccounts = (dashboard?.accounts ?? []).filter((a) => a.isStale);

  if (loading && !dashboard) {
    return (
      <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        正在从 SnapTrade Personal 实时拉取账户、持仓、订单与流水…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部控制与状态条 */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <BriefcaseDollar size={18} strokeWidth={1.6} aria-hidden="true" />
            <span className="text-sm font-semibold">SnapTrade Personal 只读组合控制台</span>
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs text-secondary-foreground">
              {dashboard?.cache?.refreshing
                ? "后台同步中…"
                : dashboard?.cache?.source === "cache"
                  ? "D1 缓存命中"
                  : dashboard?.cache?.source === "stale-cache"
                    ? "D1 缓存 · 待更新"
                    : "实时拉取"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>快照同步时间：{fmtDateTime(dashboard?.cache?.syncedAt ?? dashboard?.retrievedAt)}</span>
            {dashboard?.marketContext.macroRegime && (
              <span>
                宏观体制：{MACRO_REGIME_LABEL[dashboard.marketContext.macroRegime] ?? dashboard.marketContext.macroRegime}
              </span>
            )}
            {dashboard?.marketContext.liquidityRegime && (
              <span>
                流动性：{LIQUIDITY_REGIME_LABEL[dashboard.marketContext.liquidityRegime] ?? dashboard.marketContext.liquidityRegime}
              </span>
            )}
            {(dashboard?.marketContext.curveSlope10y2yBps != null || dashboard?.marketContext.curveSlope10y3mBps != null) && (
              <span className={dashboard.marketContext.yieldCurveInverted ? "font-semibold text-[var(--danger)]" : ""}>
                {dashboard.marketContext.curveSlope10y2yBps != null ? `10Y-2Y：${Math.round(dashboard.marketContext.curveSlope10y2yBps)} bps` : ""}
                {dashboard.marketContext.curveSlope10y3mBps != null && (dashboard.marketContext.curveSlope10y3mBps < 0 || dashboard.marketContext.curveSlope10y2yBps == null)
                  ? `${dashboard.marketContext.curveSlope10y2yBps != null ? " · " : ""}10Y-3M：${Math.round(dashboard.marketContext.curveSlope10y3mBps)} bps`
                  : ""}
                {dashboard.marketContext.yieldCurveInverted
                  ? "（曲线倒挂）"
                  : dashboard.marketContext.yieldCurveStatus === "bull_steepening_uninvert"
                    ? "（牛陡解倒挂）"
                    : ""}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadDashboard(undefined, true, true)} disabled={loading}>
            <Refresh size={15} aria-hidden="true" />
            {loading ? "拉取中…" : "刷新实时数据"}
          </Button>
          <Button
            size="sm"
            onClick={() => void handleRunDiagnosis()}
            disabled={diagnosing || !dashboard?.configured || !positions.length}
          >
            <Play size={15} aria-hidden="true" />
            {diagnosing ? "诊断生成中…" : "生成 AI 风控诊断"}
          </Button>
        </div>
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">
          {error}
        </div>
      )}

      {statusMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-[var(--gain-soft)] p-3 text-sm text-[var(--gain)]">
          <CheckCircle size={16} aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {dashboard?.cache?.lastSyncError && (
        <div role="status" className="rounded-lg border border-[var(--caution)] bg-[var(--caution-soft)] px-4 py-2.5 text-xs text-[var(--caution)]">
          后台同步失败（当前展示最近一次成功缓存快照）：{dashboard.cache.lastSyncError}
        </div>
      )}

      {dashboard && (() => {
        const mc = dashboard.marketContext;
        const isCurveAlert = Boolean(mc.yieldCurveInverted || mc.yieldCurveStatus === "bull_steepening_uninvert");
        const alertSignals = (mc.activeMacroSignals ?? []).filter((s) => s.severity === "critical" || s.severity === "alert");
        const leadAlert = alertSignals[0] ?? null;
        if (!isCurveAlert && !leadAlert) return null;
        const badgeText = mc.yieldCurveInverted
          ? "美债倒挂预警"
          : mc.yieldCurveStatus === "bull_steepening_uninvert"
            ? "曲线解倒挂预警"
            : "宏观风险预警";
        const headline = (isCurveAlert ? mc.yieldCurveHeadlineZh : null) || leadAlert?.titleZh || "宏观风险预警";
        const whatItMeans = (isCurveAlert ? mc.yieldCurveWhatItMeansZh : null) || leadAlert?.whatItMeansZh || "";
        const portfolioImpact = (isCurveAlert ? mc.yieldCurvePortfolioImpactZh : null) || leadAlert?.portfolioImpactZh || "";
        const valuationImpact = (isCurveAlert ? mc.yieldCurveValuationImpactZh : null) || leadAlert?.valuationImpactZh || "";
        const isUninvertingOnly = Boolean(!mc.yieldCurveInverted && mc.yieldCurveStatus === "bull_steepening_uninvert");
        return (
          <section
            className={`rounded-lg border p-4 flex flex-col gap-2.5 ${
              isUninvertingOnly
                ? "border-[var(--caution)]/45 bg-[var(--caution-soft)]/35"
                : "border-[var(--danger)]/40 bg-[var(--danger-soft)]/35"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    isUninvertingOnly
                      ? "border-[var(--caution)]/35 bg-[var(--caution-soft)] text-[var(--caution)]"
                      : "border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]"
                  }`}
                >
                  {badgeText}
                </span>
                <span className="text-sm font-semibold">{headline}</span>
              </div>
              {isCurveAlert && (mc.curveSlope10y2yBps != null || mc.curveSlope10y3mBps != null) && (
                <span className={`text-xs font-mono font-semibold ${isUninvertingOnly ? "text-[var(--caution)]" : "text-[var(--danger)]"}`}>
                  {mc.curveSlope10y2yBps != null ? `10Y-2Y ${Math.round(mc.curveSlope10y2yBps)}bps` : ""}
                  {mc.curveSlope10y3mBps != null ? `${mc.curveSlope10y2yBps != null ? " · " : ""}10Y-3M ${Math.round(mc.curveSlope10y3mBps)}bps` : ""}
                </span>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-3 text-xs leading-relaxed">
              <div className="rounded-md bg-background/80 p-2.5">
                <div className="font-semibold">说明了什么</div>
                <p className="mt-1 text-muted-foreground">{whatItMeans}</p>
              </div>
              <div className="rounded-md bg-background/80 p-2.5">
                <div className="font-semibold">对仓位的影响</div>
                <p className="mt-1 text-muted-foreground">{portfolioImpact}</p>
              </div>
              <div className="rounded-md bg-background/80 p-2.5">
                <div className="font-semibold">对公司估值的影响</div>
                <p className="mt-1 text-muted-foreground">{valuationImpact}</p>
              </div>
            </div>
          </section>
        );
      })()}

      {/* 未配置凭证引导 */}
      {dashboard && !dashboard.configured && (
        <section className="rounded-lg border border-border bg-card p-6">
          <h2 className="text-base font-semibold">尚未配置 SnapTrade Personal 凭证</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            请勿在代码、配置文件或对话中贴入真实密钥。请将你的 SnapTrade Personal Key 写入本地 <code>.dev.vars</code> 或 Cloudflare Worker Secret：
          </p>
          <pre className="mt-3 overflow-x-auto rounded-md bg-secondary p-3 text-xs">
{`# 本地开发（.dev.vars，已被 .gitignore 忽略）
SNAPTRADE_CLIENT_ID=your-personal-client-id
SNAPTRADE_CONSUMER_KEY=your-personal-consumer-key

# 线上部署 Secret
npx wrangler secret put SNAPTRADE_CLIENT_ID
npx wrangler secret put SNAPTRADE_CONSUMER_KEY`}
          </pre>
        </section>
      )}

      {/* 断连连接 / 部分接口失败 / 陈旧数据警告 */}
      {brokenConnections.length > 0 && (
        <section role="alert" className="flex items-start gap-3 rounded-lg border border-[var(--caution)] bg-[var(--caution-soft)] p-4 text-sm text-[var(--caution)]">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <div className="font-semibold">检测到已失效或断开的券商连接</div>
            <div className="mt-1 text-xs">
              {brokenConnections.map((c) => `${c.brokerageName}（${c.connectionType}）`).join("、")} 当前处于禁用状态，返回的数据可能为最后缓存。请前往 SnapTrade Dashboard 重新验证授权。
            </div>
          </div>
        </section>
      )}

      {dashboard && dashboard.partialFailures.length > 0 && (
        <section role="alert" className="flex items-start gap-3 rounded-lg border border-[var(--caution)] bg-[var(--caution-soft)] p-4 text-sm text-[var(--caution)]">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">部分账户或接口拉取失败（其余成功数据已保留）</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
              {dashboard.partialFailures.map((f, idx) => (
                <li key={`${f.scope}-${f.accountId ?? idx}`}>
                  [{f.scope}] {f.accountName ?? f.accountId ?? "全局"}：{f.message}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {staleAccounts.length > 0 && (
        <div className="rounded-lg border border-border bg-secondary/60 px-4 py-2.5 text-xs text-muted-foreground">
          提示：{staleAccounts.map((a) => a.displayName).join("、")} 的券商上游数据时间戳距今已超过 24 小时（券商可能按日更新而非实时推送）。
        </div>
      )}

      {/* 账户总览（严格保留各账户原币种余额/买力/借款） */}
      {dashboard?.configured && (
        <section className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">券商账户与分币种余额（{dashboard.accounts.length}）</h2>
            <span className="text-xs text-muted-foreground">{dashboard.fxNote}</span>
          </div>

          {dashboard.accounts.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
              当前 SnapTrade Personal 账号下未返回任何券商账户。请确认已在 SnapTrade Dashboard 完成至少一家券商连接。
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {dashboard.accounts.map((acct) => (
                <div key={acct.accountId} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{acct.displayName}</div>
                      <div className="text-xs text-muted-foreground">
                        {acct.brokerageName} · {acct.maskedNumber || "无尾号"} · {acct.kind} / {acct.cashOrMargin}
                      </div>
                    </div>
                    {acct.allocationPct !== null && (
                      <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium tabular-nums">
                        占比 {acct.allocationPct.toFixed(1)}%
                      </span>
                    )}
                  </div>

                  <div className="flex items-baseline justify-between border-t border-border pt-2">
                    <span className="text-xs text-muted-foreground">账户净值（原币种）</span>
                    <span className="text-base font-semibold tabular-nums">
                      {acct.reportedNetValue
                        ? fmtMoney(acct.reportedNetValue.amount, acct.reportedNetValue.currency)
                        : fmtMoney(acct.estimatedBaseNetValue, dashboard.baseCurrency)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <div className="text-muted-foreground">现金余额</div>
                      <div className="mt-0.5 font-medium tabular-nums">
                        {acct.cashBalances.length
                          ? acct.cashBalances.map((c) => fmtMoney(c.amount, c.currency)).join(" / ")
                          : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">购买力</div>
                      <div className="mt-0.5 font-medium tabular-nums">
                        {acct.buyingPower && acct.buyingPower.length
                          ? acct.buyingPower.map((bp) => `${fmtMoney(bp.amount, bp.currency)}${bp.basis ? ` (${bp.basis})` : ""}`).join(" / ")
                          : "—"}
                      </div>
                    </div>
                  </div>

                  {acct.marginLoans && acct.marginLoans.length > 0 && (
                    <div className="text-xs text-[var(--caution)]">
                      融资借款：{acct.marginLoans.map((l) => fmtMoney(l.amount, l.currency)).join(" / ")}
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t border-border pt-2 text-[11px] text-muted-foreground">
                    <span>持仓头寸：{acct.positionsCount} 笔</span>
                    <span>券商更新：{fmtDateTime(acct.balancesAsOf ?? acct.positionsAsOf)}</span>
                  </div>

                  {acct.partialErrors.length > 0 && (
                    <div className="rounded bg-[var(--danger-soft)] px-2 py-1 text-[11px] text-[var(--danger)]">
                      {acct.partialErrors.join("；")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 核心风控 KPI + 保证金安全边际 */}
      {dashboard?.snapshot && (
        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">估算总净资产（{dashboard.baseCurrency}）</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">
              {fmtMoney(dashboard.snapshot.exposure.netEquity, dashboard.baseCurrency)}
            </div>
            <div className="mt-1 text-xs text-muted-foreground tabular-nums">
              现金 {fmtMoney(dashboard.snapshot.exposure.cashTotal, dashboard.baseCurrency)}（{dashboard.snapshot.exposure.cashWeightPct.toFixed(1)}%）
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">总敞口 / 净敞口</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">
              {fmtMoney(dashboard.snapshot.exposure.grossExposure, dashboard.baseCurrency)}
            </div>
            <div className="mt-1 text-xs text-muted-foreground tabular-nums">
              净敞口 {fmtMoney(dashboard.snapshot.exposure.netExposure, dashboard.baseCurrency)} · Beta {dashboard.snapshot.exposure.factorExposures.portfolio_beta ?? "—"}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">集中度（Top1 / Top5 / HHI）</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">
              {dashboard.snapshot.exposure.top1WeightPct.toFixed(1)}% / {dashboard.snapshot.exposure.top5WeightPct.toFixed(1)}%
            </div>
            <div className="mt-1 text-xs text-muted-foreground tabular-nums">
              HHI {dashboard.snapshot.exposure.hhi.toFixed(0)} · 期权名义 {fmtMoney(dashboard.snapshot.exposure.optionNotional, dashboard.baseCurrency)}
            </div>
          </div>

          {dashboard.snapshot.margin && (
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">保证金安全边际</span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${MARGIN_STATUS_META[dashboard.snapshot.margin.status]?.toneClass ?? ""}`}>
                  {MARGIN_STATUS_META[dashboard.snapshot.margin.status]?.label ?? dashboard.snapshot.margin.status}
                </span>
              </div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">
                {fmtMoney(dashboard.snapshot.margin.excessLiquidity, dashboard.baseCurrency)}
              </div>
              <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                维持估计 {fmtMoney(dashboard.snapshot.margin.maintenanceRequirement, dashboard.baseCurrency)} · 杠杆 {dashboard.snapshot.margin.leverageRatio.toFixed(2)}x
              </div>
            </div>
          )}
        </section>
      )}

      {/* 行业分布 / 资产配置 / 压力测试图表 */}
      {dashboard?.snapshot && (
        <section className="grid gap-4 lg:grid-cols-3">
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="text-sm font-semibold">板块敞口权重</h3>
            {sectorChartData.length === 0 ? (
              <p className="mt-4 text-xs text-muted-foreground">暂无非现金持仓板块数据</p>
            ) : (
              <ChartContainer config={{ value: { label: "占比%" } }} className="mt-3 h-56 w-full">
                <BarChart data={sectorChartData} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" unit="%" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={88} tick={{ fontSize: 11 }} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="value" radius={4}>
                    {sectorChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            )}
          </div>

          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="text-sm font-semibold">资产类别配置</h3>
            {assetClassChartData.length === 0 ? (
              <p className="mt-4 text-xs text-muted-foreground">暂无资产数据</p>
            ) : (
              <div className="mt-3 flex flex-col gap-3">
                <ChartContainer config={{ value: { label: "占比%" } }} className="h-44 w-full">
                  <PieChart>
                    <Pie data={assetClassChartData} dataKey="value" nameKey="name" innerRadius={40} outerRadius={68} paddingAngle={2}>
                      {assetClassChartData.map((entry) => (
                        <Cell key={entry.name} fill={entry.fill} />
                      ))}
                    </Pie>
                    <ChartTooltip content={<ChartTooltipContent />} />
                  </PieChart>
                </ChartContainer>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {assetClassChartData.map((item) => (
                    <span key={item.name} className="text-muted-foreground tabular-nums">
                      {item.name} {item.value.toFixed(1)}%
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="text-sm font-semibold">情景压力测试预估回撤</h3>
            <ChartContainer config={{ drawdown: { label: "回撤%" } }} className="mt-3 h-56 w-full">
              <BarChart data={stressChartData} margin={{ left: 0, right: 12 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} interval={0} />
                <YAxis unit="%" tick={{ fontSize: 11 }} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="drawdown" fill="var(--danger)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ChartContainer>
          </div>
        </section>
      )}

      {/* AI 组合风控诊断 */}
      {(dashboard?.diagnosis || (dashboard?.diagnosisHistory.length ?? 0) > 0) && (
        <section className="rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-semibold">AI 仓位风控诊断</h2>
              {dashboard?.diagnosis && (
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${RISK_RATING_META[dashboard.diagnosis.riskRating]?.toneClass ?? ""}`}>
                  {RISK_RATING_META[dashboard.diagnosis.riskRating]?.label ?? dashboard.diagnosis.riskRating}
                </span>
              )}
            </div>
            {dashboard?.diagnosisHistory && dashboard.diagnosisHistory.length > 1 && (
              <Select
                value={dashboard.diagnosis?.diagnosisId ?? ""}
                onValueChange={(id) => void loadDashboard(id, true, false)}
              >
                <SelectTrigger className="w-64">
                  <SelectValue placeholder="切换历史诊断" />
                </SelectTrigger>
                <SelectContent>
                  {dashboard.diagnosisHistory.map((item) => (
                    <SelectItem key={item.diagnosisId} value={item.diagnosisId}>
                      {fmtDateTime(item.createdAt)} · {RISK_RATING_META[item.riskRating]?.label ?? item.riskRating}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {dashboard?.diagnosis && (
            <div className="mt-4 flex flex-col gap-4 text-sm">
              <div>
                <div className="text-base font-semibold">{dashboard.diagnosis.headline}</div>
                <p className="mt-1 leading-relaxed text-muted-foreground">{dashboard.diagnosis.summary}</p>
                <div className="mt-1 text-xs text-muted-foreground">
                  模型：{dashboard.diagnosis.model} · 生成于 {fmtDateTime(dashboard.diagnosis.createdAt)}
                </div>
              </div>

              {dashboard.diagnosis.topRisks.length > 0 && (
                <div className="grid gap-3 md:grid-cols-2">
                  {dashboard.diagnosis.topRisks.map((risk, idx) => (
                    <div key={`${risk.title}-${idx}`} className="rounded-md border border-border bg-secondary/40 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{risk.title}</span>
                        <span className="text-xs uppercase text-muted-foreground">{risk.severity}</span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{risk.detail}</p>
                      {risk.relatedTickers.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {risk.relatedTickers.map((tk) => (
                            <span key={tk} className="rounded bg-background px-1.5 py-0.5 text-[11px] font-medium">
                              {tk}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-3">
                {dashboard.diagnosis.optionAndMarginReview && (
                  <div className="rounded-md border border-border p-3">
                    <div className="text-xs font-semibold text-muted-foreground">期权与保证金审查</div>
                    <p className="mt-1 text-xs leading-relaxed">{dashboard.diagnosis.optionAndMarginReview}</p>
                  </div>
                )}
                {dashboard.diagnosis.valuationAlignmentNotes && (
                  <div className="rounded-md border border-border p-3">
                    <div className="text-xs font-semibold text-muted-foreground">站内估值锚点对齐</div>
                    <p className="mt-1 text-xs leading-relaxed">{dashboard.diagnosis.valuationAlignmentNotes}</p>
                  </div>
                )}
                {dashboard.diagnosis.macroRegimeAlignmentNotes && (
                  <div className="rounded-md border border-border p-3">
                    <div className="text-xs font-semibold text-muted-foreground">宏观体制与收益率曲线匹配</div>
                    <p className="mt-1 text-xs leading-relaxed">{dashboard.diagnosis.macroRegimeAlignmentNotes}</p>
                  </div>
                )}
              </div>

              {dashboard.diagnosis.suggestedActions.length > 0 && (
                <div className="rounded-md border border-border p-3">
                  <div className="text-xs font-semibold text-muted-foreground">风控建议（仅研究参考，不自动交易）</div>
                  <ul className="mt-2 space-y-2">
                    {dashboard.diagnosis.suggestedActions.map((act, idx) => (
                      <li key={`${act.priority}-${idx}`} className="flex items-start gap-2 text-xs">
                        <span className="rounded bg-secondary px-1.5 py-0.5 font-semibold uppercase">{act.priority}</span>
                        <div>
                          <span className="font-medium">{act.action}</span>
                          <span className="text-muted-foreground"> — {act.rationale}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 持仓 / 近期订单 / 交易流水标签页 */}
      {dashboard?.configured && (
        <Tabs defaultValue="positions" className="rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList>
              <TabsTrigger value="positions">统一持仓（{filteredPositions.length}）</TabsTrigger>
              <TabsTrigger value="orders">近 24h 订单（{filteredOrders.length}）</TabsTrigger>
              <TabsTrigger value="transactions">近期流水（{filteredTransactions.length}）</TabsTrigger>
            </TabsList>

            <div className="flex flex-wrap items-center gap-2">
              <Select value={accountFilter} onValueChange={setAccountFilter}>
                <SelectTrigger className="w-44">
                  <SelectValue placeholder="按账户筛选" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部账户</SelectItem>
                  {dashboard.accounts.map((a) => (
                    <SelectItem key={a.accountId} value={a.accountId}>
                      {a.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={assetFilter} onValueChange={setAssetFilter}>
                <SelectTrigger className="w-36">
                  <SelectValue placeholder="资产类型" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部类别</SelectItem>
                  <SelectItem value="equity_etf">股票与 ETF</SelectItem>
                  <SelectItem value="option">期权</SelectItem>
                  <SelectItem value="other">数字资产/债券/其他</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <TabsContent value="positions" className="mt-4">
            {filteredPositions.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">当前筛选条件下暂无持仓头寸。</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>标的 / 合约</TableHead>
                      <TableHead>账户</TableHead>
                      <TableHead className="text-right">数量</TableHead>
                      <TableHead className="text-right">成本 / 现价</TableHead>
                      <TableHead className="text-right">市值（原币种）</TableHead>
                      <TableHead className="text-right">未实现盈亏</TableHead>
                      <TableHead className="text-right">组合占比</TableHead>
                      <TableHead>Spontra 站内估值</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredPositions.map((pos: PortfolioPosition) => {
                      const valMeta = pos.researchLink?.pricePosition ? VALUATION_POS_LABEL[pos.researchLink.pricePosition] : null;
                      return (
                        <TableRow key={pos.positionId}>
                          <TableCell>
                            <div className="flex flex-col">
                              <div className="flex items-center gap-1.5 font-medium">
                                <span>{pos.displaySymbol}</span>
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground">
                                  {ASSET_CLASS_LABEL[pos.assetType] ?? pos.assetType}
                                </span>
                                {pos.cashEquivalent && (
                                  <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    计入现金
                                  </span>
                                )}
                              </div>
                              {pos.optionDetails ? (
                                <span className="text-xs text-muted-foreground">
                                  {pos.optionDetails.underlyingTicker} · {pos.optionDetails.optionType.toUpperCase()} {pos.optionDetails.strikePrice ?? "—"} · 到期 {pos.optionDetails.expirationDate} · 名义 {fmtMoney(pos.optionDetails.notionalValue, dashboard.baseCurrency)}
                                </span>
                              ) : (
                                <span className="truncate text-xs text-muted-foreground">
                                  {pos.description || pos.sector || "—"}
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div>{pos.accountName}</div>
                            <div>{pos.brokerageName}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{pos.quantity}</TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            <div>{fmtMoney(pos.price, pos.currency)}</div>
                            <div className="text-muted-foreground">成本 {fmtMoney(pos.costBasis, pos.currency)}</div>
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            <div>{fmtMoney(pos.marketValue, pos.currency)}</div>
                            {pos.currency !== dashboard.baseCurrency && (
                              <div className="text-[11px] text-muted-foreground">
                                ≈ {fmtMoney(pos.estimatedBaseMarketValue, dashboard.baseCurrency)}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className={`text-right text-xs tabular-nums ${(pos.unrealizedPnl ?? 0) >= 0 ? "text-[var(--gain)]" : "text-[var(--danger)]"}`}>
                            <div>{fmtSignedMoney(pos.unrealizedPnl, pos.currency)}</div>
                            <div>{fmtPct(pos.unrealizedPnlPct, true)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{pos.weightPct.toFixed(2)}%</TableCell>
                          <TableCell>
                            {pos.researchLink?.covered ? (
                              <button
                                type="button"
                                onClick={() => onOpenCompany?.(pos.ticker)}
                                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-secondary"
                              >
                                {valMeta ? (
                                  <span className={`rounded px-1.5 py-0.5 text-[11px] ${valMeta.toneClass}`}>
                                    {valMeta.label}
                                    {pos.researchLink.gapToBasePct !== null ? ` (${fmtPct(pos.researchLink.gapToBasePct, true)})` : ""}
                                  </span>
                                ) : (
                                  <span>查看估值研报</span>
                                )}
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            ) : (
                              <span className="text-xs text-muted-foreground">未覆盖</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="orders" className="mt-4">
            {filteredOrders.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">当前筛选条件下过去 24 小时暂无近期订单记录。</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>标的</TableHead>
                      <TableHead>账户</TableHead>
                      <TableHead>方向 / 类型</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">数量 / 成交</TableHead>
                      <TableHead className="text-right">价格</TableHead>
                      <TableHead>提交时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredOrders.map((order) => (
                      <TableRow key={order.orderId}>
                        <TableCell className="font-medium">{order.symbol}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{order.accountName}</TableCell>
                        <TableCell className="text-xs uppercase">{order.action} · {order.orderType}</TableCell>
                        <TableCell className="text-xs uppercase">{order.status}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {order.filledQuantity ?? 0} / {order.totalQuantity ?? "—"}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {fmtMoney(order.executionPrice ?? order.limitPrice ?? order.stopPrice, order.currency ?? dashboard.baseCurrency)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{fmtDateTime(order.timePlaced)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="transactions" className="mt-4">
            {filteredTransactions.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">当前筛选条件下近 30 天暂无交易与资金流水记录。</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>日期</TableHead>
                      <TableHead>账户</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead>标的 / 说明</TableHead>
                      <TableHead className="text-right">数量</TableHead>
                      <TableHead className="text-right">金额</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredTransactions.map((tx) => (
                      <TableRow key={tx.transactionId}>
                        <TableCell className="text-xs text-muted-foreground">{fmtDateTime(tx.date)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{tx.accountName}</TableCell>
                        <TableCell className="text-xs uppercase">{tx.type}</TableCell>
                        <TableCell className="max-w-xs truncate text-xs">
                          {tx.symbol ? <strong className="mr-1.5">{tx.symbol}</strong> : null}
                          <span className="text-muted-foreground">{tx.description || "—"}</span>
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{tx.units ?? "—"}</TableCell>
                        <TableCell className="text-right text-xs font-medium tabular-nums">
                          {fmtSignedMoney(tx.amount, tx.currency ?? dashboard.baseCurrency)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
