import { isSecUrl } from "../../../../foundation/sec-archive/sec-sources.ts";
import { labels, type ModelCase, type Value } from "./calculator.ts";
import { cases, type CaseName, type ReviewedModel } from "./model.ts";

const names: Record<CaseName, string> = { bear: "保守", base: "基准", bull: "乐观" };
const fields: Record<string, string> = {
  growth: "收入增速",
  margin: "营业利润率",
  tax: "税率",
  depreciation: "折旧摊销占收入",
  capex: "资本开支占收入",
  workingCapital: "营运资金增加占收入",
  interest: "净利息费用占收入",
  shareGrowth: "稀释股数增速",
  roe: "普通股回报率",
  payout: "分红率",
  discount: "折现率",
  perpetualGrowth: "永续增长率",
  terminalReturn: "稳定期资本回报率",
  segments: "分部假设",
  watch: "只观察",
};
const readerFields = new Map(Object.entries({
  ...fields,
  // In prose these can be amounts as well as ratios.
  capex: "资本开支",
  interest: "利息费用",
  depreciation: "折旧摊销",
  tax: "税负",
  crossCheck: "辅助估值",
  nonOperatingAssets: "非经营性资产",
  otherClaims: "其他扣减项",
  dilutedShares: "稀释股数",
}));

// Only format explanations. Keep the proposal, citations and source IDs intact.
export function valuationExplanation(text: string) {
  return text
    .replace(/为\s*(?:null|undefined)\b(?=\s*[，。；、）]|\s*$)/g, "未提供")
    .replace(/https?:\/\/[^\s，。；、）]+|\b[a-z][a-zA-Z]*\b/g, (key: string, index: number, source: string) => {
      const label = readerFields.get(key);
      if (!label) return key;
      const withinChinese = /\p{Script=Han}/u.test(source.charAt(index - 1)) &&
        /\p{Script=Han}/u.test(source.charAt(index + key.length));
      return withinChinese || /[A-Z]/.test(key) ? label : key;
    });
}

const num = (n: number) =>
  n.toLocaleString(
    "zh-CN",
    Math.abs(n) > 0 && Math.abs(n) < 0.01 ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: 2 },
  );
const pct = (n: number) => num(n * 100) + "%";
const price = (n: number) =>
  n > 0 && n < 0.01 ? num(n) : n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? "+" : "") + num(n);
