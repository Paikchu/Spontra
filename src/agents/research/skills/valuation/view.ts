import { atQuote } from "./components.ts";
import { labels, priceGap, type ModelCase, type Value } from "./calculator.ts";
import type { ResearchPublicationDetail, ValuationScreen, PriceRecord } from "../../contract.ts";
import type { ReviewedModel } from "./model.ts";
import { cases } from "./model.ts";
import { valuationExplanation } from "./report.ts";

export type SourceState = {
  financialChanged: number;
  businessId: string | null;
  earningsId: string | null;
  accession: string | null;
  disclosedAt: string | null;
  latestRun: string | null;
  lastStart: string | null;
};

// A change of the public input invalidates price comparisons immediately, even while
// an automated refresh is paused, awaiting a transcript, or waiting for review.
export async function sourceState(
  db: D1Database,
  ticker: string,
  financialVersion: string,
  now = new Date(),
): Promise<SourceState> {
  const row = await db
    .prepare(
      `WITH latest AS (
      SELECT accession_number, COALESCE(NULLIF(accepted_at,''),filing_date) AS disclosed
      FROM sec_filings WHERE ticker=?1 AND filing_date<=substr(?3,1,10)
      AND julianday(COALESCE(NULLIF(accepted_at,''),filing_date)) <= julianday(?3) AND form IN
      ('10-K','10-K/A','10-Q','10-Q/A','20-F','20-F/A','40-F','40-F/A','6-K','6-K/A','8-K','8-K/A','424B5','424B3','S-1','S-3','F-1','F-3')
      ORDER BY filing_date DESC,disclosed DESC,accession_number DESC LIMIT 1
    ), task AS (SELECT status, created_at FROM research_runs WHERE subject_key='valuation:'||?1 ORDER BY created_at DESC LIMIT 1)
    SELECT NOT EXISTS(SELECT 1 FROM financial_complete_current WHERE version_id=?2) AS financialChanged,
      (SELECT publication_id FROM research_current_publications WHERE subject_key='business:'||?1) AS businessId,
      (SELECT publication_id FROM research_current_publications WHERE skill_id='earnings' AND ticker=?1
       ORDER BY published_at DESC,version_number DESC,publication_id DESC LIMIT 1) AS earningsId,
      (SELECT accession_number FROM latest) AS accession, (SELECT disclosed FROM latest) AS disclosedAt,
      (SELECT status FROM task) AS latestRun,(SELECT created_at FROM task) AS lastStart`,
    )
    .bind(ticker, financialVersion, now.toISOString())
    .first<SourceState>();
  if (!row) throw new Error("无法核对估值输入");
  return row;
}

export function refreshReason(model: ReviewedModel, state: SourceState, now: Date) {
  const b = model.basis;
  if (state.financialChanged) return "最近财务数据已更换";
  if (state.businessId !== b.business.publicationId) return "业务假设已有新版本";
  if (state.earningsId !== (b.earnings?.publicationId ?? null)) return "财报分析已有新版本";
  if (
    (state.accession &&
      (state.accession !== b.disclosure?.accession || state.disclosedAt !== b.disclosure?.publishedAt)) ||
    (state.disclosedAt && Date.parse(state.disclosedAt) > Date.parse(b.asOf))
  )
    return "有新的重要申报";
  if (now.toISOString().slice(0, 10) >= model.proposal.reviewAt) return "已到复核日期";
  return null;
}

