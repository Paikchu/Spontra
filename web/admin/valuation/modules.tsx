import { useMemo, useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis,
  Radar, RadarChart, XAxis, YAxis,
} from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type {
  ValuationEvidence,
  ValuationModelResult,
  ValuationPublication,
} from "@/src/agents/company/valuation/contract";
import { fmtMoney } from "../admin-utils";
import {
  CONFIDENCE_LABELS,
  CitedText,
  DIMENSION_KEYS,
  DIMENSION_LABELS,
  FACTOR_LABELS,
  METHOD_LABELS,
  buildInspectorCases,
  fmtCompactCount,
  fmtCompactMoney,
  fmtMultiple,
  fmtPct,
  fmtSignedPct,
  fmtSignedPerShare,
  numFont,
  trimmed,
} from "./format";

export function ExpectationsGapModule({
  report,
  model,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  model: ValuationModelResult | null;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const frontier = model?.impliedFrontier ?? [];
  const implied = model?.implied ?? null;
  const mc = model?.managementComparison ?? null;
  const peers = model?.peers ?? null;
  const baseGrowth = implied?.baseAverage ?? (frontier[0] ? frontier[0].impliedRevenueGrowth - frontier[0].gapToBase : null);
  const frontierChartData = frontier.map(pt => ({
    label: Math.abs(pt.marginDeltaPp) < 0.05 ? "基准" : `${pt.marginDeltaPp > 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp`,
    implied: Number((pt.impliedRevenueGrowth * 100).toFixed(2)),
    base: baseGrowth != null ? Number((baseGrowth * 100).toFixed(2)) : null,
  }));
  const mcMetricLabel = (metric: string) => ({
    revenue: "总营收",
    segment_revenue: "分部营收",
    operating_margin: "营业利润率",
    eps: "每股收益",
    capex: "资本开支",
    fcf: "自由现金流",
    rpo: "RPO",
  }[metric] ?? metric);
  const fmtMcValue = (metric: string, val: number) =>
    metric === "operating_margin" ? fmtPct(val, 1) : metric === "eps" ? fmtMoney(val, currency) : fmtCompactMoney(val, currency);

  return (
    <div className="flex flex-col gap-5">
      {trimmed(report.sections.expectationsGap) && (
        <p className="max-w-[75ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
          <CitedText text={report.sections.expectationsGap} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
        </p>
      )}
      {frontier.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">2D 市场隐含营收增速边界</h3>
            {baseGrowth != null && <span className={`text-xs text-muted-foreground ${numFont}`}>基准假设均值 {fmtPct(baseGrowth)}</span>}
          </div>
          <ChartContainer
            className="aspect-auto h-52 w-full"
            config={{
              implied: { label: "隐含增速 (%)", color: "var(--primary)" },
              base: { label: "基准均值 (%)", color: "var(--muted-foreground)" },
            }}
          >
            <LineChart accessibilityLayer data={frontierChartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" />
              <YAxis width={48} tickFormatter={v => `${v}%`} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line type="monotone" dataKey="implied" stroke="var(--color-implied)" strokeWidth={2} isAnimationActive={false} />
              {baseGrowth != null && <Line type="monotone" dataKey="base" dot={false} stroke="var(--color-base)" strokeDasharray="4 4" isAnimationActive={false} />}
            </LineChart>
          </ChartContainer>
          <div className="val-table-wrap" role="region" aria-label="隐含增速边界明细" tabIndex={0}>
            <Table className={numFont}>
              <TableHeader>
                <TableRow>
                  <TableHead>营业利润率假设</TableHead>
                  <TableHead className="text-right">隐含营收增速</TableHead>
                  <TableHead className="text-right">较基准预期差</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {frontier.map((pt, idx) => (
                  <TableRow key={idx}>
                    <TableCell>
                      {fmtPct(pt.operatingMargin)}{" "}
                      <span className="text-xs text-muted-foreground">
                        ({Math.abs(pt.marginDeltaPp) < 0.05 ? "基准" : `${pt.marginDeltaPp > 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp`})
                      </span>
                    </TableCell>
                    <TableCell className="text-right">{fmtPct(pt.impliedRevenueGrowth)}</TableCell>
                    <TableCell className="text-right font-semibold" style={{ color: pt.gapToBase < -0.002 ? "var(--gain)" : pt.gapToBase > 0.002 ? "var(--danger)" : undefined }}>
                      {fmtSignedPct(pt.gapToBase)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : implied && (
        <dl className="grid gap-4 sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">当前股价隐含营收增速</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(implied.implied)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">基准假设均值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(implied.baseAverage)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">预期差</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtSignedPct(implied.gap)}</dd></div>
        </dl>
      )}

      {mc && (mc.rows.length > 0 || trimmed(mc.explanation)) && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-foreground">管理层公开指引对照</h3>
          {mc.rows.length > 0 && (
            <div className="val-table-wrap" role="region" aria-label="管理层指引对照表" tabIndex={0}>
              <Table className={numFont}>
                <TableHeader>
                  <TableRow>
                    <TableHead>指标 / 财年</TableHead>
                    <TableHead className="text-right">管理层目标</TableHead>
                    <TableHead className="text-right">基准模型</TableHead>
                    <TableHead className="text-right">差异</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mc.rows.map((row, idx) => (
                    <TableRow key={idx}>
                      <TableCell>{mcMetricLabel(row.metric)} · FY{row.fiscalYear} (Y{row.year})</TableCell>
                      <TableCell className="text-right">{fmtMcValue(row.metric, row.target)}</TableCell>
                      <TableCell className="text-right">{fmtMcValue(row.metric, row.base)}</TableCell>
                      <TableCell className="text-right font-semibold">{fmtSignedPct(row.gap)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {trimmed(mc.explanation) && (
            <p className="max-w-[75ch] text-xs leading-relaxed text-muted-foreground">
              <CitedText text={mc.explanation} trailingIds={mc.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
            </p>
          )}
        </div>
      )}

      {peers && (peers.qualitySpread || (peers.peerQuality?.length ?? 0) > 0) && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">同业基本面质量与估值对照</h3>
            {peers.basis && <span className="text-xs text-muted-foreground">口径：{peers.basis}</span>}
          </div>
          {peers.qualitySpread && (
            <div className="grid gap-4 sm:grid-cols-3">
              {[
                { label: "TTM 营收增速", s: peers.qualitySpread.subjectGrowth, p: peers.qualitySpread.peerMedianGrowth },
                { label: "TTM 营业利润率", s: peers.qualitySpread.subjectMargin, p: peers.qualitySpread.peerMedianMargin },
                { label: "CapEx / EBITDA", s: peers.qualitySpread.subjectCapexToEbitda, p: peers.qualitySpread.peerMedianCapexToEbitda },
              ].map(item => (item.s != null || item.p != null) ? (
                <div key={item.label}>
                  <div className="text-xs text-muted-foreground">{item.label}</div>
                  <div className={`mt-1 flex items-baseline gap-2 text-xs ${numFont}`}>
                    <span className="font-semibold text-foreground">本公司 {fmtPct(item.s)}</span>
                    <span className="text-muted-foreground">同业中位数 {fmtPct(item.p)}</span>
                  </div>
                </div>
              ) : null)}
            </div>
          )}
          {peers.peerQuality && peers.peerQuality.length > 0 && (
            <div className="val-table-wrap" role="region" aria-label="同业对比表" tabIndex={0}>
              <Table className={numFont}>
                <TableHeader>
                  <TableRow>
                    <TableHead>同业</TableHead>
                    <TableHead className="text-right">营收增速</TableHead>
                    <TableHead className="text-right">营业利润率</TableHead>
                    <TableHead className="text-right">CapEx/EBITDA</TableHead>
                    <TableHead className="text-right">EV/EBITDA</TableHead>
                    <TableHead className="text-right">P/E</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {peers.peerQuality.map(peer => (
                    <TableRow key={peer.ticker}>
                      <TableCell className="font-semibold">{peer.ticker}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.revenueGrowthTtm)}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.operatingMarginTtm)}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.capexToEbitdaTtm)}</TableCell>
                      <TableCell className="text-right">{fmtMultiple(peer.evToEbitda)}</TableCell>
                      <TableCell className="text-right">{fmtMultiple(peer.peRatio)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ScenarioInspectorModule({
  report,
  model,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  model: ValuationModelResult;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const cases = useMemo(() => buildInspectorCases(model), [model]);
  const [selectedKey, setSelectedKey] = useState("base");
  const [shareMode, setShareMode] = useState<"revenue" | "ebit">("revenue");
  const activeCase = cases.find(c => c.key === selectedKey) ?? cases.find(c => c.key === "base") ?? cases[0];
  if (!activeCase) return null;

  const entry = activeCase.entry;
  const fcffDrivers = entry.drivers.modelType === "fcff" ? entry.drivers : null;
  const segments = entry.result.segments ?? [];
  const driverSegMap = new Map((fcffDrivers?.segments ?? []).map(s => [s.id, s]));
  const yearly = entry.result.yearly ?? [];
  const chartRows = yearly.map(row => ({
    year: `Y${row.year}`,
    revenue: row.revenue ?? 0,
    capex: fcffDrivers && "capitalPlan" in fcffDrivers.path && fcffDrivers.path.capitalPlan ? (row.capex ?? 0) : (row.reinvestment ?? 0),
    cashFlow: row.cashFlow,
  }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="选择估值情景">
        {cases.map(item => {
          const active = item.key === activeCase.key;
          return (
            <Button
              key={item.key}
              type="button"
              size="sm"
              variant={active ? "default" : "outline"}
              className={numFont}
              onClick={() => setSelectedKey(item.key)}
            >
              {item.label} · {fmtMoney(item.perShare, currency)}
            </Button>
          );
        })}
      </div>

      <dl className="grid gap-4 py-1 sm:grid-cols-3 lg:grid-cols-6">
        <div><dt className="text-xs text-muted-foreground">加权价值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtMoney(activeCase.perShare, currency)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">DCF 每股值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtMoney(entry.result.perShare, currency)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">终值占比</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(entry.result.terminalShare, 0)}</dd></div>
        {"probability" in entry && entry.probability != null && (
          <div><dt className="text-xs text-muted-foreground">概率权重</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(entry.probability, 0)}</dd></div>
        )}
        {entry.result.sotpPerShare != null && Math.abs(entry.result.sotpPerShare) > 1e-6 && (
          <div><dt className="text-xs text-muted-foreground">SOTP 调整</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtSignedPerShare(entry.result.sotpPerShare, currency)}</dd></div>
        )}
        {entry.result.terminalEconomicShares != null && entry.result.terminalEconomicShares > 0 && (
          <div><dt className="text-xs text-muted-foreground">终期稀释股本</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtCompactCount(entry.result.terminalEconomicShares)}</dd></div>
        )}
      </dl>

      {entry.narrative && (
        <p className="max-w-[75ch] text-sm leading-relaxed text-foreground">
          <CitedText text={entry.narrative} trailingIds={entry.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
        </p>
      )}

      {entry.assumptions && (
        <div className="grid gap-4 md:grid-cols-3">
          {([["营收路径", entry.assumptions.revenue], ["利润率路径", entry.assumptions.margin], ["资本开支路径", entry.assumptions.capex]] as const).map(([label, judge]) => (
            <div key={label}>
              <h4 className="text-xs font-semibold text-foreground">{label}</h4>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <CitedText text={judge.rationale} trailingIds={judge.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
              </p>
            </div>
          ))}
        </div>
      )}

      {(entry.triggers.length > 0 || entry.invalidation.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {entry.triggers.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">情景触发信号</h4>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground">
                {entry.triggers.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
          )}
          {entry.invalidation.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">情景失效条件</h4>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
                {entry.invalidation.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {fcffDrivers && ((fcffDrivers.sotpAdjustments?.length ?? 0) > 0 || fcffDrivers.sharePath) && (
        <div className="grid gap-4 md:grid-cols-2">
          {(fcffDrivers.sotpAdjustments?.length ?? 0) > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">SOTP 非经营项调整</h4>
              <ul className="mt-2 space-y-2 text-xs">
                {fcffDrivers.sotpAdjustments!.map((item, idx) => (
                  <li key={idx}>
                    <div className={`flex justify-between gap-2 font-medium text-foreground ${numFont}`}>
                      <span>{item.name} ({item.basis})</span>
                      <span>{fmtCompactMoney(item.equityValue, currency)}</span>
                    </div>
                    <p className="text-muted-foreground">
                      <CitedText text={item.rationale} trailingIds={item.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {fcffDrivers.sharePath && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">终期稀释股本路径</h4>
              <p className={`mt-1 text-xs font-medium text-foreground ${numFont}`}>
                {fmtCompactCount(model.shares.economic)} → {fmtCompactCount(entry.result.terminalEconomicShares)}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <CitedText text={fcffDrivers.sharePath.rationale} trailingIds={fcffDrivers.sharePath.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
              </p>
            </div>
          )}
        </div>
      )}

      {segments.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-foreground">分部营收与 EBIT 驱动拆解（{segments.length} 个分部）</h4>
            <div className="flex gap-1.5">
              <Button type="button" size="sm" variant={shareMode === "revenue" ? "default" : "outline"} onClick={() => setShareMode("revenue")}>终期营收占比</Button>
              <Button type="button" size="sm" variant={shareMode === "ebit" ? "default" : "outline"} onClick={() => setShareMode("ebit")}>终期 EBIT 占比</Button>
            </div>
          </div>
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-secondary">
            {segments.map((seg, idx) => {
              const raw = shareMode === "revenue" ? seg.revenueShareEnd : Math.max(0, seg.ebitShareEnd);
              const total = segments.reduce((s, x) => s + (shareMode === "revenue" ? x.revenueShareEnd : Math.max(0, x.ebitShareEnd)), 0);
              const pct = total > 0 ? (raw / total) * 100 : 0;
              return pct > 0.5 ? (
                <div
                  key={seg.id}
                  style={{ width: `${pct.toFixed(2)}%`, background: `var(--chart-${(idx % 5) + 1})` }}
                  title={`${seg.name}: ${pct.toFixed(1)}%`}
                />
              ) : null;
            })}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {segments.map(seg => {
              const last = seg.yearly.at(-1);
              const drv = driverSegMap.get(seg.id);
              const cagr = last && seg.revenue0 > 0 && last.revenue > 0 ? Math.pow(last.revenue / seg.revenue0, 1 / seg.yearly.length) - 1 : null;
              return (
                <div key={seg.id} className="text-xs">
                  <div className="flex items-baseline justify-between gap-2 font-semibold text-foreground">
                    <span>{seg.name}</span>
                    {cagr != null && <span className={numFont}>CAGR {fmtSignedPct(cagr)}</span>}
                  </div>
                  <div className={`mt-1 text-muted-foreground ${numFont}`}>
                    {fmtCompactMoney(seg.revenue0, currency)} → {fmtCompactMoney(last?.revenue, currency)} · 占比 {fmtPct(seg.revenueShareEnd, 0)}
                  </div>
                  <div className={`text-muted-foreground ${numFont}`}>
                    终期 EBIT {fmtCompactMoney(last?.operatingIncome, currency)} ({fmtPct(last?.operatingMargin)}) · EBIT 占比 {fmtPct(seg.ebitShareEnd, 0)}
                  </div>
                  {drv?.rationale && (
                    <p className="mt-1.5 leading-relaxed text-muted-foreground">
                      <CitedText text={drv.rationale} trailingIds={drv.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {yearly.length > 0 && (
        <div className="flex flex-col gap-3">
          {fcffDrivers && (
            <ChartContainer
              className="aspect-auto h-52 w-full"
              config={{
                revenue: { label: "营收", color: "var(--chart-1)" },
                capex: { label: "资本开支 / 再投资", color: "var(--chart-3)" },
                cashFlow: { label: "自由现金流", color: "var(--gain)" },
              }}
            >
              <BarChart accessibilityLayer data={chartRows}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="year" />
                <YAxis width={64} tickFormatter={v => fmtCompactMoney(Number(v), currency)} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="revenue" fill="var(--color-revenue)" radius={2} isAnimationActive={false} />
                <Bar dataKey="capex" fill="var(--color-capex)" radius={2} isAnimationActive={false} />
                <Bar dataKey="cashFlow" radius={2} isAnimationActive={false}>
                  {chartRows.map((row, idx) => (
                    <Cell key={idx} fill={row.cashFlow >= 0 ? "var(--gain)" : "var(--danger)"} />
                  ))}
                </Bar>
              </BarChart>
            </ChartContainer>
          )}
          <div className="val-table-wrap" role="region" aria-label="逐年经营路径明细表" tabIndex={0}>
            <Table className={numFont}>
              <TableHeader>
                <TableRow>
                  <TableHead>年份</TableHead>
                  <TableHead className="text-right">收入</TableHead>
                  <TableHead className="text-right">税后营业利润</TableHead>
                  <TableHead className="text-right">资本开支 / 再投资</TableHead>
                  <TableHead className="text-right">自由现金流</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {yearly.map(row => (
                  <TableRow key={row.year}>
                    <TableCell>第 {row.year} 年</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.revenue, report.currency)}</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.nopat, report.currency)}</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.capex ?? row.reinvestment, report.currency)}</TableCell>
                    <TableCell className="text-right font-semibold" style={{ color: row.cashFlow >= 0 ? "var(--gain)" : "var(--danger)" }}>
                      {fmtCompactMoney(row.cashFlow, report.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

export function TriangulationModule({
  model,
  referencePrice,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  model: ValuationModelResult;
  referencePrice: number | null;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const [preset, setPreset] = useState<"judged" | "dcf" | "equal">("judged");
  const methods = model.methods ?? [];
  const applicable = methods.filter(m => m.low != null && m.base != null && m.high != null);
  const weightOf = (method: typeof methods[number]) => {
    if (preset === "judged") return model.triangulation?.weights[method.method] ?? method.weight;
    if (preset === "dcf") return method.method === "dcf" ? 1 : 0;
    return applicable.some(a => a.method === method.method) ? 1 / Math.max(1, applicable.length) : 0;
  };
  const composite = (() => {
    if (preset === "judged" && model.triangulation) {
      return { low: model.triangulation.low, base: model.triangulation.base, high: model.triangulation.high };
    }
    const items = applicable.map(m => ({ m, w: weightOf(m) })).filter(x => x.w > 0);
    const total = items.reduce((s, x) => s + x.w, 0);
    if (total <= 0) return null;
    return {
      low: items.reduce((s, x) => s + (x.w / total) * x.m.low!, 0),
      base: items.reduce((s, x) => s + (x.w / total) * x.m.base!, 0),
      high: items.reduce((s, x) => s + (x.w / total) * x.m.high!, 0),
    };
  })();

  const rows = [
    ...methods.map(m => ({ id: m.method, title: METHOD_LABELS[m.method] ?? m.label, weight: weightOf(m), low: m.low, base: m.base, high: m.high, isComp: false })),
    ...(composite ? [{ id: "composite", title: preset === "judged" ? "多方法加权综合" : "本地权重对照预览", weight: 1, ...composite, isComp: true }] : []),
  ];
  const vals = rows.flatMap(r => [r.low, r.base, r.high]).filter((v): v is number => v != null && Number.isFinite(v));
  if (referencePrice != null && referencePrice > 0) vals.push(referencePrice);
  const loBound = vals.length ? Math.max(0, Math.min(...vals) * 0.92) : 0;
  const hiBound = vals.length ? Math.max(...vals) * 1.08 : 1;
  const span = Math.max(hiBound - loBound, 1);
  const frac = (v: number) => `${Math.min(100, Math.max(0, ((v - loBound) / span) * 100)).toFixed(2)}%`;

  return (
    <div className="flex flex-col gap-3">
      {applicable.length >= 2 && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={preset === "judged" ? "default" : "outline"} onClick={() => setPreset("judged")}>评审权重</Button>
          <Button type="button" size="sm" variant={preset === "dcf" ? "default" : "outline"} onClick={() => setPreset("dcf")}>纯 DCF</Button>
          <Button type="button" size="sm" variant={preset === "equal" ? "default" : "outline"} onClick={() => setPreset("equal")}>均权对照</Button>
        </div>
      )}
      <div className="space-y-3">
        {rows.map(row => (
          <div key={row.id} className={row.isComp ? "pt-2" : ""}>
            <div className={`flex flex-wrap items-baseline justify-between gap-2 text-xs ${numFont}`}>
              <span className="font-semibold text-foreground">{row.title} · 权重 {fmtPct(row.weight, 0)}</span>
              <span className="text-muted-foreground">
                {row.base != null ? `基准 ${fmtMoney(row.base, currency)}` : "不适用"}
                {row.low != null && row.high != null ? ` (${fmtMoney(row.low, currency)}–${fmtMoney(row.high, currency)})` : ""}
              </span>
            </div>
            <div className="relative mt-1.5 h-3 w-full rounded-full bg-secondary">
              {row.low != null && row.high != null && (
                <div
                  className="val-spectrum-band"
                  style={{
                    left: frac(Math.min(row.low, row.high)),
                    width: `${Math.max(2, ((Math.max(row.low, row.high) - Math.min(row.low, row.high)) / span) * 100).toFixed(2)}%`,
                  }}
                />
              )}
              {row.base != null && (
                <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary" style={{ left: frac(row.base) }} />
              )}
              {referencePrice != null && referencePrice > 0 && (
                <span className="absolute top-0 h-3 w-0.5 bg-foreground" style={{ left: frac(referencePrice) }} title={`参考价 ${fmtMoney(referencePrice, currency)}`} />
              )}
            </div>
          </div>
        ))}
      </div>
      {model.triangulation?.dispersion != null && (
        <p className={`text-xs text-muted-foreground ${numFont}`}>
          方法间基准离散度 {model.triangulation.dispersion.toFixed(2)}x{model.triangulation.dispersion > 2 ? "（高于 2.0x 警戒线，请重点检视权重）" : "（收敛）"}
        </p>
      )}
      {model.consensus && (
        <p className={`text-xs text-muted-foreground ${numFont}`}>
          卖方一致目标价均值 {fmtMoney(model.consensus.mean, currency)}
          {model.consensus.low != null && model.consensus.high != null ? `（区间 ${fmtMoney(model.consensus.low, currency)}–${fmtMoney(model.consensus.high, currency)}）` : ""}
          {model.consensus.count != null ? ` · ${model.consensus.count} 家机构` : ""}
          {model.consensus.evidenceId && evidenceMap.has(model.consensus.evidenceId) && (
            <CitedText text="" trailingIds={[model.consensus.evidenceId]} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
          )}
        </p>
      )}
      {model.methodWeights && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">各估值方法权重依据</summary>
          <div className="mt-2 space-y-2">
            {(["dcf", "ev_ebitda_forward", "pe_forward"] as const).map(key => {
              const item = model.methodWeights?.[key];
              if (!item?.rationale) return null;
              return (
                <div key={key}>
                  <span className={`font-semibold text-foreground ${numFont}`}>{METHOD_LABELS[key]} ({fmtPct(item.weight, 0)})：</span>
                  <CitedText text={item.rationale} trailingIds={item.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} className="text-muted-foreground" />
                </div>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

export function SensitivityModule({ model, referencePrice, currency }: { model: ValuationModelResult; referencePrice: number | null; currency: string }) {
  const [selected, setSelected] = useState<{ r: number; c: number } | null>(null);
  const grid = model.sensitivityGrid;
  if (!grid || !grid.rowLabels.length || !grid.colLabels.length) {
    return (
      <div className="val-table-wrap" role="region" aria-label="单因素敏感性表" tabIndex={0}>
        <Table className={numFont}>
          <TableHeader><TableRow><TableHead>因子</TableHead><TableHead>步长</TableHead><TableHead className="text-right">每股价值</TableHead><TableHead className="text-right">变动幅度</TableHead></TableRow></TableHeader>
          <TableBody>
            {model.sensitivities.map((s, idx) => (
              <TableRow key={idx}>
                <TableCell>{FACTOR_LABELS[s.factor] ?? s.factor}</TableCell>
                <TableCell>{s.step}</TableCell>
                <TableCell className="text-right">{fmtMoney(s.perShare, currency)}</TableCell>
                <TableCell className="text-right">{fmtSignedPct(s.changePercent)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }
  const anchor = referencePrice && referencePrice > 0 ? referencePrice : model.range.base;
  const isZero = (lbl: string) => ["0", "0pp", "0.0pp", "+0pp", "0%", "基准"].includes(lbl.trim().toLowerCase());
  const centerR = Math.max(0, grid.rowLabels.findIndex(isZero));
  const centerC = Math.max(0, grid.colLabels.findIndex(isZero));
  const selVal = selected ? grid.values[selected.r]?.[selected.c] ?? null : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>行：{FACTOR_LABELS[grid.rowFactor] ?? grid.rowFactor} · 列：{FACTOR_LABELS[grid.colFactor] ?? grid.colFactor}</span>
        <span>单位：{currency}/股</span>
      </div>
      <div className="grid gap-1.5 overflow-x-auto" style={{ gridTemplateColumns: `80px repeat(${grid.colLabels.length}, minmax(64px, 1fr))` }}>
        <div className="text-xs text-muted-foreground" />
        {grid.colLabels.map((lbl, c) => (
          <div key={c} className={`text-center text-xs ${c === centerC ? "font-semibold text-foreground" : "text-muted-foreground"} ${numFont}`}>{lbl}</div>
        ))}
        {grid.rowLabels.map((rLbl, r) => (
          <div key={r} className="contents">
            <div className={`flex items-center text-xs ${r === centerR ? "font-semibold text-foreground" : "text-muted-foreground"} ${numFont}`}>{rLbl}</div>
            {grid.colLabels.map((_, c) => {
              const v = grid.values[r]?.[c] ?? null;
              const ratio = v != null && anchor > 0 ? (v - anchor) / anchor : 0;
              const bg = v == null ? "var(--secondary)" : ratio > 0.005 ? "var(--gain-soft)" : ratio < -0.005 ? "var(--danger-soft)" : "var(--card)";
              const color = v == null ? "var(--muted-foreground)" : ratio > 0.005 ? "var(--gain)" : ratio < -0.005 ? "var(--danger)" : "var(--foreground)";
              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  className="val-heatmap-cell"
                  data-center={r === centerR && c === centerC ? "true" : undefined}
                  data-selected={selected?.r === r && selected?.c === c ? "true" : undefined}
                  style={{ background: bg, color }}
                  onClick={() => setSelected(cur => cur?.r === r && cur?.c === c ? null : { r, c })}
                >
                  {v != null && Number.isFinite(v) ? v.toFixed(1) : "—"}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {selected && (
        <div className={`text-xs ${numFont}`}>
          {(FACTOR_LABELS[grid.rowFactor] ?? grid.rowFactor)} {grid.rowLabels[selected.r]} × {(FACTOR_LABELS[grid.colFactor] ?? grid.colFactor)} {grid.colLabels[selected.c]}：
          <strong>{selVal != null ? ` ${fmtMoney(selVal, currency)}` : " 触发约束无解"}</strong>
          {selVal != null && anchor > 0 ? `（较锚点 ${fmtSignedPct((selVal - anchor) / anchor)}）` : ""}
        </div>
      )}
    </div>
  );
}

export function DimensionsRadarModule({
  report,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string>(report.dimensions[0]?.key ?? "businessQuality");
  const complete = report.reportStatus === "ready" && report.weightedScore != null && DIMENSION_KEYS.every(k => report.dimensions.some(d => d.key === k && d.score != null));
  const activeDim = report.dimensions.find(d => d.key === selectedKey) ?? report.dimensions[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_1fr]">
      <div>
        {complete && (
          <ChartContainer className="h-60 w-full" config={{ score: { label: "评分", color: "var(--primary)" } }}>
            <RadarChart data={report.dimensions.map(d => ({ label: DIMENSION_LABELS[d.key]?.label ?? d.key, score: d.score }))}>
              <PolarGrid />
              <PolarAngleAxis dataKey="label" />
              <PolarRadiusAxis domain={[0, 10]} tick={false} />
              <Radar dataKey="score" fill="var(--color-score)" fillOpacity={0.14} stroke="var(--color-score)" isAnimationActive={false} />
              <ChartTooltip content={<ChartTooltipContent />} />
            </RadarChart>
          </ChartContainer>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {report.dimensions.map(d => (
            <Button
              key={d.key}
              type="button"
              size="sm"
              variant={activeDim?.key === d.key ? "default" : "outline"}
              className={numFont}
              onClick={() => setSelectedKey(d.key)}
            >
              {DIMENSION_LABELS[d.key]?.label ?? d.key} · {d.score ?? "—"}
            </Button>
          ))}
        </div>
      </div>
      {activeDim && (
        <div className="flex flex-col gap-2">
          <div className={`flex flex-wrap items-baseline justify-between gap-2 ${numFont}`}>
            <span className="font-semibold text-foreground">
              {DIMENSION_LABELS[activeDim.key]?.label ?? activeDim.key}
              {DIMENSION_LABELS[activeDim.key] ? ` · 权重 ${fmtPct(DIMENSION_LABELS[activeDim.key]!.weight, 0)}` : ""}
              {activeDim.confidence ? ` · 置信度 ${CONFIDENCE_LABELS[activeDim.confidence] ?? activeDim.confidence}` : ""}
            </span>
            <span className="text-base font-bold text-foreground">{activeDim.score != null ? `${activeDim.score.toFixed(1)}/10` : "—"}</span>
          </div>
          <p className="text-sm leading-relaxed text-foreground">
            <CitedText
              text={activeDim.rationale}
              trailingIds={[...activeDim.supportingEvidenceIds, ...activeDim.counterEvidenceIds]}
              citationOrder={citationOrder}
              evidenceMap={evidenceMap}
              onCite={onCite}
            />
          </p>
          {activeDim.gaps.map((g, i) => <p key={i} className="text-xs text-muted-foreground">缺口：{g}</p>)}
          {activeDim.nextCheck && <p className="text-xs text-muted-foreground">下一验证点：{activeDim.nextCheck}</p>}
        </div>
      )}
    </div>
  );
}

