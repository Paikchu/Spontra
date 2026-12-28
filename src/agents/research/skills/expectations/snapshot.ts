import type { AnalysisEnv } from "../../../../operations.ts";
import type { BusinessFlowQuarter, FlowAmount } from "../../../../foundation/financials/business-flow-contract.ts";
import type { CashFlowStatement } from "../../../../foundation/financials/capital-structure-contract.ts";
import { readCompletePublicationForTicker } from "../../../../foundation/financials/data/publication.ts";
import { readMapDerived, type MapDerived } from "../../../../foundation/financials/data/derived.ts";
import { normalizeTicker } from "../../../../foundation/financials/runtime/policy.ts";
import { readReportHistory } from "../../../../foundation/financials/runtime/report-history.ts";
import { readYahooChart, yahooChartUrl, yahooSymbol, type ChartClose } from "../../../../foundation/financials/market/yahoo.ts";
import { edgarArchiveCik, isSecUrl } from "../../../../foundation/sec-archive/sec-sources.ts";
import { D1SecRepository } from "../../../../foundation/sec-filings/sec/d1.ts";
import { readFiscalFocus } from "../../../../foundation/sec-filings/sec/fiscal-focus.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import { inCurrencyUnits } from "../workspace-inputs.ts";
import { archivedCapitalInputs } from "../valuation/shares.ts";
import type { ResearchSkillId } from "../../contract.ts";
import { extractMarkdownMeta, extractMarkdownSection } from "../../reports/validate.ts";
import { earningsPublicationAt, listPublishedResearch, readPublishedResearch } from "../../store/publications.ts";

export type FrozenSnapshot = {
  ticker: string;
  asOf: string;
  name: string;
  /** Reporting currency, which can differ from the exchange's quoting unit. */
  currency: string | null;
  /** Completed daily sessions, oldest first, denominated in quote.currency. */
  closes: ChartClose[];
  quote: {
    symbol: string; price: number; day: string; currency: string; url: string; closedAt?: string; simulated?: boolean;
    low: number; high: number; count: number; startDay: string;
  } | null;
  financials: string;
  capital?: string;
  filings: Array<{ accessionNumber: string; form: string; filingDate: string; documentUrl: string }>;
  prior: { id: string; publishedAt: string; watch: string } | null;
  context: string;
};

const header = [
  "periodStart", "periodEnd", "reportedAt", "currency", "sourceScaleApplied", "revenue", "costOfRevenue", "grossProfit",
  "operatingExpenses", "operatingIncome", "pretaxIncome", "tax", "netIncome", "segmentsRevenue", "derivedFigures",
  "statementSources", "operatingCashFlow", "capexOutflow", "cashFlowBasis", "cashFlowSources",
].join(",");

function available(value: string | null | undefined, cutoff: number): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return false;
  const day = value.slice(0, 10);
  return Date.parse(value) <= cutoff && new Date(day).toISOString().startsWith(day);
}

