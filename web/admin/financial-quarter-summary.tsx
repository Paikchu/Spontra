import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { useId, useState } from "react";
import { Search } from "reicon-react";
import type { FinancialMaintenanceMetric, FinancialMaintenancePeriod } from "@/src/foundation/financials/maintenance-contract";
import { displayFinancialValue } from "./financial-maintenance-state";
import "./financial-quarter-summary.css";

const currencies: Record<string, string> = { USD: "美元", CNY: "人民币", EUR: "欧元", JPY: "日元", HKD: "港元", GBP: "英镑", CAD: "加元", AUD: "澳元" };
const totals = new Set(["revenue", "gross", "operating", "pretax", "net"]);
const decimalPattern = /^-?\d+(?:\.\d+)?$/;

function scaleExponent(scale: number): number | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const exponent = Math.log10(scale);
  return Number.isInteger(exponent) && Math.abs(exponent) <= 20 ? exponent : null;
}

/** Shift decimal strings without converting disclosed amounts into floating-point numbers. */
function shiftDecimal(value: string, places: number): string {
  const negative = value.startsWith("-");
  const [integer, fraction = ""] = value.replace(/^-/, "").split(".");
  const digits = integer! + fraction;
  const point = integer!.length + places;
  const shifted = point <= 0 ? `0.${"0".repeat(-point)}${digits}`
    : point >= digits.length ? digits + "0".repeat(point - digits.length)
    : `${digits.slice(0, point)}.${digits.slice(point)}`;
  const normalized = shifted.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return negative && /[1-9]/.test(normalized) ? `-${normalized}` : normalized;
}

function accountingValue(value: string): string {
  const formatted = displayFinancialValue(value);
  return value.startsWith("-") ? `(${formatted.slice(1)})` : formatted;
}

function nativeUnit(metric: FinancialMaintenanceMetric): string {
  const currency = currencies[metric.unit] ?? metric.unit;
  if (metric.scale === 1) return currency || "单位未说明";
  if (metric.scale === 1_000_000) return `百万${currency}`;
  if (metric.scale === 1_000) return `千${currency}`;
  if (metric.scale === 1_000_000_000) return `十亿${currency}`;
  return `× ${displayFinancialValue(String(metric.scale))} ${currency}`.trim();
}

function metricDisplay(metric: FinancialMaintenanceMetric | undefined, commonCurrency: string | null, millions: boolean) {
  if (!metric || metric.value === null) return { value: "—", unit: "", exact: "暂无数据" };
  const exponent = scaleExponent(metric.scale);
  const numeric = decimalPattern.test(metric.value);
  const exact = exponent !== null && numeric
    ? `${displayFinancialValue(shiftDecimal(metric.value, exponent))} ${currencies[metric.unit] ?? metric.unit}`.trim()
    : `${displayFinancialValue(metric.value)} ${nativeUnit(metric)}`;
  if (commonCurrency && exponent !== null && numeric) {
    return { value: accountingValue(shiftDecimal(metric.value, exponent - (millions ? 6 : 0))), unit: "", exact };
  }
  return { value: numeric ? accountingValue(metric.value) : metric.value, unit: nativeUnit(metric), exact };
}

function periodLabel(period: FinancialMaintenancePeriod) {
  return period.fiscalLabel && period.fiscalLabel !== period.periodEnd ? `${period.fiscalLabel} · ${period.periodEnd}` : period.periodEnd;
}

