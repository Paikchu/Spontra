import {
  buildPriorFilingManifest,
  createPriorFilingLoader,
  priorFilingPrimarySourceId,
  priorFilingWorkspacePath,
} from "../prior-filings.ts";
import type { ResearchSkillDefinition } from "../types.ts";
import { componentGuide } from "./components.ts";
import { captureValuation, type ValuationSnapshot } from "./snapshot.ts";

export const VALUATION_PATH = "/workspace/out/valuation.json";
export const valuationFormat = `# valuation-input.v1
写一份严格 JSON。数字用数值，比例用小数，所有日期 YYYY-MM-DD。严禁添加计算结果或自行报价。可在 exec 中组装对象后用 JSON.stringify 写文件。
- 若 basis.json 中 disclosure.needsCheck 为 true，必须用 grep/read 核实 /workspace/in/prior-filings/ 中对应的新申报文件，把文件头标出的该申报 sourceId（sec-...）与原文引文写入相关参数依据。说明改变或维持原假设的原因。尚无可用原文时停止并说明缺口。
- schemaVersion 为 valuation-input.v1，ticker、currency、periodEnd 复制 basis.json 顶层，reviewAt 为下一次核查日期（研究日之后一年内）。
- kind 为 operating、cyclical 或 financial。selection={primary,crossCheck,reason,alternative,reconsider}。primary 和 crossCheck 是 dcf、pe、evRevenue、evEbitda、sotp、residual 或 pb，缺对照可设 crossCheck:null。后三项分别说明选择依据、替代方案与局限、何时换方法。risks、capitalNote 为中文字符串。各说明至少 4 字，至多 600 字。
- 引文 C={sourceId,quote}，quote 为连续 6 至 360 字的原文。来源 ID 有 financials、capital、business、earnings、实际读过的 /workspace/in/prior-filings/ 文件头标出的 sec-...（多文档申报见各文档标题行 Source ID），已读网页原网址或补充材料 ref-1 等。数量 Q={amount,scale,sourceId,quote} 的 amount 必须在引文中出现且是非负原数。scale 只允许 1、1000、1000000、1000000000，程序会乘，不要提前换算。股数和资本结构 Q 只用 capital 或实际读取的 sec-...。分部收入 Q 可另用 financials。引文保留科目、期间与单位。
- template.json 预填的股数来自同期已核对单位和股类的 XBRL，在 capital.md 中可逐行查到，倍率为 1。核对后沿用，合计不要与分股类重复计入。不得改用季后封面的较新日期。
- shares 是各股类期末在外经济股数 Q 的数组。经营企业另填 dilutedShares 单个 Q 作为最近期间稀释加权股数基数，金融企业另填 book 单个 Q 普通股账面权益。只要使用 dcf、evRevenue、evEbitda 或 sotp 必填 bridge={debt:[Q],cash:[Q],otherClaims:[],nonOperatingAssets:[]}，每项均为 Q 的数组。前两项不可空。现金只填可动用资金。otherClaims 为需扣减的其他权益。nonOperatingAssets 可选，仅列经营现金流以外、能单独核对公允价值且归属公司的非经营投资，列入股权价值但不充当可用现金。核对限制、税负和是否已经合并，证据不足时留空并说明影响。合计不能与明细重复。不使用企业价值法时省略 bridge。
- bear、base、bull 为独立对象。经营企业各为 {growth,margin,tax,depreciation,capex,workingCapital,interest,shareGrowth}。含义为收入增速、营业利润率、税率、折旧摊销/收入、资本开支/收入、经营营运资金增加/收入、净利息费用/收入、稀释加权股数增速。金融企业各为 {roe,payout}。每项用五个数的数组，五年不变可用单个数。仅当使用 dcf 或 residual 时，三种情景各增加 terminal:{discount,perpetualGrowth,terminalReturn}，分别为折现率、永续增长率、稳定期资本回报率，均单值。DCF 用 WACC 和 ROIC，剩余收益用股权成本和 ROE。折现率和回报率均高于永续增长率。
- benchmarks 为数组。每个使用的倍数方法给一组 {metric,reason,samples:[{name,date,value,sourceId,quote}]}。metric 为 pe、evRevenue、evEbitda（均为首年前瞻）或 pb（基期）。每组至少三家不同可比公司，注明同口径、可比性和反例，三情景自动按第 25、50、75 百分位计算。没有倍数法时给 []。仅 sotp 另填 segments:[{name,revenue:Q,growth:[保守,基准,乐观]}]，分部在 benchmarks 中各有一组，组内增加 segment 等于分部名，metric 为 evRevenue 或 evEbitda。后者需分部另填 margin 三个 EBITDA 利润率。分部基期与首年收入分别对齐合并数。
- 从 basis.revenue（四个连续单季之和）起算，每年连续 12 个月。公司指引有不同截止日时先换算同一期间。经营型 FCFF=税后营业利润+折旧摊销−资本开支−经营营运资金净增加额。workingCapital 填当年净增加额÷当年收入。若营运资金为增量收入的 k 倍，当年增速为 g，则填 k×g÷(1+g)。DCF 稳定期再投资率=perpetualGrowth÷terminalReturn。核对第五年净投资占税后营业利润的比例与稳定期能否衔接。用期初现金加累计 FCFF 测算资金缺口，另说明还本付息和融资的影响。
- assumptions 为 1 至 24 组 [{fields,reason,evidence:[C]}]。每组 fields 为 1 至 5 个参数名，evidence 为 1 至 4 条真实原文。每个参数名恰好归一组，包括终值参数（写 discount 等，不含 terminal）。有分部时加 segments。每组 reason 用 4 至 600 字解释三种情景的计算依据和边界，证据过多时按字段拆组。用 exec 从已读文档精确截取 quote。说明、风险和假设中的披露数都要有对应原文或可复算依据。
${componentGuide}
- analysis 是按投资者最应先看的顺序列出的数组，通常 1 至 2 项，最多 3 项，不重复。不得绑定 field 为 watch 的假设。每项 {id,driver,reason}，driver 为数值预测采用的业务假设编号，reason 用 4 至 100 字说明这个问题怎样影响估值。禁止价格、图表坐标、样式、脚本、外部链接。数据不足可不选，避免重复核心区。
- 计算类只填这三个字段。margin 适用于 DCF、PE 和 EV/EBITDA，测算营业利润率变动。discount 适用于 DCF 和剩余收益。cashFlow 适用于经营企业。funding 需有净债务或现金消耗。dilution 需预测股数有变。segments 需主或辅方法为分部法。cycle 仅适用周期企业。returns 仅适用金融企业。crossCheck 需主辅方法齐全。
- 已披露趋势可选 utilization 产能利用率、retention 净收入留存率、orders 已实现的订单转收入比例。仅这三类另填 observations，2 至 6 条 {sourceId,quote}，来自实际读过的 /workspace/in/prior-filings/ 不同日期申报的 sec-...，按披露日升序。每条原文必须含指标名和唯一一个已实现百分比。利用率需明确产能或设备，订单兑现需同时提及订单与已确认收入。严禁混用定义、分部、期间和指引。没有同口径原文就不要选此图。
- drivers 为 [{id,field,reason}]，id 是 business.json 中第几个假设，从 1 开始，每项出现一次。销量、定价、留存可影响 growth / margin / segments / roe，利润率可影响 margin / interest / roe / segments，再投资可影响 capex / depreciation / workingCapital / payout / terminalReturn / shareGrowth，超额回报期限可影响 growth / margin / roe / terminalReturn / perpetualGrowth。仅选一个实际使用的参数，或用 watch 表示观察并解释原因。至少一项有证据的业务假设进入预测。`;

