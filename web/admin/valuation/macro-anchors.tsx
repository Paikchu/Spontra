import { Button } from "@/web/shared/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type { LiveMarketDaily } from "@/src/foundation/financials/market-daily-contract";
import type { ValuationModelResult } from "@/src/agents/company/valuation/contract";
import type { MacroStageResponse } from "@/src/agents/market/macro/stage/contract";
import { fmtDate, fmtMoney } from "../admin-utils";
import { fmtPct, numFont } from "./format";

export function NormalSpectrumStrip({
  low,
  base,
  high,
  quotePrice,
  quoteDate,
  currency,
  market,
}: {
  low: number;
  base: number;
  high: number;
  quotePrice: number | null;
  quoteDate: string | null;
  currency: string;
  market?: LiveMarketDaily;
}) {
  const valLow = Math.min(low, base, high);
  const valHigh = Math.max(low, base, high);
  const wLow = market?.currency === currency ? market.fiftyTwoWeekLow : null;
  const wHigh = market?.currency === currency ? market.fiftyTwoWeekHigh : null;
  let axisLow = wLow != null ? Math.min(wLow, valLow, quotePrice ?? valLow) : Math.min(valLow, quotePrice ?? valLow);
  let axisHigh = wHigh != null ? Math.max(wHigh, valHigh, quotePrice ?? valHigh) : Math.max(valHigh, quotePrice ?? valHigh);
  if (axisHigh <= axisLow) {
    const pad = Math.max(Math.abs(axisLow) * 0.05, 1);
    axisLow -= pad;
    axisHigh += pad;
  }
  const span = axisHigh - axisLow;
  const pctOf = (v: number) => `${Math.min(100, Math.max(0, ((v - axisLow) / span) * 100)).toFixed(2)}%`;
  const leftPct = Math.min(100, Math.max(0, ((valLow - axisLow) / span) * 100));
  const rightPct = Math.min(100, Math.max(0, ((valHigh - axisLow) / span) * 100));
  return (
    <section aria-label="12 个月正常经营区间光谱">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-foreground">12 个月正常经营区间（{currency}）</span>
        <span className={`text-xs text-muted-foreground ${numFont}`}>
          下限 {fmtMoney(low, currency)} · 基准 {fmtMoney(base, currency)} · 上限 {fmtMoney(high, currency)}
        </span>
      </div>
      <div className="val-spectrum-track">
        <div className="val-spectrum-rail">
          <div
            className="val-spectrum-band"
            style={{ left: `${leftPct.toFixed(2)}%`, width: `${Math.max(1.5, rightPct - leftPct).toFixed(2)}%` }}
          />
          <span
            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary"
            style={{ left: pctOf(base) }}
            title={`基准 ${fmtMoney(base, currency)}`}
          />
          {quotePrice != null && Number.isFinite(quotePrice) && (
            <span
              className="absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-foreground"
              style={{ left: pctOf(quotePrice) }}
              title={`参考价 ${fmtMoney(quotePrice, currency)}`}
            />
          )}
        </div>
      </div>
      <div className={`mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground ${numFont}`}>
        <span>{wLow != null && axisLow === wLow ? `52 周低点 ${fmtMoney(wLow, currency)}` : `区间起点 ${fmtMoney(axisLow, currency)}`}</span>
        {quotePrice != null && Number.isFinite(quotePrice) && (
          <span className="font-medium text-foreground">
            参考价 {fmtMoney(quotePrice, currency)}{quoteDate ? ` (${quoteDate})` : ""}
          </span>
        )}
        <span>{wHigh != null && axisHigh === wHigh ? `52 周高点 ${fmtMoney(wHigh, currency)}` : `区间上限 ${fmtMoney(axisHigh, currency)}`}</span>
      </div>
    </section>
  );
}