const plain = (s: string) =>
  s
    .replace(/[\r\n|<>[\]#*_\x60]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const explanation = (text: string) => plain(valuationExplanation(text));
const link = (title: string, url?: string) => {
  if (!url || !/^https:\/\/[^\s<>]+$/i.test(url)) return plain(title);
  return "[" + plain(title) + "](" + url.replace(/\(/g, "%28").replace(/\)/g, "%29") + ")";
};

function basisDetails(input: ModelCase, value: Value) {
  const out: string[] = [];
  if (input.kind === "financial") {
    out.push("普通股权益 " + num(input.book) + "，期末股数 " + num(input.shares) + "。金融企业使用股权口径。");
  } else {
    out.push(
      "过去四季收入 " +
        num(input.revenue) +
        "，在外股数 " +
        num(input.shares) +
        "，稀释加权股数基数 " +
        num(input.dilutedShares) +
        "。",
    );
    if (value.enterprise !== undefined)
      out.push(
        "企业价值 " +
          num(value.enterprise) +
          "，减债务 " +
          num(input.debt!) +
          "，加可扣现金 " +
          num(input.cash!) +
          (input.nonOperatingAssets ? "，加非经营投资 " + num(input.nonOperatingAssets) + "（未计入可用现金）" : "") +
          "，减其他权益 " +
          num(input.otherClaims!) +
          "，得到普通股权益价值 " +
          num(value.equity) +
          "。",
      );
    if (value.components)
      out.push(
        "各分部企业价值为 " + value.components.map((c) => plain(c.name) + " " + num(c.value)).join("、") + "。",
      );
    out.push("每股盈利按预测稀释股数计算。企业价值法按估值基期的资本结构折算每股价值，新增融资需另行复核。");
  }
  if (value.multiple) out.push("基准" + plain(value.metric!) + "按 " + num(value.multiple) + " 倍计算。");
  if (value.terminalPV !== undefined)
    out.push(
      "折现率 " +
        pct(input.discount!) +
        "，永续增长率 " +
        pct(input.perpetualGrowth!) +
        "，稳定期资本回报率 " +
        pct(input.terminalReturn!) +
        "。终值现值 " +
        num(value.terminalPV) +
        "，占" +
        (value.enterprise === undefined ? "权益" : "企业") +
        "价值 " +
        pct(value.terminalPV / (value.enterprise ?? value.equity)) +
        "。",
    );
  return out;
}

export function renderValuation(model: ReviewedModel): string {
  const { basis: b, proposal: p, scenarios, attribution } = model;
  const { base, bear, bull } = scenarios;
  const value = base.value,
    check = base.check;
  const change = attribution?.change;
  const headline =
    "按照" +
    labels[value.method] +
    "，基准估值为每股 " +
    price(value.price) +
    " " +
    b.currency +
    "，保守至乐观情景为 " +
    price(bear.value.price) +
    " 至 " +
    price(bull.value.price) +
    "。";
  const summary =
    change == null ? "" : "相对上版" + (change === 0 ? "未变" : "变化 " + signed(change) + " " + b.currency) + "。";
  const lines = [
    "# " + b.ticker + " 公司估值 · " + labels[value.method],
    headline + summary + "本次估计基于截至 " + b.periodEnd + " 的财务数据。情景范围不代表收益承诺或股价上下限。",
    "## 经营情景与方法",
    explanation(p.selection.reason),
    [
      "| 情景 | 首年盈利 | 每股盈利 | 每股估值 |" + (check ? " 辅助估值 |" : ""),
      "|---|---:|---:|---:|" + (check ? "---:|" : ""),
      ...cases.map((key) => {
        const s = scenarios[key],
          first = s.value.years[0]!;
        return (
          "| " +
          names[key] +
          " | " +
          num(first.earnings) +
          " | " +
          num(first.eps) +
          " | " +
          price(s.value.price) +
          " |" +
          (s.check ? " " + price(s.check.price) + " |" : "")
        );
      }),
    ].join("\n"),
    check
      ? "以" +
        labels[check.method] +
        "交叉核验，基准结果与主方法相差 " +
        pct(check.price / value.price - 1) +
        "。保留主方法结果。"
      : "",
    explanation(p.selection.alternative),
    "复核方法　" + explanation(p.selection.reconsider),
  ];
  if (attribution && attribution.change !== 0) {
    lines.push("## 估值变动");
    if (attribution.previousPublishedAt)
      lines.push("上次更新 " + attribution.previousPublishedAt.slice(0, 10) + "。");
    lines.push(attribution.note);
    if (attribution.change !== null) {
      lines.push(
        "上版基准 " +
          price(attribution.previousPrice) +
          "，本版基准 " +
          price(value.price) +
          "，合计变化 " +
          signed(attribution.change) +
          "。",
      );
      if (attribution.steps.length)
        lines.push(
          attribution.steps
            .map((s) => "- " + (s.parameter ?? s.label) + "　" + signed(s.impact) + " " + b.currency + " / 股")
            .join("\n"),
        );
    }
  }
  if (model.analysis?.length) {
    lines.push("## 关键变量");
    for (const chart of model.analysis) {
      const unit = chart.unit === "percent" ? "比例" : chart.unit === "currency" ? b.currency : b.currency + " / 股";
      lines.push(
        "### " + chart.title,
        explanation(chart.reason),
        [
          "| 条件或期间 | " + unit + " |",
          "|---|---:|",
          ...chart.points.map(
            (q) =>
              "| " +
              link(q.label, q.source) +
              " | " +
              (chart.unit === "percent" ? pct(q.value) : num(q.value)) +
              " |",
          ),
        ].join("\n"),
        explanation(chart.detail),
      );
    }
  }
  lines.push("## 业务假设与验证条件");
  for (const item of p.drivers) {
    const d = b.business.drivers.drivers[item.id - 1]!;
    lines.push(
      "### " + plain(d.hypothesis),
      "**" + fields[item.field] + "**　" + explanation(item.reason),
      "支持依据　" + plain(d.evidence),
      "反面证据　" + plain(d.counterEvidence),
      "下次核实　" + plain(d.indicator) + "（" + plain(d.reviewAt) + "）",
      "上调条件　" + plain(d.upside) + "。下调条件　" + plain(d.downside) + "。",
    );
  }
  lines.push(
    "## 五年财务预测",
    "基准情景从 " + b.periodEnd + " 期末起向前测算五年。总额单位为 " + b.currency + "，每股数值除外。",
  );
  if (p.kind === "financial") {
    lines.push(
      [
        "| 年度 | 期末权益 | 净利润 | 每股盈利 | 剩余收益 |",
        "|---|---:|---:|---:|---:|",
        ...value.years.map(
          (y) =>
            "| " +
            y.year +
            " | " +
            num(y.book!) +
            " | " +
            num(y.earnings) +
            " | " +
            num(y.eps) +
            " | " +
            (y.residual === undefined ? "未采用" : num(y.residual)) +
            " |",
        ),
      ].join("\n"),
    );
  } else {
    lines.push(
      [
        "| 年度 | 收入 | 营业利润 | 每股盈利 | 企业自由现金流 |",
        "|---|---:|---:|---:|---:|",
        ...value.years.map(
          (y) =>
            "| " +
            y.year +
            " | " +
            num(y.revenue!) +
            " | " +
            num(y.operatingIncome!) +
            " | " +
            num(y.eps) +
            " | " +
            num(y.fcff!) +
            " |",
        ),
      ].join("\n"),
    );
  }
  lines.push(...basisDetails(base.input, base.value), explanation(p.capitalNote), "## 参数与依据");
  for (const a of p.assumptions) {
    const settings = a.fields.flatMap((f) => {
      if (f === "segments") return [];
      const values = cases.map((key) => {
        const v = Reflect.get(scenarios[key].input, f) as number | number[];
        return Array.isArray(v) ? v.map(pct).join(" → ") : pct(v);
      });
      return [
        "- " + fields[f] + "　" + (new Set(values).size === 1 ? "三种情景均为 " + values[0] : values.join(" ／ ")),
      ];
    });
    lines.push(
      "**" +
        a.fields.map((f) => fields[f]).join("、") +
        "**　" +
        explanation(a.reason) +
        "（" +
        a.evidence.map((c) => plain(c.sourceId)).join("、") +
        "）",
    );
    if (settings.length) lines.push(settings.join("\n"));
  }
  for (const group of p.benchmarks) {
    lines.push(
      "**" + (group.segment ? plain(group.segment) + " " : "") + labels[group.metric] + "**　" + explanation(group.reason),
      "样本为 " +
        group.samples
          .map((s) => plain(s.name) + " " + num(s.value) + " 倍（" + s.date + "，" + plain(s.sourceId) + "）")
          .join("、") +
        "。按第 25、50、75 百分位分别计算。",
    );
  }
  const pressure = cases.flatMap((k) => {
    const scenario = scenarios[k];
    const amount = scenario.value.fundingShortfall ?? scenario.check?.fundingShortfall;
    return amount && amount > 0 ? [names[k] + "情景 " + num(amount)] : [];
  });
  lines.push("## 风险与复核", explanation(p.risks));
  if (pressure.length)
    lines.push(
      "按可扣现金与未来五年累计企业自由现金流估算，最大资金缺口为" +
        pressure.join("、") +
        " " +
        b.currency +
        "。此测算未计债务到期、利息和新增融资，也未从估值中重复扣减。",
    );
  lines.push(
    "下次复核日期为 " + p.reviewAt + "。重大新披露应提前复核。",
    "## 资料来源",
    "业务研究第 " +
      b.business.version +
      " 版，研究截至 " +
      b.asOf.slice(0, 10) +
      "。预测与已披露数据分开，参数依次列出保守、基准、乐观情景。",
  );
  const filings = new Set<string>();
  for (const row of b.history) {
    for (const part of row.source.split(" | ")) {
      const url = part.split(" ").find((token) => isSecUrl(token));
      if (url) filings.add("- " + link(row.periodEnd + " 季度披露", url));
    }
  }
  if (filings.size) lines.push([...filings].join("\n"));
  lines.push(model.references.map((d) => "- " + plain(d.id) + "　" + link(d.title, d.url)).join("\n"));
  return lines.join("\n\n").trim();
}