// Give the writer the actual keys and IDs without filling unknown quantities,
// selecting a method, or using the share price to seed a forecast.
function template({ basis, shareInputs }: ValuationSnapshot) {
  const company = basis.financialCompany;
  const fact = { amount: null, scale: null, sourceId: "", quote: "" };
  const terminal = { discount: null, perpetualGrowth: null, terminalReturn: null };
  const scenario = company
    ? { roe: null, payout: null, terminal }
    : {
        growth: null,
        margin: null,
        tax: null,
        depreciation: null,
        capex: null,
        workingCapital: null,
        interest: null,
        shareGrowth: null,
        terminal,
      };
  return {
    schemaVersion: "valuation-input.v1",
    ticker: basis.ticker,
    periodEnd: basis.periodEnd,
    currency: basis.currency,
    kind: company ? "financial" : null,
    selection: { primary: null, crossCheck: null, reason: "", alternative: "", reconsider: "" },
    shares: [shareInputs?.shares ?? fact],
    ...(company ? { book: fact } : { dilutedShares: shareInputs?.dilutedShares ?? fact, bridge: { cash: [fact], debt: [fact], otherClaims: [], nonOperatingAssets: [] } }),
    capitalNote: "",
    benchmarks: [],
    bear: scenario,
    base: scenario,
    bull: scenario,
    drivers: basis.business.drivers.drivers.map((d, i) => ({
      id: i + 1,
      field: d.confidence === "低" || !d.sources.length ? "watch" : null,
      reason: "",
    })),
    assumptions: [
      ...(company
        ? [["roe", "payout"]]
        : [
            ["growth", "margin"],
            ["interest", "tax", "shareGrowth"],
            ["depreciation", "capex", "workingCapital"],
          ]),
      ["discount", "perpetualGrowth", "terminalReturn"],
    ].map((fields) => ({ fields, reason: "", evidence: [{ sourceId: "", quote: "" }] })),
    analysis: [],
    risks: "",
    reviewAt: null,
  };
}