export function MacroAnchorsSection({
  model,
  currency,
  liveMacro,
  onOpenMacro,
}: {
  model: ValuationModelResult;
  currency: string;
  liveMacro?: MacroStageResponse | null;
  onOpenMacro?: () => void;
}) {
  const anchors = model.macroAnchors;
  const stresses = model.macroStressTests ?? [];
  const liveCurve = liveMacro?.yieldCurveAnalysis ?? null;
  const liveDiscount = liveMacro?.valuationPack?.discountAnchors ?? null;
  const liveAsOf = liveMacro?.asOf ?? null;
  const anchorAsOf = anchors?.asOf ?? null;
  const liveIsNewer = Boolean(liveAsOf && (!anchorAsOf || liveAsOf > anchorAsOf));

  const frozenSlope2y = anchors?.curveSlope10y2yBps ?? null;
  const frozenSlope3m = anchors?.curveSlope10y3mBps ?? null;
  const frozenIsInverted = Boolean(
    anchors
      ? (anchors.yieldCurveInverted ?? ((frozenSlope2y != null && frozenSlope2y < 0) || (frozenSlope3m != null && frozenSlope3m < 0)))
      : false,
  );
  const frozenIsUninverting = anchors?.yieldCurveStatus === "bull_steepening_uninvert";
  const frozenCurveAlert = frozenIsInverted || frozenIsUninverting;

  const liveSlope2y = liveDiscount?.curveSlope10y2yBps ?? null;
  const liveSlope3m = liveDiscount?.curveSlope10y3mBps ?? null;
  const liveIsInverted = Boolean(
    liveCurve
      ? liveCurve.isInverted
      : ((liveSlope2y != null && liveSlope2y < 0) || (liveSlope3m != null && liveSlope3m < 0)),
  );
  const liveIsUninverting = liveCurve?.status === "bull_steepening_uninvert";
  const liveCurveAlert = liveIsInverted || liveIsUninverting;

  const useLiveCurveAlert = liveCurveAlert;
  const showCurveAlert = useLiveCurveAlert || frozenCurveAlert;
  const alertIsInverted = useLiveCurveAlert ? liveIsInverted : frozenIsInverted;
  const alertHeadline = useLiveCurveAlert
    ? (liveCurve?.headlineZh || (liveIsInverted ? "美债收益率曲线处于倒挂预警区间" : "美债收益率曲线解除倒挂"))
    : (anchors?.yieldCurveSummaryZh || (frozenIsInverted ? "美债收益率曲线处于倒挂预警区间" : "美债收益率曲线解除倒挂"));
  const alertImpact = useLiveCurveAlert
    ? (liveCurve?.valuationImpactZh || null)
    : (anchors?.yieldCurveValuationImpactZh || null);
  const alertDays = useLiveCurveAlert
    ? (liveIsInverted && (liveCurve?.inversionDurationDays ?? 0) > 0 ? liveCurve!.inversionDurationDays : null)
    : (frozenIsInverted && (anchors?.curveInversionDays ?? 0) > 0 ? anchors!.curveInversionDays! : null);
  const liveDivergedFromFrozen = Boolean(
    useLiveCurveAlert
    && (!anchors
      || !frozenCurveAlert
      || (liveCurve?.status && anchors.yieldCurveStatus && liveCurve.status !== anchors.yieldCurveStatus)
      || liveIsNewer),
  );
  const frozenNormalizedInLive = Boolean(!useLiveCurveAlert && frozenCurveAlert && liveMacro);

  const extraAlerts = (() => {
    const liveNonCurve = (liveMacro?.signals ?? []).filter(
      (s) => (s.severity === "critical" || s.severity === "alert") && s.category !== "yield_curve",
    );
    const frozenNonCurve = (anchors?.activeMacroSignals ?? []).filter(
      (s) => (s.severity === "critical" || s.severity === "alert") && s.category !== "yield_curve",
    );
    const frozenIds = new Set(frozenNonCurve.map((s) => s.signalId));
    const seen = new Set<string>();
    const merged: Array<{ signalId: string; titleZh: string; valuationImpactZh: string; tag?: string }> = [];

    for (const sig of liveNonCurve) {
      if (seen.has(sig.signalId)) continue;
      seen.add(sig.signalId);
      const isLiveUpdate = Boolean(!anchors || !frozenIds.has(sig.signalId) || liveIsNewer);
      merged.push({
        signalId: sig.signalId,
        titleZh: sig.titleZh,
        valuationImpactZh: sig.valuationImpactZh,
        tag: isLiveUpdate ? "实时" : undefined,
      });
    }
    for (const sig of frozenNonCurve) {
      if (seen.has(sig.signalId)) continue;
      seen.add(sig.signalId);
      merged.push({
        signalId: sig.signalId,
        titleZh: sig.titleZh,
        valuationImpactZh: sig.valuationImpactZh,
        tag: liveMacro ? "报告锚点期" : undefined,
      });
    }
    return merged.slice(0, 4);
  })();

  if (!anchors && !stresses.length && !showCurveAlert && !extraAlerts.length) return null;

  return (
    <section className="flex flex-col gap-3" aria-label="宏观定锚与压力测试">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground">宏观定锚与压力测试</span>
          {anchors && <span className={`text-xs text-muted-foreground ${numFont}`}>锚点截至 {fmtDate(anchors.asOf)}</span>}
          {liveDivergedFromFrozen && liveAsOf && (
            <span className={`val-badge ${numFont}`} data-tone={alertIsInverted ? "down" : "warn"}>
              实时宏观更新 {fmtDate(liveAsOf)}
            </span>
          )}
        </div>
        {onOpenMacro && (
          <Button type="button" size="sm" variant="outline" onClick={onOpenMacro}>
            宏观与估值锚
          </Button>
        )}
      </div>
      {anchors && (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <dt className="text-xs text-muted-foreground">10Y 无风险锚</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.riskFree10y, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">隐含 ERP</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.impliedErp, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">HY 信用利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{anchors.hyOasBps != null ? `${Math.round(anchors.hyOasBps)} bps` : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">长期名义增长</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.longRunNominalGrowth, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">10Y-2Y 利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont} ${frozenSlope2y != null && frozenSlope2y < 0 ? "text-[var(--danger)]" : ""}`}>
              {frozenSlope2y != null ? `${Math.round(frozenSlope2y)} bps` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">10Y-3M 利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont} ${frozenSlope3m != null && frozenSlope3m < 0 ? "text-[var(--danger)]" : ""}`}>
              {frozenSlope3m != null ? `${Math.round(frozenSlope3m)} bps` : "—"}
            </dd>
          </div>
        </dl>
      )}
      {showCurveAlert && (
        <div
          className={`rounded-md border p-3 text-xs leading-relaxed ${
            alertIsInverted
              ? "border-[var(--danger)]/40 bg-[var(--danger-soft)]/40"
              : "border-[var(--caution)]/45 bg-[var(--caution-soft)]/35"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className={`flex flex-wrap items-center gap-2 font-semibold ${alertIsInverted ? "text-[var(--danger)]" : "text-[var(--caution)]"}`}>
              <span>{alertHeadline}</span>
              {alertDays != null && (
                <span className="text-muted-foreground">（已持续 {alertDays} 个交易日）</span>
              )}
            </div>
            {useLiveCurveAlert && (liveSlope2y != null || liveSlope3m != null) && (
              <span className={`font-semibold ${numFont} ${alertIsInverted ? "text-[var(--danger)]" : "text-[var(--caution)]"}`}>
                实时 {liveSlope2y != null ? `10Y-2Y ${Math.round(liveSlope2y)}bps` : ""}
                {liveSlope3m != null ? `${liveSlope2y != null ? " · " : ""}10Y-3M ${Math.round(liveSlope3m)}bps` : ""}
              </span>
            )}
          </div>
          {liveDivergedFromFrozen && (
            <p className="mt-1 text-[11px] font-medium text-foreground/85">
              {anchorAsOf
                ? liveIsNewer
                  ? `实时宏观变化（截至 ${fmtDate(liveAsOf)}），晚于本估值报告锚点日期（${fmtDate(anchorAsOf)}）；上方折现参数仍为报告冻结值。`
                  : `实时宏观状态已更新（截至 ${fmtDate(liveAsOf)}），与报告冻结锚点存在差异；上方折现参数仍为报告冻结值。`
                : `实时宏观监控（截至 ${fmtDate(liveAsOf)}）。`}
            </p>
          )}
          {frozenNormalizedInLive && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              报告锚点日期（{fmtDate(anchorAsOf)}）处于曲线预警；最新实时曲线（{fmtDate(liveAsOf)}）已恢复常规。
            </p>
          )}
          {alertImpact && (
            <p className="mt-1 text-muted-foreground">{alertImpact}</p>
          )}
        </div>
      )}
      {extraAlerts.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {extraAlerts.map((sig) => (
            <div
              key={sig.signalId}
              className="rounded-md border border-[var(--caution)]/40 bg-[var(--caution-soft)]/30 p-2.5 text-xs leading-relaxed"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-foreground">{sig.titleZh}</span>
                {sig.tag && <span className="val-badge shrink-0" data-tone={sig.tag === "实时" ? "warn" : "neutral"}>{sig.tag}</span>}
              </div>
              <p className="mt-0.5 text-muted-foreground">{sig.valuationImpactZh}</p>
            </div>
          ))}
        </div>
      )}
      {stresses.length > 0 && (
        <div className="val-table-wrap mt-3" role="region" aria-label="宏观压力情景表" tabIndex={0}>
          <Table className={numFont}>
            <TableHeader>
              <TableRow>
                <TableHead>压力情景</TableHead>
                <TableHead className="text-right">压力 WACC</TableHead>
                <TableHead className="text-right">每股价值</TableHead>
                <TableHead className="text-right">较基准变动</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stresses.map(s => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.labelZh || s.labelEn}</TableCell>
                  <TableCell className="text-right">{fmtPct(s.stressedWacc, 2)}</TableCell>
                  <TableCell className="text-right font-semibold">{fmtMoney(s.stressedPerShare, currency)}</TableCell>
                  <TableCell className="text-right" style={{ color: s.changePercent >= 0 ? "var(--gain)" : "var(--danger)" }}>
                    {`${s.changePercent >= 0 ? "+" : ""}${s.changePercent.toFixed(1)}%`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
