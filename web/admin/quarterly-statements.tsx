import "./quarterly-statements.css";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { useEffect, useRef, useState } from 'react';
import type { BusinessMapCharts } from '@/src/api/admin/types/business-map-admin';
import { FLOW_METRICS, incomeDetailsBefore, incomeDetailId, type BusinessFlowQuarter, type FlowAmount, type FlowMetric } from '@/src/foundation/financials/business-flow-contract';
import type { CapitalLine, CapitalQuarter } from '@/src/foundation/financials/capital-structure-contract';
import { translateStatementLabel } from './financial-statement-presentation';
import { adminApi } from './admin-api';
import { INCOME_STATEMENT_LABELS, isAdminUnauthorized } from './admin-utils';

type Chart = 'profit' | 'cash' | 'balance';
const CHARTS: Array<[Chart, string]> = [['profit', '利润表'], ['cash', '现金流量表'], ['balance', '资产负债表']];
const TOTALS = new Set<FlowMetric>(['revenue', 'gross', 'operating', 'pretax', 'net']);
type Row = { key: string; label: string; values: Map<string, number | null>; kind?: 'head' | 'total'; note?: string; original?: string };
const amount = (a: FlowAmount | null | undefined, q: BusinessFlowQuarter) => a?.value == null ? null : Number(a.value) * q.scale;
const million = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? '—' : (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function profitRows(quarters: BusinessFlowQuarter[]): Row[] {
  const rows: Row[] = [];
  const add = (key: string, label: string, pick: (q: BusinessFlowQuarter) => number | null, kind?: Row['kind'], note?: string) => {
    const values = new Map(quarters.map(q => [q.periodEnd, pick(q)]));
    if ([...values.values()].some(v => v != null)) rows.push({ key, label, values, kind, note });
  };
  for (const metric of FLOW_METRICS) {
    const details = new Map<string, Row>();
    for (const q of quarters) for (const part of incomeDetailsBefore(q, metric)) {
      const key = incomeDetailId(metric, part.id);
      const row: Row = details.get(key) ?? {
        key, label: translateStatementLabel(part.name.replace(/\s+\(related party of .+\)$/i, "")),
        original: part.name, values: new Map(),
      };
      row.values.set(q.periodEnd, amount(part.amount, q));
      if (part.amount.basis === 'derived') row.note = '含推导';
      details.set(key, row);
    }
    rows.push(...details.values());
    const direct = metric === 'operatingExpenses' && quarters.every(q => q.incomeModel === 'direct_operating');
    add(`m-${metric}`, direct ? '营业成本及费用合计' : INCOME_STATEMENT_LABELS[metric], q => amount(q.figures[metric], q),
      TOTALS.has(metric) ? 'total' : undefined, quarters.some(q => q.figures[metric]?.basis === 'derived') ? '含推导' : undefined);
  }
  return rows;
}

function lineRows<G extends string>(head: string, quarters: CapitalQuarter[], lines: (q: CapitalQuarter) => CapitalLine<G>[] | null | undefined, total?: [string, (q: CapitalQuarter) => string | null | undefined]): Row[] {
  const known = new Map<string, CapitalLine<G>>();
  for (const q of quarters) for (const l of lines(q) ?? []) if (!known.has(l.id)) known.set(l.id, l);
  const rows: Row[] = [{ key: `h-${head}`, label: head, values: new Map(), kind: 'head' }];
  for (const [id, line] of known) rows.push({ key: `${head}-${id}`, label: translateStatementLabel(line.label), original: line.label,
    values: new Map(quarters.map(q => { const l = lines(q)?.find(x => x.id === id); return [q.periodEnd, l ? Number(l.value) : null]; })) });
  if (total) rows.push({ key: `${head}-total`, label: total[0], kind: 'total', values: new Map(quarters.map(q => { const v = total[1](q); return [q.periodEnd, v == null ? null : Number(v)]; })) });
  return rows;
}

function cashRows(quarters: CapitalQuarter[]): Row[] {
  const cf = (q: CapitalQuarter) => q.cashFlow;
  return [
    ...lineRows('经营活动', quarters, q => cf(q)?.operating.lines, ['经营活动现金流', q => cf(q)?.operating.total]),
    ...lineRows('投资活动', quarters, q => cf(q)?.investing.lines, ['投资活动现金流', q => cf(q)?.investing.total]),
    ...lineRows('筹资活动', quarters, q => cf(q)?.financing.lines, ['筹资活动现金流', q => cf(q)?.financing.total]),
    { key: 'fx', label: '汇率影响', values: new Map(quarters.map(q => [q.periodEnd, cf(q)?.fxEffect == null ? null : Number(cf(q)!.fxEffect)])) },
    { key: 'net', label: '现金净变动', kind: 'total', values: new Map(quarters.map(q => [q.periodEnd, cf(q) ? Number(cf(q)!.netChange) : null])) },
  ];
}

function balanceRows(quarters: CapitalQuarter[]): Row[] {
  const bs = (q: CapitalQuarter) => q.balanceSheet;
  return [
    ...lineRows('资产', quarters, q => bs(q)?.assets, ['总资产', q => bs(q)?.totals.assets]),
    ...lineRows('负债', quarters, q => bs(q)?.liabilities, ['总负债', q => bs(q)?.totals.liabilities]),
    ...lineRows('权益', quarters, q => bs(q)?.equity, ['总权益', q => bs(q)?.totals.equity]),
  ];
}

function Statement({ periods, rows, currencies, derived = [], label }: {
  periods: string[]; rows: Row[]; currencies: string[]; derived?: string[]; label: string;
}) {
  const currency = new Set(currencies).size === 1 ? currencies[0] : null;
  return <div key={label} className="min-w-0" role="region" aria-label={label} tabIndex={0}><Table className="min-w-[36rem] tabular-nums [&_td]:text-right [&_th:not(:first-child)]:text-right">
    <TableHeader><TableRow><TableHead scope="col">{currency ? `百万 ${currency}` : "百万"}</TableHead>{periods.map((p,i) => <TableHead key={p} scope="col">{p}{!currency && <small>{currencies[i]}</small>}{derived.includes(p) && <small title="同一财年累计值减去上一期累计值">推导</small>}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{rows.map(r => r.kind === 'head'
      ? <TableRow key={r.key} className="bg-muted/40 font-semibold"><TableHead colSpan={periods.length + 1}>{r.label}</TableHead></TableRow>
      : <TableRow key={r.key} data-kind={r.kind} className={r.kind==="total" ? "font-semibold" : undefined}><TableHead scope="row" title={r.original}>{r.label}{r.note && <small>{r.note}</small>}</TableHead>{periods.map(p => { const v = r.values.get(p); return <TableCell key={p} data-negative={v != null && v < 0 || undefined}>{million(v)}</TableCell>; })}</TableRow>)}</TableBody>
  </Table></div>;
}

export function QuarterlyStatements({ ticker, onUnauthorized }: { ticker: string; onUnauthorized: () => void }) {
  const [data, setData] = useState<BusinessMapCharts | null>(null), [error, setError] = useState(''), [chart, setChart] = useState<Chart>('profit');
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => { unauthorized.current = onUnauthorized; }, [onUnauthorized]);
  useEffect(() => {
    const c = new AbortController();
    void adminApi<BusinessMapCharts>(`business-map/companies/${encodeURIComponent(ticker)}/charts`, { signal: c.signal }).then(r => { setData(r); setError(''); })
      .catch(e => { if (c.signal.aborted) return; if (isAdminUnauthorized(e)) unauthorized.current(); else setError((e as Error).message); });
    return () => c.abort();
  }, [ticker]);
  if (error) return <p className="ra-error" role="alert">{error}</p>;
  if (!data || data.ticker !== ticker) return <p className="text-sm text-muted-foreground" role="status">加载财务数据</p>;
  const profit = data.profit?.quarters ?? [], capital = [...data.capital?.quarters ?? []].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const cash = capital.filter(q => q.cashFlow), balance = capital.filter(q => q.balanceSheet);
  const available: Record<Chart, number> = { profit: profit.length, cash: cash.length, balance: balance.length };
  return <div className="bc">
    <nav className="ra-segmented bc-tabs" aria-label="财务报表">{CHARTS.map(([k, label]) => <button key={k} type="button" aria-pressed={chart === k} onClick={() => setChart(k)}>{label}<small>{available[k]} 季</small></button>)}</nav>
    {chart === 'profit' ? profit.length ? <Statement label="利润表" periods={profit.map(q => q.periodEnd)} rows={profitRows(profit)} currencies={profit.map(q=>q.currency)} /> : <p className="text-sm text-muted-foreground">无利润数据</p>
      : chart === 'cash' ? cash.length ? <Statement label="现金流量表" periods={cash.map(q => q.periodEnd)} rows={cashRows(cash)} currencies={cash.map(q=>q.cashFlow!.currency)} derived={cash.filter(q=>q.cashFlow?.basis === "derived").map(q=>q.periodEnd)} /> : <p className="text-sm text-muted-foreground">暂无可核验的单季现金流数据</p>
      : balance.length ? <Statement label="资产负债表" periods={balance.map(q => q.periodEnd)} rows={balanceRows(balance)} currencies={balance.map(q=>q.balanceSheet!.currency)} /> : <p className="text-sm text-muted-foreground">无资产负债数据</p>}
  </div>;
}