// Solve a *conditional* constant five-year growth rate. Re-solve under each
// scenario's own expenses, reinvestment, discount and terminal economics.
export function impliedHurdle(input: ModelCase, value: Value, price: number) {
  const gap = priceGap(value, price);
  if (value.multiple) return gap;
  if (value.method === "sotp" && input.kind !== "financial") {
    const ev = value.enterprise!;
    const implied = ((price * input.shares + value.netClaims) * value.years[0]!.revenue!) / ev;
    return { ...gap, metric: "分部结构不变时的首年收入", required: implied > 0 ? implied : null };
  }
  const financial = input.kind === "financial";
  const metric = financial ? "未来五年股权回报率" : "未来五年收入年增速";
  const empty = { ...gap, metric, required: null };
  const r = input.discount!,
    target = price * input.shares + value.netClaims;
  if (!(target > 0)) return empty;
  // Hold the cash-flow margins fixed, including the normalized terminal FCFF.
  // If a negative coefficient follows a positive one the polynomial may have
  // several positive roots. Do not report a single market-implied number then.
  const coefficients = financial
    ? []
    : value.years.map(
        (y, i) => ((y.fcff! / (1 + r) ** y.year + (i === 4 ? value.terminalPV! : 0)) * input.revenue) / y.revenue!,
      );
  let positive = false;
  for (const c of coefficients) {
    if (positive && c < 0) return empty;
    positive ||= c > 0;
  }
  const total = (rate: number) => {
    if (input.kind !== "financial") return coefficients.reduce((pv, c, i) => pv + c * (1 + rate) ** (i + 1), 0);
    // Clean surplus identity: dividends plus discounted ending book and
    // continuing residual income. Payout is zero in a loss year.
    let book = input.book,
      pv = 0;
    for (let i = 0; i < 5; i++) {
      const payout = Array.isArray(input.payout) ? input.payout[i]! : input.payout;
      const earnings = book * rate,
        dividends = Math.max(earnings, 0) * payout;
      book += earnings - dividends;
      pv += dividends / (1 + r) ** (i + 1);
    }
    const g = input.perpetualGrowth!;
    return pv + (book * (input.terminalReturn! - g)) / (r - g) / (1 + r) ** 5;
  };
  let lo = -0.8,
    hi = financial ? 1 : 2;
  if (total(lo) > target || total(hi) < target) return empty;
  for (let i = 0; i < 56; i++) {
    const mid = (hi + lo) / 2;
    if (total(mid) < target) lo = mid;
    else hi = mid;
  }
  return { ...gap, metric, required: Math.abs(total(hi) - target) <= 1e-7 * Math.max(1, target) ? hi : null };
}

function referenceFor(input: ModelCase, value: Value) {
  const y = value.years[0]!;
  if (input.kind === "financial")
    return value.method === "pb" ? input.book / input.shares : Array.isArray(input.roe) ? input.roe[0]! : input.roe;
  if (value.method === "pe") return y.eps;
  if (value.method === "evEbitda") return y.ebitda!;
  if (value.method === "dcf") return (value.years[4]!.revenue! / input.revenue) ** 0.2 - 1;
  return y.revenue!;
}

function shortMoney(value: number, currency: string) {
  const scale = value >= 1e8 ? 1e8 : value >= 1e4 ? 1e4 : 1;
  return Number((value / scale).toFixed(2)) + (scale === 1e8 ? " 亿" : scale === 1e4 ? " 万" : "") + " " + currency;
}

function scenarioSummary(input: ModelCase, value: Value, currency: string) {
  const first = value.years[0]!;
  const percent = (n: number) => Number((n * 100).toFixed(2)) + "%";
  switch (value.method) {
    case "dcf":
      return (
        "首年营业利润率 " + percent(first.operatingIncome! / first.revenue!) + " · 折现率 " + percent(input.discount!)
      );
    case "residual":
      return "股权成本 " + percent(input.discount!) + " · 永续增长率 " + percent(input.perpetualGrowth!);
    case "sotp":
      return "分部加总 · " + value.components!.length + " 项业务";
    default:
      return (
        value.metric +
        " " +
        shortMoney(referenceFor(input, value), currency) +
        " × " +
        Number(value.multiple!.toFixed(2)) +
        " 倍"
      );
  }
}