export function FinancialQuarterSummary({ periods }: { periods: FinancialMaintenancePeriod[] }) {
  const [chosenPeriod, setChosenPeriod] = useState("");
  const [chosenComparison, setChosenComparison] = useState("");
  const [group, setGroup] = useState<"income" | "business">("income");
  const [search, setSearch] = useState("");
  const [millions, setMillions] = useState(true);
  const ordered = [...periods].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const available = ordered.filter(period => period.metrics.some(metric => metric.value !== null));
  const current = ordered.find(period => period.periodEnd === chosenPeriod) ?? available[0] ?? ordered[0];
  const comparison = chosenComparison === "none" ? undefined
    : ordered.find(period => period.periodEnd === chosenComparison && period.periodEnd !== current?.periodEnd)
      ?? available.find(period => period.periodEnd !== current?.periodEnd);
  const visiblePeriods = [current, comparison].filter((period): period is FinancialMaintenancePeriod => Boolean(period));
  const metricMaps = visiblePeriods.map(period => new Map(period.metrics.map(metric => [metric.id, metric])));
  const allMetrics = new Map<string, FinancialMaintenanceMetric>();
  for (const period of visiblePeriods) for (const metric of period.metrics) if (!allMetrics.has(metric.id)) allMetrics.set(metric.id, metric);
  const rows = [...allMetrics.values()].filter(metric => (group === "business") === metric.id.startsWith("segment:") && metric.label.toLowerCase().includes(search.trim().toLowerCase()));
  const shownMetrics = metricMaps.flatMap(metrics => rows.flatMap(row => {
    const metric = metrics.get(row.id);
    return metric && metric.value !== null ? [metric] : [];
  }));
  const firstUnit = shownMetrics[0]?.unit;
  const commonCurrency = firstUnit && currencies[firstUnit] && shownMetrics.every(metric => metric.unit === firstUnit && scaleExponent(metric.scale) !== null && decimalPattern.test(metric.value!)) ? firstUnit : null;
  const periodSelectId = useId();
  const compareSelectId = useId();
  const unitSelectId = useId();

  return <section className="fqs-summary" aria-label="季度摘要">
    {!current ? <p className="fqs-empty">无季度数据</p> : <>
      <div className="fqs-controls">
        <div className="flex flex-col gap-1">
          <label htmlFor={periodSelectId}><span>查看季度</span></label>
          <Select value={current.periodEnd} onValueChange={value => {
            setChosenPeriod(value);
            if (chosenComparison === value) setChosenComparison("");
          }}>
            <SelectTrigger id={periodSelectId} aria-label="季度摘要查看季度" className="w-52 max-w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{ordered.map(period => <SelectItem key={period.periodEnd} value={period.periodEnd}>{periodLabel(period)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={compareSelectId}><span>对比季度</span></label>
          <Select value={comparison?.periodEnd ?? "none"} onValueChange={setChosenComparison}>
            <SelectTrigger id={compareSelectId} aria-label="季度摘要对比季度" className="w-52 max-w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">不对比</SelectItem>
              {ordered.filter(period => period.periodEnd !== current.periodEnd).map(period => <SelectItem key={period.periodEnd} value={period.periodEnd}>{periodLabel(period)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {commonCurrency && (
          <div className="fqs-unit-control flex flex-col gap-1">
            <label htmlFor={unitSelectId}><span>金额显示</span></label>
            <Select value={millions ? "million" : "base"} onValueChange={value => setMillions(value === "million")}>
              <SelectTrigger id={unitSelectId} aria-label="季度摘要金额单位" className="w-36 max-w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="million">百万{currencies[commonCurrency]}</SelectItem>
                <SelectItem value="base">{currencies[commonCurrency]}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <div className="fqs-filters">
        <div className="fqs-groups" role="group" aria-label="季度摘要内容"><button type="button" aria-pressed={group === "income"} onClick={() => setGroup("income")}>利润与费用</button><button type="button" aria-pressed={group === "business"} onClick={() => setGroup("business")}>业务收入</button></div>
        <label className="fqs-search"><Search size={18} strokeWidth={1.5} aria-hidden="true" /><input aria-label="搜索季度摘要项目" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索项目" /></label>
      </div>
      {commonCurrency && <p className="fqs-table-meta">单位：{millions ? "百万" : ""}{currencies[commonCurrency]}</p>}
      <div className="min-w-0" tabIndex={0} role="region" aria-label="季度摘要比较表">
        <Table className="min-w-[28rem] tabular-nums [&_td]:text-right [&_th:not(:first-child)]:text-right"><TableHeader><TableRow><TableHead scope="col">项目</TableHead>{visiblePeriods.map(period => <TableHead scope="col" key={period.periodEnd}><strong>{period.fiscalLabel || period.periodEnd}</strong><span className="block text-xs font-normal text-muted-foreground">{period.periodStart ? `${period.periodStart} — ${period.periodEnd}` : `截至 ${period.periodEnd}`}</span></TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.map(row => <TableRow key={row.id} className={totals.has(row.id) ? "font-semibold" : undefined}><TableHead className="sticky left-0 z-10 bg-background whitespace-normal" scope="row">{row.label}</TableHead>{metricMaps.map((metrics, index) => {
            const metric = metrics.get(row.id);
            const display = metricDisplay(metric, commonCurrency, millions);
            return <TableCell key={visiblePeriods[index]!.periodEnd} data-missing={!metric || metric.value === null} title={display.exact} aria-label={display.exact}><span>{display.value}</span>{display.unit && <small>{display.unit}</small>}</TableCell>;
          })}</TableRow>)}</TableBody></Table>
        {!rows.length && <p className="fqs-empty" role="status">{search ? "无匹配项目" : group === "business" ? "无业务收入明细" : "无利润与费用数据"}</p>}
      </div>
    </>}
  </section>;
}