function cell(value: string | number | null | undefined): string {
  const text = value == null || value === "" ? "NA" : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function cashColumns(statement: CashFlowStatement | null | undefined, q: BusinessFlowQuarter, cutoff: number) {
  if (!statement || statement.currency !== q.currency || statement.periodStart !== q.periodStart
    || statement.periodEnd !== q.periodEnd || !statement.sources?.length
    || !statement.sources.every(s => available(s.filedAt, cutoff) && isSecUrl(s.url))) return [null, null, null, null];
  // Capital statements are already in base currency. Expenditures carry the original negative cash-flow sign.
  const lines = statement.investing?.lines?.filter(line => line.group === "capex");
  const capex = lines?.length && lines.every(line => line.value?.trim())
    ? -lines.reduce((sum, line) => sum + Number(line.value), 0) : NaN;
  const operating = statement.operating?.total;
  return [
    operating?.trim() && Number.isFinite(Number(operating)) ? operating : null,
    Number.isFinite(capex) ? capex : null, statement.basis,
    statement.sources.map(s => [s.accession, s.filedAt, s.url].join(" ")).join(" | "),
  ];
}

function quarterRow(q: BusinessFlowQuarter, cash: CashFlowStatement | null | undefined, cutoff: number) {
  const amount = (a?: FlowAmount | null) => {
    if (!a?.value?.trim()) return null;
    return inCurrencyUnits(a, q.scale) || null;
  };
  const f = q.figures;
  return [
    q.periodStart, q.periodEnd, q.reportedAt, q.currency, q.scale, amount(f.revenue), amount(f.cost), amount(f.gross),
    amount(f.operatingExpenses), amount(f.operating), amount(f.pretax), amount(f.tax), amount(f.net),
    q.segments.filter(s => s.id !== "reported-company-total").map(s => s.name + "=" + (amount(s.revenue) ?? "NA")).join(" | "),
    Object.entries(f).filter(([, a]) => a?.basis === "derived").map(([key]) => key).join(" | ") || "none",
    q.sources.map(s => [s.id, s.publishedAt ?? q.reportedAt, s.url].join(" ")).join(" | "),
    ...cashColumns(cash, q, cutoff),
  ].map(cell).join(",");
}

/** Keep the issuer's line labels and units. Group names alone are unsafe for
 * aggregation: the cash group can include both restricted funds and securities. */
function capitalInputs(derived: MapDerived | null, quarters: BusinessFlowQuarter[], cutoff: number): string | undefined {
  if (!derived) return;
  const sections: string[] = [];
  const capital = derived.capital?.ticker === derived.ticker ? derived.capital.quarters : [];
  const row = (...values: (string | number)[]) =>
    "| " + values.map(v => String(v).replaceAll("|", "\\|").replace(/[\r\n]+/g, " ")).join(" | ") + " |";
  const sourced = (q: BusinessFlowQuarter, source: { url: string; filedAt: string; accession: string }) => {
    const cik = edgarArchiveCik(source.url);
    return !!cik && !!source.accession && available(source.filedAt, cutoff) && source.filedAt >= q.periodEnd
      && q.sources.some(s => edgarArchiveCik(s.url) === cik);
  };
  for (const q of quarters) {
    const sheet = capital.find(item => item.periodEnd === q.periodEnd)?.balanceSheet;
    if (!sheet?.source || sheet.asOf !== q.periodEnd || sheet.currency !== q.currency || !sourced(q, sheet.source)) continue;
    const rows: string[] = [];
    for (const [label, lines, groups] of [
      ["资产", sheet.assets, ["cash", "investments"]],
      ["负债", sheet.liabilities, ["debt", "leases"]],
      ["权益账面金额", sheet.equity, ["paidIn", "noncontrolling", "redeemable"]],
    ] as const) {
      if (!Array.isArray(lines)) continue;
      for (const line of lines) {
        if (typeof line?.value !== "string" || !line.value.trim() || !Number.isFinite(Number(line.value))) continue;
        if (!groups.some(group => group === line.group)
          && !/cash|securities|borrowings?|debt|lease obligations?|notes payable|shares?|stock/i.test(line.concept + " " + line.label)) continue;
        rows.push(row(label, line.label ?? "", line.concept ?? "", line.value, q.currency));
      }
    }
    if (!rows.length) continue;
    const s = sheet.source;
    sections.push([
      "## 资产负债表 · " + sheet.asOf,
      "[" + s.form + " · " + s.accession + " · " + s.filedAt + "](" + s.url + ")", "",
      "| 类别 | 原标签 | 披露概念 | 数值 | 单位 |", "|---|---|---|---:|---|", ...rows,
    ].join("\n"));
    if (sections.length === 2) break;
  }

  const release = derived.release;
  const latest = quarters[0];
  if (release && latest && release.ticker === derived.ticker && release.currency === latest.currency
    && release.periodStart === latest.periodStart && release.periodEnd === latest.periodEnd
    && latest.sources.some(s => s.id === release.accession) && sourced(latest, release)) {
    const rows: string[] = [];
    for (const key of ["diluted_shares", "cash", "investments", "short_term_debt", "long_term_debt", "debt", "equity"] as const) {
      const fact = release.facts?.[key];
      if (!fact || fact.derivationFormula || fact.additionalSource || !Number.isFinite(fact.value)
        || fact.periodEnd !== latest.periodEnd || fact.currency !== latest.currency
        || fact.unit !== (key === "diluted_shares" ? "shares" : latest.currency)) continue;
      rows.push(row(key === "diluted_shares" ? "季度加权平均稀释股数" : "期末金额", fact.label,
        [fact.table, fact.row, fact.column].join("/"), fact.value, fact.unit));
    }
    if (rows.length) sections.unshift([
      "## 业绩公告 · " + release.periodStart + " 至 " + release.periodEnd,
      "[" + release.form + " · " + release.accession + " · " + release.filedAt + "](" + release.url + ")", "",
      "| 类别 | 原标签 | 表/行/列（从零开始） | 数值 | 单位 |", "|---|---|---|---:|---|", ...rows,
    ].join("\n"));
  }
  if (!sections.length) return;
  return [
    "# 资本结构披露线索",
    "金额已按基础货币单位列示，缺少的项目不代表零。不同日期、公告与报表、合并项目与明细不可直接相加。",
    "按原标签区分现金、受限资金和证券，确认借款是否已含租赁。股本账面金额及加权平均股数均不能代替期末股数。",
    "期末在外股数请查同一期资产负债表及权益变动表的 shares outstanding（CommonStockSharesOutstanding），按股类核对。封面日期可能较晚。",
    ...sections,
  ].join("\n\n");
}

export async function statements(db: D1Database, ticker: string, cutoff: number) {
  const publication = await readCompletePublicationForTicker(db, ticker);
  const flow = publication.flow;
  if (!flow || flow.ticker !== ticker || publication.status !== "ready"
    || (flow.fetchedAt && !available(flow.fetchedAt, cutoff))) return null;
  const stored = await readMapDerived(db, flow).catch(() => null);
  const derived = stored?.ticker === ticker && available(stored.builtAt, cutoff) ? stored : null;
  const history = readReportHistory(derived?.reports, ticker);
  const capital = derived?.capital?.ticker === ticker ? derived.capital.quarters : [];
  const quarters = [...new Map([...(history?.quarters ?? []), ...flow.quarters].map(q => [q.periodEnd, q])).values()]
    .filter(q => available(q.periodEnd, cutoff) && (!q.reportedAt || available(q.reportedAt, cutoff))
      && q.sources.length > 0 && q.sources.every(s => isSecUrl(s.url) && available(s.publishedAt ?? q.reportedAt, cutoff)))
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd)).slice(0, 8);
  const current = quarters[0];
  if (!current || !/^[A-Z]{3}$/.test(current.currency)) return null;
  const currency = current.currency;
  const rows = quarters.map(q => quarterRow(q, capital.find(c => c.periodEnd === q.periodEnd)?.cashFlow, cutoff));
  return {
    financials: [header, ...rows].join("\n"), currency, outdated: publication.outdated, versionId: publication.versionId, incomeModel: quarters[0]?.incomeModel,
    capital: capitalInputs(derived, quarters, cutoff),
    latest: current.periodStart
      ? { periodStart: current.periodStart, periodEnd: current.periodEnd, source: current.sources.map(s => s.url).join(" ") }
      : undefined,
  };
}