export function valuationScreen(
  model: ReviewedModel,
  state: SourceState | null,
  quote: PriceRecord | null,
  now: Date,
): ValuationScreen {
  const { basis, proposal: p, scenarios: s } = model;
  const reason = state ? refreshReason(model, state, now) : null;
  const failed = state?.latestRun === "failed" && !!state.lastStart && state.lastStart > basis.asOf;
  const status: ValuationScreen["state"] = !state
    ? "historical"
    : failed
      ? "failed"
      : reason === "已到复核日期"
        ? "expired"
        : reason
          ? "pending"
          : "ready";
  const disclosure = state?.disclosedAt ?? basis.disclosure?.publishedAt;
  // A report released after the session cannot be compared to that session as
  // though the market had already observed it. When no time is known wait a day.
  const disclosureDay = disclosure
    ? disclosure.length === 10
      ? disclosure
      : new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/New_York",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(disclosure))
    : null;
  const preDisclosure =
    quote && disclosureDay
      ? quote.closedAt && disclosure?.includes("T")
        ? Date.parse(disclosure) >= Date.parse(quote.closedAt)
        : disclosureDay >= quote.day
      : false;
  const allowed = (status === "ready" || status === "historical") && !preDisclosure;
  const age = quote ? (now.getTime() - Date.parse(quote.day)) / 86400000 : Infinity;
  const fresh = quote && Number.isFinite(quote.price) && quote.price > 0 && age >= 0 && age <= 5;
  const same = quote?.currency === basis.currency;
  const validQuote = allowed && quote && fresh && same ? quote.price : null;
  const scenarios: ValuationScreen["scenarios"] = cases.map((key, i) => {
    const { input, value } = s[key];
    const label = ["保守", "基准", "乐观"][i]!;
    const method = value.method;
    const gap = validQuote === null ? null : impliedHurdle(input, value, validQuote);
    // Annual ROE varies with the business cycle. Compare a constant market hurdle
    // with the constant ROE that gives this scenario's own price, not just year one.
    const equivalent = method === "residual" && gap ? impliedHurdle(input, value, value.price).required : null;
    return {
      label,
      price: value.price,
      relative: gap?.relative ?? null,
      assumption: scenarioSummary(input, value, basis.currency),
      comparison: gap && {
        ...gap,
        sensitivity: [],
        reference: equivalent ?? referenceFor(input, value),
        referenceLabel:
          method === "dcf"
            ? label + "预测（复合）"
            : method === "residual"
              ? label + (equivalent === null ? "预测（首年）" : "等效回报率")
              : label + "假设",
        unit:
          method === "dcf" || method === "residual"
            ? "percent"
            : method === "pe" || method === "pb"
              ? "perShare"
              : "amount",
      },
    };
  });
  const comparison = scenarios[1]!.comparison;
  if (comparison) {
    const candidates = scenarios.flatMap(({ label, comparison }, i) => {
      const multiple = s[cases[i]!].value.multiple;
      const condition = label + (multiple ? " · " + Number(multiple.toFixed(2)) + " 倍" : "");
      return comparison?.required == null ? [] : [{ condition, required: comparison.required }];
    });
    if (new Set(candidates.map((c) => c.required.toPrecision(8))).size > 1) comparison.sensitivity = candidates;
  }
  const explanation = !allowed
    ? failed
      ? "更新未完成，沿用上次估值，暂不比较股价。"
      : reason
        ? reason + "，暂不比较价格。"
        : "上次收盘早于新披露，等待下一次收盘。"
    : !quote
      ? "暂无对应的已收盘行情。"
      : !same
        ? "报价与财务币种不同，暂不比较。"
        : !fresh
          ? "行情过期，暂不比较。"
          : !state
            ? "按当时已记录的行情回看。"
            : "按已完成交易日的收盘价比较，经营门槛取决于假设。";
  return {
    schemaVersion: "valuation-screen.v1",
    state: status,
    explanation,
    currency: basis.currency,
    periodEnd: basis.periodEnd,
    reviewOn: p.reviewAt,
    method: labels[p.selection.primary],
    reason: valuationExplanation(p.selection.reason),
    risks: valuationExplanation(p.risks),
    businessId: basis.business.publicationId,
    earningsId: basis.earnings?.publicationId ?? null,
    prices: { bear: s.bear.value.price, base: s.base.value.price, bull: s.bull.value.price },
    scenarios,
    previousPublishedAt: model.attribution?.previousPublishedAt ?? null,
    analysis: (model.analysis ?? []).map((m) => (validQuote === null ? m : atQuote(m, model, validQuote))),
    quote,
    comparison,
    attribution: model.attribution,
    drivers: p.drivers
      .map(({ id, reason, field }) => {
        const { hypothesis, indicator, reviewAt, upside, downside } = basis.business.drivers.drivers[id - 1]!;
        return { id, hypothesis, indicator, reviewAt, upside, downside, reason: valuationExplanation(reason), watch: field === "watch" };
      })
      .sort(
        (a, b) =>
          Number(a.watch) - Number(b.watch) ||
          Number(b.id === model.analysis?.[0]?.driver) - Number(a.id === model.analysis?.[0]?.driver),
      ),
  };
}

export async function presentValuation(
  db: D1Database,
  publication: ResearchPublicationDetail,
  now = new Date(),
  includeModel = false,
) {
  const { valuation: model, ...detail } = publication;
  if (!model) return publication;
  const historical = !detail.isCurrent;
  const cutoff = historical ? new Date(detail.dataAsOf) : now;
  const [state, quote] = await Promise.all([
    historical ? null : sourceState(db, detail.ticker, model.basis.financialVersion, now),
    db
      .prepare(
        `SELECT trading_day AS day, close AS price, currency, source_url AS source, closed_at AS closedAt
      FROM research_valuation_closes WHERE ticker=? AND recorded_at<=? ORDER BY trading_day DESC LIMIT 1`,
      )
      .bind(detail.ticker, cutoff.toISOString())
      .first<PriceRecord>(),
  ]);
  return {
    ...detail,
    ...(includeModel ? { valuation: model } : {}),
    valuationView: {
      ...valuationScreen(model, state, quote, cutoff),
      previousPublishedAt:
        model.attribution?.previousPublishedAt ??
        detail.availableVersions.find((v) => v.publicationId === model.attribution?.previousId)?.publishedAt ??
        null,
    },
  };
}
