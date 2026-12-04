import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { AdminDisclosure } from "./admin-disclosure";
import type { CapitalResponse } from "@/src/foundation/financials/capital-structure-contract";
import { caption, money, muted, shiftQuarter, status, usePublication, type Flow, type Scoped } from "./stage-format";

const incomeLabels: Record<string, string> = {
  revenue: "营收",
  cost: "营收成本",
  gross: "毛利润",
  research: "研发费用",
  sales: "销售费用",
  administration: "管理费用",
  operatingExpenses: "经营费用",
  operating: "经营利润",
  other: "非经营损益",
  pretax: "税前利润",
  tax: "所得税",
  net: "净利润",
};

type LineItem = [string, string | number | null | undefined];

function financialTable(title: string, rows: LineItem[], currency?: string, scale?: number) {
  return rows.length ? <Table><TableCaption className={caption}>{title}</TableCaption><TableHeader><TableRow><TableHead>科目</TableHead><TableHead className="text-right">金额</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(([name, value], index) => <TableRow key={`${name}:${index}`}><TableCell>{name}</TableCell><TableCell className="text-right tabular-nums">{money(value, currency, scale)}</TableCell></TableRow>)}</TableBody></Table> : <p className={muted}>暂无{title}</p>;
}

export function AppStatements({ ticker, refreshKey = 0, children }: Scoped) {
  const flow = usePublication<Flow>(ticker, "", true, refreshKey), capital = usePublication<CapitalResponse>(ticker, "/capital", true, refreshKey);
  const [period, setPeriod] = useState(""), [comparison, setComparison] = useState("qoq");
  const quarters = flow?.data?.flow?.quarters ?? [];
  const caps = capital?.data?.capital?.quarters ?? [];
  const periods = [...new Set([...quarters, ...caps].map(q => q.periodEnd))].sort().reverse();
  const active = period || periods[0];
  const income = quarters.find(q => q.periodEnd === active);
  const current = caps.find(q => q.periodEnd === active);
  const cash = current?.cashFlow ?? current?.yearToDate, balance = current?.balanceSheet;
  const incomeRows: LineItem[] = Object.entries(income?.figures ?? {}).map(([key, figure]) => [incomeLabels[key] ?? key, figure.value]);
  const expenseRows: LineItem[] = (income?.expenseComponents ?? []).map(component => [component.name, component.amount.value]);
  const history = [...new Map([...(flow?.data?.reports?.quarters ?? []), ...quarters].map(q => [q.periodEnd, q])).values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const trend = history.map((q, index) => {
    const expected = shiftQuarter(q.periodEnd, comparison === "yoy" ? -4 : -1);
    const previous = history.slice(0, index).reverse().find(item => Math.abs(Date.parse(item.periodEnd) - Date.parse(expected)) <= 10 * 86400000);
    const revenue = q.figures.revenue, older = previous?.figures.revenue;
    const value = revenue?.value == null ? null : Number(revenue.value) * q.scale;
    const base = older?.value == null ? null : Number(older.value) * (previous?.scale ?? 1);
    return {
      period: q.label || q.periodEnd,
      revenue: value,
      growth: value != null && base && q.currency === previous?.currency
        && revenue?.comparabilityKey && revenue.comparabilityKey === older?.comparabilityKey && !q.basisChanges?.includes("revenue")
        ? (value / base - 1) * 100
        : null,
    };
  });
  const cashTrend = [...caps].reverse().map(q => ({ period: q.periodEnd, cash: q.cashFlow?.operating?.total == null ? null : Number(q.cashFlow.operating.total) }));
  const cashRows: LineItem[] = cash ? ([["经营活动现金流", cash.operating], ["投资活动现金流", cash.investing], ["融资活动现金流", cash.financing]] as const).flatMap(([label, group]) => [[label, group?.total], ...(group?.lines ?? []).map(row => [row.label, row.value] as LineItem)]) : [];
  const balanceRows: LineItem[] = balance ? [...balance.assets, ...balance.liabilities, ...balance.equity].map(row => [row.label, row.value]) : [];
  return <div className="flex min-w-0 flex-col gap-6">
    {!!periods.length && (
      <div className="flex flex-wrap items-center gap-3">
        <Select value={active} onValueChange={setPeriod}>
          <SelectTrigger aria-label="选择财季" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>{periods.map(date => <SelectItem key={date} value={date}>{date}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={comparison} onValueChange={setComparison}>
          <SelectTrigger aria-label="增长比较基准" className="w-24"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="qoq">环比</SelectItem><SelectItem value="yoy">同比</SelectItem></SelectContent>
        </Select>
      </div>
    )}
    {periods.length ? <Tabs defaultValue="income">
      <TabsList><TabsTrigger value="income">利润表</TabsTrigger><TabsTrigger value="cash">现金流</TabsTrigger><TabsTrigger value="balance">资产负债表</TabsTrigger></TabsList>
      <TabsContent value="income" className="flex flex-col gap-6">
        {trend.some(row => row.revenue != null) && <ChartContainer className="aspect-auto h-52 w-full" config={{ revenue: { label: "营收", color: "var(--primary)" } }}>
          <BarChart accessibilityLayer data={trend}><CartesianGrid vertical={false} /><XAxis dataKey="period" minTickGap={24} /><ChartTooltip content={<ChartTooltipContent />} /><Bar dataKey="revenue" fill="var(--color-revenue)" isAnimationActive={false} /></BarChart>
        </ChartContainer>}
        {trend.some(row => row.growth != null) && <ChartContainer className="aspect-auto h-44 w-full" config={{ growth: { label: comparison === "yoy" ? "同比变化 (%)" : "环比变化 (%)", color: "var(--primary)" } }}>
          <LineChart accessibilityLayer data={trend}><CartesianGrid vertical={false} /><XAxis dataKey="period" minTickGap={24} /><YAxis width={48} tickFormatter={value => `${value}%`} /><ChartTooltip content={<ChartTooltipContent />} /><Line dataKey="growth" stroke="var(--color-growth)" isAnimationActive={false} /></LineChart>
        </ChartContainer>}
        {financialTable("利润表", incomeRows, income?.currency, income?.scale)}
        {!!expenseRows.length && financialTable("经营费用", expenseRows, income?.currency, income?.scale)}
      </TabsContent>
      <TabsContent value="cash" className="flex flex-col gap-6">
        {cashTrend.some(row => row.cash != null) && <ChartContainer className="aspect-auto h-52 w-full" config={{ cash: { label: "经营现金流", color: "var(--primary)" } }}><BarChart accessibilityLayer data={cashTrend}><CartesianGrid vertical={false} /><XAxis dataKey="period" minTickGap={24} /><ChartTooltip content={<ChartTooltipContent />} /><Bar dataKey="cash" fill="var(--color-cash)" isAnimationActive={false} /></BarChart></ChartContainer>}
        {cash && !current?.cashFlow && <p className={muted}>年初至今</p>}{financialTable("现金流", cashRows, cash?.currency)}
      </TabsContent>
      <TabsContent value="balance">{financialTable("资产负债表", balanceRows, balance?.currency)}</TabsContent>
    </Tabs> : status(flow?.failure ? flow : capital?.failure ? capital : flow && capital ? flow : undefined, "暂无财务报表")}
    <AdminDisclosure label="财务数据管理">{children}</AdminDisclosure>
  </div>;
}