export async function closingPrices(ticker: string, now: Date, fetcher: typeof fetch): Promise<Pick<FrozenSnapshot, "quote" | "closes"> | null> {
  const symbol = yahooSymbol(ticker);
  const chart = await readYahooChart(yahooChartUrl(symbol, { range: "3mo", interval: "1d" }), fetcher, now);
  // Preserve the quoted unit verbatim, including case-sensitive units such as GBp.
  if (!chart || chart.symbol !== symbol || !chart.currency || !/^[a-z]{3}$/i.test(chart.currency) || !chart.points.length) return null;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: chart.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const latest = chart.points.at(-1)!;
  const age = (Date.parse(today) - Date.parse(latest.date)) / 86_400_000;
  if (!(age >= 0 && age <= 7)) return null;
  const closes = chart.points.slice(-70);
  const recent = closes.slice(-20);
  const values = recent.map(p => p.close);
  return {
    closes,
    quote: {
      symbol, price: latest.close, day: latest.date, currency: chart.currency, url: chart.url, simulated: false,
      ...(chart.closedAt ? {closedAt:chart.closedAt} : {}),
      low: Math.min(...values), high: Math.max(...values), count: recent.length, startDay: recent[0]!.date,
    },
  };
}

export async function latestResearch(db: D1Database, ticker: string, skillId: ResearchSkillId, cutoff: number) {
  if (skillId === "earnings") return earningsPublicationAt(db, ticker, cutoff);
  // Current pointers can already refer to a later revision. Select a published edition by cutoff.
  const rows = await listPublishedResearch(db, { ticker, skillId, includeVersions: true, limit: 20 });
  return rows.find(p => p.ticker === ticker && p.skillId === skillId
    && available(p.publishedAt, cutoff) && available(p.dataAsOf, Date.parse(p.publishedAt)));
}

function watchSection(markdown: string): string | null {
  const { toc } = extractMarkdownMeta(markdown);
  const related = /(?:下次|下期|下季|下一步|接下来|后续|待).{0,12}(?:核对|验证|跟踪|观察|关注|检查|看什么)|(?:验证|跟踪|观察)清单|what to watch|next checks?/i;
  const exact = toc.find(entry => entry.title === "下次核对");
  const candidates = toc.filter(entry => entry !== exact && related.test(entry.title));
  if (exact) candidates.unshift(exact);
  for (const entry of candidates) {
    const section = extractMarkdownSection(markdown, entry.index);
    const text = section?.content.split("\n").slice(1).join("\n").trim();
    if (text) return text.slice(0, 3000);
  }
  return null;
}