export const valuationSkill: ResearchSkillDefinition = {
  id: "valuation",
  displayName: "公司估值",
  subjectKey: ({ ticker }) => "valuation:" + ticker.trim().toUpperCase(),
  async prepareWorkspace(env, input) {
    const ticker = input.ticker.trim().toUpperCase();
    const pinned = input.journal?.get("valuation");
    if (input.restoring && !pinned) throw new Error("本次估值的冻结资料丢失，停止恢复");
    const json = pinned ?? JSON.stringify(await captureValuation(env, ticker));
    const valuation: ValuationSnapshot = JSON.parse(pinned ?? input.journal?.putOnce("valuation", json) ?? json);
    const { basis, documents, filings } = valuation;
    if (
      basis.ticker !== ticker ||
      basis.business.drivers.ticker !== ticker ||
      !Number.isFinite(Date.parse(basis.asOf)) ||
      (input.restoring && input.researchDate && input.researchDate !== basis.asOf)
    )
      throw new Error("估值资料与本次研究公司或时点不符");
    const { business, ...publicBasis } = basis;
    const priorFilings = buildPriorFilingManifest(
      filings.map((f) => ({
        accessionNumber: f.accessionNumber,
        form: f.form,
        filingDate: f.filingDate,
        documentUrl: f.documentUrl ?? null,
      })),
      20,
    );
    const { loadPriorFiling, loadPriorFilingDocuments } = createPriorFilingLoader(env, ticker, priorFilings, input.journal);
    const filingsIndex = filings.map((f) => {
      const prior = priorFilings.find((p) => p.accessionNumber === f.accessionNumber);
      return {
        ...f,
        ...(prior ? { sourceId: priorFilingPrimarySourceId(prior.accessionNumber), workspacePath: priorFilingWorkspacePath(prior) } : {}),
      };
    });
    return {
      dataAsOf: basis.asOf,
      researchCutoff: basis.asOf,
      valuation,
      documents,
      initialSources: documents.map((d) => ({
        title: d.title,
        sourceType: "financials" as const,
        readAt: basis.asOf,
      })),
      contextSummary: [
        ticker + " 研究截至 " + basis.asOf + "。独立估值不读取目标股价或目标价。",
        "财报本币 " +
          basis.currency +
          "，过去四季截至 " +
          basis.periodEnd +
          "，收入合计 " +
          (basis.revenue ?? "缺失"),
        "业务研究 " + business.publicationId + "，假设和验证条件如下。",
        ...(valuation.shareInputs?.shares || valuation.shareInputs?.dilutedShares
          ? ["template.json 中已填写的股数来自同期 XBRL，原文在 capital.md，按股计，倍率为 1。核对后保留。不重复加总股类和合计。"] : []),
        ...business.drivers.drivers.map((d, i) =>
          [i + 1, d.confidence === "低" || !d.sources.length ? "仅限 watch，不能绑定图表" : d.variable, d.hypothesis, d.indicator, d.reviewAt].join(" · "),
        ),
      ].join("\n"),
      workspaceFiles: [
        { path: "/workspace/in/basis.json", content: JSON.stringify(publicBasis, null, 2) },
        { path: "/workspace/in/format.md", content: valuationFormat },
        { path: "/workspace/in/template.json", content: JSON.stringify(template(valuation), null, 2) },
        { path: "/workspace/in/filings-index.json", content: JSON.stringify(filingsIndex, null, 2) },
        { path: "/workspace/in/references.json", content: JSON.stringify(input.referenceInputs, null, 2) },
        ...documents.map((d) => ({
          path: "/workspace/in/" + d.id + (d.id === "financials" ? ".csv" : d.id === "business" ? ".json" : ".md"),
          content: d.text,
        })),
      ],
      priorFilings,
      loadPriorFiling,
      loadPriorFilingDocuments,
    };
  },
};
