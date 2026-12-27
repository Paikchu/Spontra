import { useId, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  getNiceTickValues,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import type { ResearchPublicationDetail, ValuationAnalysis, ValuationScreen } from "@/src/agents/research/contract";
import { fmtDateTime } from "./admin-utils";

const number = (n: number, decimals = 2) =>
  n.toLocaleString(
    "zh-CN",
    Math.abs(n) > 0 && Math.abs(n) < 0.01
      ? { maximumSignificantDigits: 3 }
      : { minimumFractionDigits: decimals, maximumFractionDigits: decimals },
  );
const signed = (n: number) => (n > 0 ? "+" : "") + number(n);
const amount = (n: number) =>
  Math.abs(n) >= 1e8 ? number(n / 1e8) + "亿" : Math.abs(n) >= 1e4 ? number(n / 1e4) + "万" : number(n);
const pct = (n: number, showSign = false) =>
  n.toLocaleString("zh-CN", {
    style: "percent",
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
    signDisplay: showSign ? "exceptZero" : "auto",
  });
const tone = (n: number) => (n < 0 ? "var(--danger)" : n > 0 ? "var(--gain)" : "var(--foreground)");
const styleLabel = (unit: string, n: number) =>
  unit === "percent" ? pct(n) : unit === "currency" || unit === "amount" ? amount(n) : number(n);
const day = (s: string) => s.slice(0, 10).replaceAll("-", ".");
const quoteDate = (s: string) => Number(s.slice(5, 7)) + "月" + Number(s.slice(8, 10)) + "日股价";
const publicationDay = (prior: string, current: string) => {
  const date = fmtDateTime(prior);
  if (date === fmtDateTime(current)) return date.slice(5) + ":" + prior.slice(17, 19);
  return date.slice(0, 10) === fmtDateTime(current).slice(0, 10) ? date.slice(5) : date.slice(0, 10);
};

type Compare = NonNullable<ValuationScreen["comparison"]>;
function BarRow({
  title,
  value,
  domain,
  color,
  formatted,
}: {
  title: string;
  value: number;
  domain: number[];
  color: string;
  formatted: string;
}) {
  const min = Math.min(0, ...domain),
    max = Math.max(0, ...domain),
    span = max - min || 1;
  return (
    <div className="value-bar">
      <div>
        <span>{title}</span>
        <strong>{formatted}</strong>
      </div>
      <div aria-hidden="true">
        <i
          style={{
            backgroundColor: color,
            left: ((Math.min(0, value) - min) * 100) / span + "%",
            width: (Math.abs(value) * 100) / span + "%",
          }}
        />
        {min < 0 && <b style={{ left: (-min * 100) / span + "%" }} />}
      </div>
    </div>
  );
}

function Hurdle({ c, currency }: { c: Compare; currency: string }) {
  const format = (v: number) => styleLabel(c.unit, v) + (c.unit === "percent" ? "" : " " + currency);
  return (
    <div className="value-hurdle">
      <h3>{c.metric}</h3>
      {c.required === null ? (
        <p>现有假设无法反推出唯一门槛。</p>
      ) : (
        <>
          <BarRow
            title={c.unit === "percent" ? "股价隐含（每年相同）" : "股价隐含"}
            value={c.required}
            formatted={format(c.required)}
            color="var(--muted-foreground)"
            domain={[c.required, c.reference]}
          />
          <BarRow
            title={c.referenceLabel}
            value={c.reference}
            formatted={format(c.reference)}
            color={tone(c.reference)}
            domain={[c.required, c.reference]}
          />
        </>
      )}
      {c.sensitivity.length > 0 && (
        <details>
          <summary>其他假设下的门槛</summary>
          {c.sensitivity.map((s) => (
            <div key={s.condition} className="value-line">
              <span>{s.condition}</span>
              <b>{format(s.required)}</b>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function Spectrum({
  view: v,
  items,
  selected,
  select,
  quote,
}: {
  view: ValuationScreen;
  items: ValuationScreen["scenarios"];
  selected: number;
  select: (n: number) => void;
  quote: ValuationScreen["quote"];
}) {
  const { prices } = v,
    chosen = items[selected]!;
  const lo = Math.min(prices.bear, quote?.price ?? prices.bear),
    hi = Math.max(prices.bull, quote?.price ?? prices.bull);
  const position = (value: number) => 6 + ((value - lo) / (hi - lo || 1)) * 88;
  const start = position(prices.bear),
    end = position(prices.bull),
    cursor = position(quote?.price ?? prices.bear);
  const redEnd = Math.max(start, Math.min(end, cursor));
  const difference = quote ? chosen.price - quote.price : null;
  return (
    <div className="value-spectrum">
      <div className="value-top">
        <span>
          <span className="sr-only">{quote ? quote.day + " 股价 " : "基准估值 "}</span>
          <strong>{number(quote?.price ?? prices.base)}</strong> {v.currency}
        </span>
        {difference !== null ? (
          <div aria-live="polite">
            <strong style={{ color: tone(difference) }}>{signed(difference)}</strong>
            <span>{chosen.label}估值与股价之差</span>
          </div>
        ) : (
          <span>基准估值</span>
        )}
      </div>
      <div className="value-range" aria-hidden="true">
        <i className="value-range-track" />
        <i className="value-range-low" style={{ left: start + "%", width: redEnd - start + "%" }} />
        <i
          className="value-range-high"
          style={{
            left: redEnd + "%",
            width: end - redEnd + "%",
            backgroundColor: quote ? undefined : "var(--muted-foreground)",
          }}
        />
        {items.map((i, n) => (
          <i
            key={i.label}
            className={"value-range-dot" + (selected === n ? " selected" : "")}
            style={{
              left: position(i.price) + "%",
              color: quote ? tone(i.relative ?? 0) : "var(--muted-foreground)",
            }}
          />
        ))}
        {quote && (
          <>
            <b style={{ left: cursor + "%" }} />
            <span style={{ left: "clamp(48px, " + cursor + "%, 100% - 48px)" }}>{quoteDate(quote.day)}</span>
          </>
        )}
        <svg width="100%" height="17" aria-hidden="true">
          {items.map((i, n) => (
            <line
              key={n}
              x1={position(i.price) + "%"}
              x2={((n + 0.5) * 100) / 3 + "%"}
              y1="0"
              y2="17"
              stroke="currentColor"
            />
          ))}
        </svg>
      </div>
      <div className="value-cases" role="group" aria-label="选择经营情景">
        {items.map((item, index) => (
          <button
            type="button"
            key={item.label}
            aria-pressed={index === selected}
            style={index === selected ? { color: quote ? tone(item.relative ?? 0) : "var(--foreground)" } : undefined}
            onClick={() => select(index)}
          >
            <span>{item.label}</span>
            <strong>{number(item.price)}</strong>
            {quote && item.relative !== null && (
              <span style={{ color: tone(item.relative) }}>{pct(item.relative, true)}</span>
            )}
          </button>
        ))}
      </div>
      {chosen.assumption && <p>{chosen.assumption}</p>}
    </div>
  );
}

function AnalysisFigure({
  chart,
  currency,
  quote,
  showScope,
}: {
  chart: ValuationAnalysis;
  currency: string;
  quote: number | null;
  showScope: boolean;
}) {
  const [selected, setSelected] = useState(chart.focus);
  const selectedPoint = chart.points[selected] ?? chart.points[chart.focus]!;
  const [info, setInfo] = useState(false);
  const gradient = "fill-" + useId().replaceAll(":", "");
  const bars = chart.id === "cashFlow" || chart.id === "funding";
  const values = chart.points.map((p) => p.value);
  const reference =
    chart.plot === "shock" && quote !== null && quote >= Math.min(...values) && quote <= Math.max(...values)
      ? { label: "股价", value: quote }
      : chart.reference;
  const domain = reference ? [...values, reference.value] : values;
  const min = Math.min(...domain),
    max = Math.max(...domain);
  const pad = Math.max((max - min) * 0.17, Math.abs(max) * 0.025, 0.000001);
  const low = bars ? Math.min(0, min - pad) : min - pad;
  const high = bars ? Math.max(0, max + pad) : max + pad;
  const ticks = getNiceTickValues([low, high], 6, true, "snap125").filter((v) => v >= low && v <= high);
  const format = (v: number) => styleLabel(chart.unit, v);
  const axisLabel = (v: number) => format(v).replace(/\.0+(?=亿|万|%|$)/, "");
  const units = chart.unit === "percent" ? "" : " " + currency;
  const horizontal = chart.plot === "breakdown" || chart.plot === "comparison";
  const line = values.every((v) => v <= 0) ? "var(--danger)" : "var(--gain)";
  const relativeTo = chart.plot === "shock" || chart.id === "returns" ? reference?.value : null;
  const displayTone = tone(selectedPoint.value - (relativeTo ?? 0));
  function pick(index: unknown) {
    if (index !== null && index !== undefined && Number.isInteger(Number(index)) && chart.points[Number(index)])
      setSelected(Number(index));
  }
  return (
    <figure className="value-figure">
      <figcaption className="value-line">
        <h3>
          {showScope && !selectedPoint.source ? "基准 · " : ""}
          {chart.title}
        </h3>
        <button type="button" aria-expanded={info} onClick={() => setInfo(!info)}>
          {info ? "收起" : "依据"}
        </button>
      </figcaption>
      {info && (
        <div className="value-info">
          <p>{chart.reason}</p>
          <p>{chart.detail}</p>
        </div>
      )}
      {horizontal ? (
        <>
          {chart.points.map((p, i) => (
            <BarRow
              key={p.label}
              title={p.label}
              value={p.value}
              formatted={format(p.value) + units}
              domain={chart.plot === "breakdown" ? [0, 1] : values}
              color={i === 0 ? "var(--gain)" : "var(--muted-foreground)"}
            />
          ))}
        </>
      ) : (
        <>
          <div className="value-line value-readout">
            <div aria-live="polite">
              {selectedPoint.label}{" "}
              <strong style={{ color: displayTone }}>
                {format(selectedPoint.value)}
                {units}
              </strong>
            </div>
            {reference && (
              <span>
                {reference.label} {format(reference.value)}
              </span>
            )}
          </div>
          <div className="value-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={chart.points}
                margin={{ left: 8, right: 0, top: 8, bottom: 0 }}
                onMouseMove={(s) => pick(s.activeTooltipIndex)}
                onClick={(s) => pick(s.activeTooltipIndex)}
              >
                <defs>
                  <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={line} stopOpacity={0.19} />
                    <stop offset="100%" stopColor={line} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" hide padding={{ left: 10, right: 10 }} />
                <YAxis
                  orientation="right"
                  width={62}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                  ticks={ticks}
                  tickFormatter={axisLabel}
                  domain={[low, high]}
                />
                {reference && (
                  <ReferenceLine y={reference.value} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
                )}
                {min < 0 && max > 0 && <ReferenceLine y={0} stroke="var(--muted-foreground)" />}
                {bars ? (
                  <Bar dataKey="value" isAnimationActive={false} maxBarSize={42}>
                    {values.map((value, i) => (
                      <Cell key={i} fill={tone(value)} fillOpacity={i === selected ? 1 : 0.52} />
                    ))}
                  </Bar>
                ) : (
                  <Area
                    dataKey="value"
                    type="linear"
                    dot={{ r: 3, fill: line }}
                    strokeWidth={2.3}
                    stroke={line}
                    fill={"url(#" + gradient + ")"}
                    isAnimationActive={false}
                  />
                )}
                <ReferenceLine x={selectedPoint.label} stroke={displayTone} strokeDasharray="2 3" />
                {!bars && (
                  <ReferenceDot
                    x={selectedPoint.label}
                    y={selectedPoint.value}
                    fill={displayTone}
                    stroke="var(--background)"
                    strokeWidth={2}
                    r={6}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="value-ticks" role="group" aria-label={chart.title + "测算点"}>
            {chart.points.map((p, i) => (
              <button
                key={p.label}
                type="button"
                aria-label={p.label + " " + format(p.value) + units}
                aria-pressed={i === selected}
                style={{
                  left: (bars ? (i + 0.5) / values.length : i / (values.length - 1)) * 100 + "%",
                  color: i === selected ? displayTone : undefined,
                }}
                onClick={() => pick(i)}
              >
                {p.source ? day(p.label).slice(2, 7) : p.label}
              </button>
            ))}
          </div>
          {chart.id === "funding" && <p className="value-scope">负值为资金缺口，未计还本付息与新增融资</p>}
          {chart.parity && quote !== null && (
            <div className="value-line">
              <span>{chart.parity.label}</span>
              <b>{pct(chart.parity.value)}</b>
            </div>
          )}
          {selectedPoint.source?.startsWith("https://") && (
            <a href={selectedPoint.source} rel="noreferrer" target="_blank">
              查阅披露原文
            </a>
          )}
        </>
      )}
    </figure>
  );
}

// Ignore an unsupported optional figure without losing the quote or other figures.
function readableCharts(rows: ValuationAnalysis[]) {
  const seen = new Set<string>();
  return (Array.isArray(rows) ? rows : [])
    .filter((chart: ValuationAnalysis) => {
      if (
        !chart ||
        seen.has(chart.id) ||
        !Array.isArray(chart.points) ||
        chart.points.length < 2 ||
        chart.points.length > 8 ||
        !Number.isInteger(chart.focus) ||
        !chart.points[chart.focus] ||
        !chart.points.every((p) => p && typeof p.label === "string" && Number.isFinite(p.value)) ||
        !["series", "comparison", "shock", "breakdown"].includes(chart.plot) ||
        !["percent", "price", "currency"].includes(chart.unit)
      )
        return false;
      seen.add(chart.id);
      return true;
    })
    .slice(0, 3);
}

export function ValuationInsights({ report, view: v }: { report: ResearchPublicationDetail; view: ValuationScreen }) {
  const [selected, select] = useState(1);
  const model = report.valuation,
    d = v.attribution;
  const quote =
    v.comparison &&
    v.quote?.currency === v.currency &&
    v.quote.price > 0 &&
    Number.isFinite(v.quote.price) &&
    ["ready", "historical"].includes(v.state)
      ? v.quote
      : null;
  const items = ["保守", "基准", "乐观"].map((label, i) => {
    const price = [v.prices.bear, v.prices.base, v.prices.bull][i]!;
    const row = v.scenarios?.[i];
    if (row?.price === price && row.label === label) return row;
    return {
      label,
      price,
      relative: quote ? price / quote.price - 1 : null,
      comparison: i === 1 ? v.comparison : null,
      assumption: "",
    };
  });
  const comparison = quote ? items[selected]?.comparison : null;
  const previous = v.previousPublishedAt;
  const changes = (d?.steps ?? [])
    .slice()
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
    .map((s) => (
      <div key={s.label} className="value-line">
        <span>{s.parameter ?? s.label}</span>
        <b style={{ color: tone(s.impact) }}>
          {signed(s.impact)} {v.currency}
        </b>
      </div>
    ));
  const notes = (
    <div className="value-notes">
      <h3>{v.method}</h3>
      <p>{v.reason}</p>
      {v.risks !== v.reason && <p>{v.risks}</p>}
      {d && d.change === null && <p>{d.note}</p>}
      <span>
        财务数据截至 {day(v.periodEnd)} · 估值更新于 {fmtDateTime(report.publishedAt)}
      </span>
    </div>
  );
  return (
    <section className="value-page" aria-label="估值与股价">
      {!report.isCurrent && <p className="value-warning">正在回看 {fmtDateTime(report.publishedAt)} 的估值</p>}
      {!quote && <p className="value-warning">{v.explanation}</p>}
      <div className="value-grid">
        <Spectrum view={v} items={items} quote={quote} selected={selected} select={select} />
        <div className="value-column">
          {comparison && <Hurdle c={comparison} currency={v.currency} />}
          {d && d.change !== null && Math.abs(d.change) >= 0.005 && (
            <div className="value-revision">
              <div className="value-line">
                <h3>
                  {d.change > 0 ? "基准估值上调" : "基准估值下调"}{" "}
                  <span style={{ color: tone(d.change) }}>{pct(d.change / d.previousPrice, true)}</span>
                </h3>
                {previous && <time dateTime={previous}>较 {publicationDay(previous, report.publishedAt)}</time>}
              </div>
              {changes[0]}
              {changes.length > 1 && (
                <details>
                  <summary>其他 {changes.length - 1} 项变化</summary>
                  {changes.slice(1)}
                </details>
              )}
            </div>
          )}
          {!comparison && notes}
        </div>
      </div>
      <div className="value-grid">
        {readableCharts(v.analysis).map((chart) => (
          <AnalysisFigure
            key={chart.id}
            chart={chart}
            currency={v.currency}
            quote={quote?.price ?? null}
            showScope={selected !== 1}
          />
        ))}
        <div className="value-signals">
          <div className="value-line">
            <h3>下一次看什么</h3>
            <time>{day(v.reviewOn)} 复核</time>
          </div>
          {v.drivers.map((driver, i) => (
            <details key={driver.id ?? i} open={i === 0}>
              <summary>{driver.hypothesis}</summary>
              <div className="value-line">
                <strong>
                  {driver.watch ? "仅观察 · " : ""}
                  {driver.indicator !== driver.hypothesis || driver.watch ? driver.indicator : null}
                </strong>
                <span>{driver.reviewAt}</span>
              </div>
              <p>{driver.reason}</p>
              <p style={{ color: "var(--gain)" }}>上调　{driver.upside}</p>
              <p style={{ color: "var(--danger)" }}>下调　{driver.downside}</p>
            </details>
          ))}
        </div>
        {comparison && notes}
      </div>
      {model && (
        <details className="valuation-disclosure">
          <summary>独立审查与模型输入</summary>
          <p>
            业务版本 {model.basis.business.version} · 第 {model.review.round} 轮审查
          </p>
          {model.review.checks.map((c) => (
            <p key={c.key}>
              {{ method: "方法", capital: "资本结构", drivers: "业务假设", forecast: "预测", risk: "风险" }[c.key]}　
              {c.reason}
            </p>
          ))}
          <details>
            <summary>查看完整模型和证据</summary>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all bg-muted p-3 text-xs">
              {JSON.stringify(model, null, 2)}
            </pre>
          </details>
        </details>
      )}
    </section>
  );
}