async function previousWatch(env: AnalysisEnv, ticker: string, cutoff: number): Promise<FrozenSnapshot["prior"]> {
  if (!env.DB) return null;
  const prior = await latestResearch(env.DB, ticker, "expectations", cutoff);
  if (!prior || prior.subjectKey !== "expectations:" + ticker) return null;
  const detail = env.SEC_FILINGS ? await readPublishedResearch(env, prior.publicationId).catch(() => null) : null;
  const verified = detail && detail.publicationId === prior.publicationId && detail.publishedAt === prior.publishedAt
    && detail.ticker === ticker && detail.skillId === "expectations" && detail.contentSha256 === await sha256(detail.bodyMarkdown);
  const watch = (verified && watchSection(detail.bodyMarkdown))
    || (prior.summary.trim() && "上期摘要（仅作线索）：" + prior.summary.trim());
  return watch ? { id: prior.publicationId, publishedAt: prior.publishedAt, watch } : null;
}

export async function filingIndex(db: D1Database, ticker: string, cutoff: number) {
  const page = await new D1SecRepository(db).listPublicFilings(ticker, null, 50);
  return page.filings.filter(f => f.ticker === ticker && available(f.filingDate, cutoff)
    && (!f.acceptedAt || available(f.acceptedAt, cutoff)) && isSecUrl(f.documentUrl))
    .slice(0, 20).map(({ accessionNumber, form, filingDate, documentUrl }) => ({ accessionNumber, form, filingDate, documentUrl }));
}

/** Market history, reports and financial statements are independently available. */
export async function captureSnapshot(
  env: AnalysisEnv, rawTicker: string, now = new Date(), fetcher: typeof fetch = fetch,
): Promise<FrozenSnapshot> {
  const ticker = normalizeTicker(rawTicker);
  const cutoff = now.getTime();
  const valid = ticker && Number.isFinite(cutoff);
  const market = valid ? closingPrices(ticker, now, fetcher).catch(() => null) : null;
  const db = valid ? env.DB : undefined;
  const [data, focus, filings, prior, business, earnings] = db ? await Promise.all([
    statements(db, ticker, cutoff).catch(() => null),
    readFiscalFocus(db, ticker).catch(() => null),
    filingIndex(db, ticker, cutoff).catch(() => []),
    previousWatch(env, ticker, cutoff).catch(() => null),
    latestResearch(db, ticker, "business", cutoff).catch(() => null),
    latestResearch(db, ticker, "earnings", cutoff).catch(() => null),
  ]) : [null, null, [], null, null, null] as const;
  const currency = data?.currency ?? null;
  const disclosures = db && data?.latest && env.SEC_FILINGS
    ? await archivedCapitalInputs({ DB: db, SEC_FILINGS: env.SEC_FILINGS }, ticker, now.toISOString(), data.currency, data.latest).catch(() => undefined)
    : undefined;
  const capital = [disclosures?.text, data?.capital].filter(Boolean).join("\n\n");
  const { quote, closes } = await market ?? { quote: null, closes: [] };
  const context = [
    data ? "财务数据为单季、本币基础单位，已应用来源倍率。NA 表示缺失。资本开支按现金流出列为正数。" : "暂无可核验的季度财务数据。",
    quote ? "报价币种 " + quote.currency + "，财报币种 " + (currency ?? "未知") + "。"
      + (currency && currency !== quote.currency ? "币种不同，未进行汇率换算。" : "") : "暂无近七天的有效收盘价。",
    data?.outdated ? "财务快照更新未完成，沿用上次完整披露。" : "",
    filings.length ? "" : "暂无截至研究日可用的 SEC 申报索引。",
    "已发布研究仅供寻找线索，数字和结论须回到原始披露核对。",
    ...[business, earnings].map((p, i) => (i ? "财报研究" : "业务研究") + (p
      ? " · " + p.publicationId + " · " + p.publishedAt + " · " + p.summary : " · 暂无")),
  ].filter(Boolean).join("\n");
  return {
    ticker, asOf: Number.isFinite(cutoff) ? now.toISOString() : "",
    name: focus?.issuers.get(ticker)?.name || ticker, currency, quote, closes, financials: data?.financials ?? header,
    ...(capital ? { capital } : {}), filings: [...filings], prior, context,
  };
}
