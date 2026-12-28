import type { StatementCell, StatementTable } from "../../src/foundation/financials/runtime/financial-statements";

export type StatementCategory = "balance" | "income" | "cashflow" | "other" | "notes";
export const STATEMENT_CATEGORY_LABELS: Record<StatementCategory, string> = {
  balance: "资产负债表", income: "利润表", cashflow: "现金流量表", other: "其他报表", notes: "附注",
};

export function classifyStatementCategory(section: string): StatementCategory {
  const heading = section.trim().replace(/\s+/g, " ");
  if (/^(?:notes?\b|\d{1,2}[.\s:–—-]+\D)/i.test(heading)) return "notes";
  if (/\bbalance sheets?\b|\bstatements? of financial (?:position|condition)\b/i.test(heading)) return "balance";
  if (/\bcash flows?\b/i.test(heading)) return "cashflow";
  if (/\bstatements? of (?:income|operations|earnings|profit or loss)\b|\b(?:income|operations|earnings) statements?\b/i.test(heading)) return "income";
  return "other";
}

const LABELS: Record<string, string> = {
  "balance sheets": "资产负债表",
  "statements of financial position": "财务状况表",
  "statements of financial condition": "财务状况表",
  "statements of operations": "利润表",
  "statements of income": "利润表",
  "statements of earnings": "利润表",
  "statements of comprehensive income": "综合收益表",
  "statements of comprehensive loss": "综合损益表",
  "statements of cash flows": "现金流量表",
  "statements of stockholders' equity": "股东权益变动表",
  "statements of shareholders' equity": "股东权益变动表",
  "assets": "资产",
  "current assets": "流动资产",
  "cash and cash equivalents": "现金及现金等价物",
  "cash, cash equivalents and restricted cash": "现金、现金等价物及受限现金",
  "marketable securities": "有价证券",
  "short-term investments": "短期投资",
  "accounts receivable": "应收账款",
  "accounts receivable, net": "应收账款净额",
  "inventories": "存货",
  "inventory": "存货",
  "prepaid expenses and other current assets": "预付费用及其他流动资产",
  "other current assets": "其他流动资产",
  "total current assets": "流动资产合计",
  "property, plant and equipment, net": "不动产、厂房及设备净额",
  "property and equipment, net": "固定资产净额",
  "operating lease right-of-use assets": "经营租赁使用权资产",
  "intangible assets, net": "无形资产净额",
  "goodwill": "商誉",
  "deferred tax assets": "递延所得税资产",
  "other non-current assets": "其他非流动资产",
  "other noncurrent assets": "其他非流动资产",
  "total assets": "资产总计",
  "liabilities": "负债",
  "current liabilities": "流动负债",
  "accounts payable": "应付账款",
  "accrued expenses": "应计费用",
  "deferred revenues": "递延收入",
  "deferred revenue": "递延收入",
  "short-term debt": "短期债务",
  "current portion of long-term debt": "长期债务当期到期部分",
  "other current liabilities": "其他流动负债",
  "total current liabilities": "流动负债合计",
  "long-term debt": "长期债务",
  "long-term debt, net": "长期债务净额",
  "deferred tax liabilities": "递延所得税负债",
  "other non-current liabilities": "其他非流动负债",
  "other noncurrent liabilities": "其他非流动负债",
  "total liabilities": "负债合计",
  "commitments and contingencies": "承诺及或有事项",
  "stockholders' equity": "股东权益",
  "shareholders' equity": "股东权益",
  "common stock": "普通股",
  "additional paid-in capital": "额外实收资本",
  "retained earnings": "留存收益",
  "accumulated deficit": "累计亏损",
  "accumulated other comprehensive income": "累计其他综合收益",
  "accumulated other comprehensive loss": "累计其他综合损失",
  "treasury stock": "库存股",
  "total stockholders' equity": "股东权益合计",
  "total shareholders' equity": "股东权益合计",
  "total liabilities and stockholders' equity": "负债及股东权益总计",
  "total liabilities and shareholders' equity": "负债及股东权益总计",
  "revenue": "收入",
  "revenues": "收入",
  "total revenues": "收入合计",
  "cloud": "云服务",
  "software": "软件",
  "hardware": "硬件",
  "services": "服务",
  "cloud and software": "云服务及软件",
  "net sales": "销售净额",
  "cost of revenues": "收入成本",
  "cost of revenue": "收入成本",
  "cost of sales": "销售成本",
  "gross profit": "毛利润",
  "research and development": "研发费用",
  "sales and marketing": "销售及营销费用",
  "general and administrative": "一般及行政费用",
  "selling, general and administrative": "销售、一般及行政费用",
  "sales, general and administrative": "销售、一般及行政费用",
  "selling, general, and administrative": "销售、一般及行政费用",
  "fulfillment": "履约费用",
  "technology and infrastructure": "技术与基础设施费用",
  "other operating expense (income), net": "其他营业费用（收益）净额",
  "equity-method investment activity, net of tax": "权益法投资损益（税后）",
  "impairment": "减值",
  "amortization of intangible assets": "无形资产摊销",
  "amortization of acquisition-related intangible assets": "收购相关无形资产摊销",
  "restructuring": "重组费用",
  "restructuring charges (credits)": "重组费用（转回）",
  "restructuring and other": "重组及其他",
  "restructuring and other charges": "重组及其他费用",
  "restructuring related charges, net": "重组相关费用净额",
  "restructuring related charges (gain), net": "重组相关费用（收益）净额",
  "restructuring related charges (gains), net": "重组相关费用（收益）净额",
  "acquisition related and other": "收购相关及其他费用",
  "non-operating income, net": "营业外收益净额",
  "non-operating income (expenses), net": "营业外收支净额",
  "other income, net": "其他收益净额",
  "other income (expense), net": "其他收支净额",
  "other expense, net": "其他费用净额",
  "operating expenses": "营业费用",
  "total operating expenses": "营业费用合计",
  "operating income": "营业利润",
  "operating income (loss)": "营业利润（亏损）",
  "income from operations": "营业利润",
  "interest expense": "利息费用",
  "interest income": "利息收入",
  "income before income taxes": "税前利润",
  "provision for income taxes": "所得税费用",
  "income tax expense": "所得税费用",
  "net income": "净利润",
  "net income (loss)": "净利润（亏损）",
  "net loss": "净亏损",
  "earnings per share": "每股收益",
  "basic": "基本",
  "diluted": "稀释",
  "cash flows from operating activities": "经营活动现金流量",
  "cash flows from investing activities": "投资活动现金流量",
  "cash flows from financing activities": "融资活动现金流量",
  "net cash provided by operating activities": "经营活动产生的现金净额",
  "net cash used in operating activities": "经营活动使用的现金净额",
  "net cash provided by investing activities": "投资活动产生的现金净额",
  "net cash used in investing activities": "投资活动使用的现金净额",
  "net cash provided by financing activities": "融资活动产生的现金净额",
  "net cash used in financing activities": "融资活动使用的现金净额",
  "depreciation and amortization": "折旧及摊销",
  "stock-based compensation": "股份支付费用",
  "share-based compensation": "股份支付费用",
  "capital expenditures": "资本支出",
  "accounts receivable, net and other": "应收账款净额及其他",
  "operating leases": "经营租赁",
  "other assets": "其他资产",
  "accrued expenses and other": "应计费用及其他",
  "unearned revenue": "预收收入",
  "long-term lease liabilities": "长期租赁负债",
  "other long-term liabilities": "其他长期负债",
  "treasury stock, at cost": "库存股（按成本）",
  "accumulated other comprehensive income (loss)": "累计其他综合收益（亏损）",
  "depreciation and amortization of property and equipment and capitalized content costs, operating lease assets, and other": "固定资产、资本化内容及经营租赁资产等折旧与摊销",
  "non-operating expense (income), net": "营业外费用（收益）净额",
  "deferred income taxes": "递延所得税",
  "purchases of property and equipment": "购建固定资产",
  "proceeds from property and equipment sales and incentives": "处置固定资产收入及激励款",
  "acquisitions, net of cash acquired, non-marketable investments, and other, net": "收购（扣除取得现金）、非流通投资及其他净额",
  "sales and maturities of marketable securities": "出售及到期收回有价证券",
  "purchases of marketable securities": "购入有价证券",
  "proceeds from short-term debt, and other": "取得短期借款及其他",
  "repayments of short-term debt, and other": "偿还短期借款及其他",
  "proceeds from long-term debt": "取得长期借款",
  "repayments of long-term debt": "偿还长期借款",
  "principal repayments of finance leases": "偿还融资租赁本金",
  "principal repayments of financing obligations": "偿还融资义务本金",
  "dividends paid": "已支付股利",
  "repurchases of common stock": "普通股回购",
  "(repayments of) proceeds from short-term financing related to capital expenditures, net": "资本开支相关短期融资借入（偿还）净额",
  "accrued and other current liabilities": "应计款项及其他流动负债",
  "accrued compensation": "应付薪酬",
  "accrued compensation and benefits": "应付薪酬及福利",
  "accrued compensation and related benefits": "应付薪酬及相关福利",
  "accrued employee compensation": "应付职工薪酬",
  "accrued expenses and other current liabilities": "应计费用及其他流动负债",
  "accrued expenses and other liabilities": "应计费用及其他负债",
  "accrued liabilities": "应计负债",
  "accrued liabilities and other non-current liabilities": "应计负债及其他非流动负债",
  "accrued revenue share": "应付收入分成",
  "acquired intangible assets, net": "收购取得的无形资产净额",
  "acquisition of companies, net of cash acquired and divestitures, and purchases of intangible and other assets": "收购公司（扣除取得现金和剥离款）及购入无形和其他资产",
  "acquisitions of businesses, net of cash acquired": "收购业务（扣除取得的现金）",
  "acquisitions, net of cash acquired": "收购支出（扣除取得的现金）",
  "acquisitions, net of cash acquired and other": "收购支出（扣除取得的现金）及其他",
  "acquisitions, net of cash acquired, and purchases of intangible assets": "收购支出（扣除取得的现金）及购入无形资产",
  "additions to property and equipment": "新增固定资产",
  "amortization of acquired intangible assets": "收购取得的无形资产摊销",
  "amortization of debt discount and issuance costs": "债务折价及发行费用摊销",
  "amortization of intangible and right-of-use assets": "无形资产及使用权资产摊销",
  "assets held for sale": "持有待售资产",
  "capitalized interest": "资本化利息",
  "cash received from acquisition of businesses": "收购业务取得的现金",
  "change in fair value of contingent consideration liability": "或有对价负债公允价值变动",
  "change in fair value of forward stock purchase contract": "远期购股合同公允价值变动",
  "common stock and additional paid-in capital": "普通股及资本公积",
  "common stock and paid-in capital": "普通股及实收资本",
  "common stock cash dividends paid": "已支付普通股现金股利",
  "common stock issued": "发行普通股",
  "common stock repurchased": "回购普通股",
  "debt and finance leases, current": "债务及融资租赁（流动部分）",
  "debt and finance leases, net of current": "债务及融资租赁（非流动部分）",
  "decrease in accounts payable and other liabilities": "应付账款及其他负债减少",
  "decrease in income taxes payable": "应交所得税减少",
  "decrease in prepaid expenses and other assets": "预付费用及其他资产减少",
  "deferred income tax assets": "递延所得税资产",
  "deferred revenue, current": "递延收入（流动部分）",
  "deferred revenue, net of current": "递延收入（非流动部分）",
  "deferred taxes and other non-cash taxes": "递延税项及其他非现金税项",
  "depreciation": "折旧",
  "depreciation of property and equipment": "固定资产折旧",
  "depreciation, amortization, and other": "折旧、摊销及其他",
  "digital assets": "数字资产",
  "dividend payments": "支付股利",
  "dividend payments on preferred and common stock": "支付优先股及普通股股利",
  "dividend payments to stockholders": "向股东支付股利",
  "employee compensation and benefits": "职工薪酬及福利",
  "equity and other investments": "股权及其他投资",
  "finance lease right-of-use assets": "融资租赁使用权资产",
  "gain on sale of business": "出售业务收益",
  "gains from equity securities, net": "权益证券净收益",
  "gains from investments and other, net": "投资及其他净收益",
  "impairment and loss on disposal of fixed assets, net": "固定资产减值及处置净损失",
  "income taxes": "所得税",
  "income taxes payable": "应交所得税",
  "income taxes payable, non-current": "应交所得税（非流动部分）",
  "income taxes, net": "所得税净额",
  "increase in deferred revenues": "递延收入增加",
  "increase in deferred revenues from customer prepayments with significant financing component": "含重大融资成分的客户预付款所产生的递延收入增加",
  "increase in other deferred revenues": "其他递延收入增加",
  "increase in trade receivables, net": "贸易应收款净额增加",
  "investments in unconsolidated affiliates": "对未并表关联企业的投资",
  "issuance of common stock": "发行普通股",
  "long-term income taxes": "长期所得税",
  "long-term operating lease liabilities": "长期经营租赁负债",
  "long-term unearned revenue": "长期预收收入",
  "loss (gain) on debt and equity securities, net": "债务及权益证券净损失（收益）",
  "loss on debt extinguishment": "债务清偿损失",
  "losses from derivatives, net": "衍生工具净损失",
  "marketable debt securities": "可交易债务证券",
  "marketable equity securities": "可交易权益证券",
  "maturities and sales of marketable securities": "有价证券到期及出售",
  "maturities and sales of non-marketable securities": "非公开交易证券到期及出售",
  "maturities of investments": "投资到期收回",
  "maturities of marketable securities": "有价证券到期收回",
  "net payments related to stock-based award activities": "股份奖励相关付款净额",
  "net proceeds from employee stock programs": "员工持股计划所得款项净额",
  "net proceeds from sale of business": "出售业务所得净额",
  "net recognized losses (gains) on investments and derivatives": "投资与衍生工具已确认净损失（收益）",
  "non-cash interest expense": "非现金利息费用",
  "non-marketable equity securities": "非公开交易权益证券",
  "non-marketable securities": "非公开交易证券",
  "noncontrolling interests": "少数股东权益",
  "notes payable and other borrowings, current": "应付票据及其他借款（流动部分）",
  "notes payable and other borrowings, non-current": "应付票据及其他借款（非流动部分）",
  "operating lease assets": "经营租赁资产",
  "operating lease liabilities": "经营租赁负债",
  "operating lease liabilities, net": "经营租赁负债净额",
  "other": "其他",
  "other current assets and current liabilities": "其他流动资产及流动负债",
  "other financing activities, net": "其他筹资活动净额",
  "other investing activities": "其他投资活动",
  "other investing activities, net": "其他投资活动净额",
  "other liabilities": "其他负债",
  "other liabilities, net": "其他负债净额",
  "other long-term assets": "其他长期资产",
  "other long-term assets and long-term liabilities": "其他长期资产及长期负债",
  "other, net": "其他净额",
  "payment of debt extinguishment premium": "支付债务清偿溢价",
  "payment of debt issuance costs": "支付债务发行费用",
  "payments for intangible assets": "购入无形资产",
  "payments for repurchase of common and redeemable convertible preferred stock": "回购普通股及可赎回可转换优先股",
  "payments for repurchases of common stock": "回购普通股支出",
  "payments of dividends": "支付股利",
  "payments of dividends to stockholders": "向股东支付股利",
  "payments on debt obligations": "偿付债务",
  "payments on technology license obligations": "支付技术许可款项",
  "payments related to employee stock plan taxes": "支付员工持股计划相关税款",
  "payments related to repurchases of common stock": "普通股回购相关支出",
  "preferred stock": "优先股",
  "preferred stock and additional paid-in capital": "优先股及资本公积",
  "prepaid expenses and other assets": "预付费用及其他资产",
  "principal payments of debt": "偿还债务本金",
  "principal payments on property and equipment and intangible assets": "支付固定资产及无形资产相关本金",
  "principal repayments on finance leases": "偿还融资租赁本金",
  "proceeds from (repayments of) commercial paper and other short-term financing, net": "商业票据及其他短期融资借入（偿还）净额",
  "proceeds from borrowings": "取得借款",
  "proceeds from commercial paper, net": "商业票据融资净额",
  "proceeds from debt and other financing obligations": "债务及其他融资所得款项",
  "proceeds from employee equity award plans": "员工股权激励计划所得款项",
  "proceeds from employee stock plans": "员工持股计划所得款项",
  "proceeds from ipo, net of underwriting commissions and offering costs": "首次公开发行募集净额（扣除承销及发行费用）",
  "proceeds from issuance of capital stock, net of issuance costs": "发行股份所得净额（扣除发行费用）",
  "proceeds from issuance of common stock, net of costs": "发行普通股所得净额",
  "proceeds from issuance of debt, net of costs": "发行债务所得净额",
  "proceeds from issuance of preferred stock": "发行优先股所得款项",
  "proceeds from issuances of (repayments of) commercial paper, net": "商业票据发行（偿还）净额",
  "proceeds from issuances of common stock via public offerings, net of issuance costs": "公开发行普通股所得净额",
  "proceeds from issuances of mandatory convertible preferred stock, net of issuance costs": "发行强制可转换优先股所得净额",
  "proceeds from issuances of senior notes, term loan credit agreements and other borrowings, net of issuance costs": "优先票据、定期贷款及其他借款所得净额",
  "proceeds from long-term borrowings": "取得长期借款",
  "proceeds from maturities of marketable debt securities": "可交易债务证券到期收款",
  "proceeds from product rebates": "收到产品返利",
  "proceeds from sale of interest in consolidated entities, net": "出售并表企业股权所得净额",
  "proceeds from sales and maturities of debt securities": "出售及到期收回债务证券",
  "proceeds from sales and maturities of marketable securities and other investments": "出售及到期收回有价证券和其他投资",
  "proceeds from sales of businesses": "出售业务收款",
  "proceeds from sales of equity securities": "出售权益证券收款",
  "proceeds from sales of marketable debt securities": "出售可交易债务证券收款",
  "proceeds from sales of marketable securities": "出售有价证券收款",
  "proceeds from sales of non-marketable equity securities": "出售非公开交易权益证券收款",
  "proceeds from sales of non-marketable securities": "出售非公开交易证券收款",
  "proceeds from sales of property and equipment": "处置固定资产收款",
  "proceeds related to employee stock plans": "员工持股计划相关收款",
  "proceeds related to issuance of debt, net of costs": "发行债务相关所得净额",
  "property, plant, and equipment, net": "不动产、厂房及设备净额",
  "purchases of debt securities": "购入债务证券",
  "purchases of equity securities": "购入权益证券",
  "purchases of investments": "购入投资",
  "purchases of marketable debt and equity securities": "购入可交易债务及权益证券",
  "purchases of marketable securities and other investments": "购入有价证券及其他投资",
  "purchases of non-marketable equity securities": "购入非公开交易权益证券",
  "purchases of non-marketable securities": "购入非公开交易证券",
  "purchases of property, plant and equipment": "购建不动产、厂房及设备",
  "purchases of property, plant, and equipment": "购建不动产、厂房及设备",
  "purchases of technology licenses": "购入技术许可",
  "purchases related to property and equipment and intangible assets": "购建固定资产及无形资产相关支出",
  "redeemable convertible preferred stock": "可赎回可转换优先股",
  "repayment of debt": "偿还债务",
  "repayments of commercial paper, net": "偿还商业票据净额",
  "repayments of debt": "偿还债务",
  "repayments of senior notes, term loan credit agreements and other borrowings": "偿还优先票据、定期贷款及其他借款",
  "repayments on debt and other financing obligations": "偿还债务及其他融资款项",
  "repurchases of common stock - repurchase program": "回购计划下的普通股回购",
  "repurchases of stock": "股份回购",
  "retained earnings (accumulated deficit)": "留存收益（累计亏损）",
  "sales of investments": "出售投资",
  "shares repurchased for tax withholdings on vesting of equity awards": "股权奖励归属时为代扣税款而回购的股份",
  "shares repurchased for tax withholdings upon vesting of restricted stock-based awards": "限制性股份奖励归属时为代扣税款而回购的股份",
  "short-term income taxes": "短期所得税",
  "short-term unearned revenue": "短期预收收入",
  "stock-based compensation expense": "股份支付费用",
  "tax withholding paid on behalf of employees for net share settlement": "股份净额结算时代员工缴纳的预扣税款",
  "taxes paid related to net share settlement of equity awards": "股权奖励净额结算相关税款",
  "trade accounts receivable, net": "贸易应收账款净额",
  "trade receivables, net": "贸易应收款净额",
  "unrealized (gain) loss on digital assets": "数字资产未实现（收益）损失",
  "unrealized gains from equity investments, net": "股权投资未实现净收益",
  "unrealized loss on digital assets": "数字资产未实现损失",
};

export function translateStatementLabel(text: string): string {
  const trimmed = text.trim();
  const suffix = trimmed.match(/(\s*\(\d+(?:\s*,\s*\d+)*\))?\s*[:：]?$/)?.[0] ?? "";
  let key = trimmed.slice(0, trimmed.length - suffix.length).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  key = key.replace(/^(?:(?:condensed|consolidated|combined)\s+)+(?=(?:balance sheets|statements of)\b)/, "");
  const classes = key.match(/^((?:class|series) [a-z\d]+(?:(?:,? (?:and )?)(?:class|series) [a-z\d]+)*) ((?:common |preferred )?stock)( and additional paid-in capital)?$/);
  if (classes) {
    const ids = [...classes[1].matchAll(/(?:class|series) ([a-z\d]+)/g)].map(m => m[1].toUpperCase());
    const type = classes[1].startsWith("class ") ? "类" : "系列";
    return ids.join("、") + " " + type + (LABELS[classes[2]] ?? "股份") + (classes[3] ? "及资本公积" : "") + suffix;
  }
  return LABELS[key] ? LABELS[key] + suffix : text;
}

function statementRowText(row: StatementTable["rows"][number]): string {
  return row.cells.map(cell => cell.text).join(" ").replace(/\s+/g, " ").trim();
}

type StatementColumnKind = "label" | "data" | "decoration" | "empty";
type StatementColumnLayout = { index: number; kind: StatementColumnKind };
const decoration = (text: string) => /^(?:[$€£¥₹%()]|US\$|C\$|A\$)$/.test(text.trim());
const numericText = (text: string) => /^[+\-−]?(?:\(?\s*[$€£¥]?\s*)?\d[\d,.\s]*(?:%|\))?$/.test(text.trim());
const numericFact = (cell: StatementCell) => cell.facts.some(fact => fact.value !== null && /^[+\-]?\d+(?:\.\d+)?$/.test(fact.value));

export function statementColumnLayout(table: StatementTable): StatementColumnLayout[] {
  const count = Math.max(table.columns, ...table.rows.flatMap(row => row.cells.map(cell => cell.column + cell.colSpan)), 0);
  const evidence = Array.from({ length: count }, () => ({ data: false, decoration: false, text: false, label: false }));
  for (const row of table.rows) {
    const firstContent = row.cells.find(cell => cell.text.trim() && !decoration(cell.text));
    for (const cell of row.cells) {
      const text = cell.text.trim();
      const number = numericFact(cell) || numericText(text) || /^[—–-]$/.test(text);
      const label = cell === firstContent && !!text && !number && !decoration(text);
      if (label) evidence[cell.column].label = true;
      if (cell.colSpan > 1) {
        if (number) for (let column = cell.column; column < cell.column + cell.colSpan; column++) evidence[column].data = true;
        continue;
      }
      if (number) evidence[cell.column].data = true;
      else if (decoration(text)) evidence[cell.column].decoration = true;
      else if (text) evidence[cell.column].text = true;
    }
  }
  const labelColumn = evidence.findIndex(column => column.label);
  return evidence.map((column, index) => ({ index, kind: index === labelColumn ? "label"
    : column.data || column.text ? "data" : column.decoration ? "decoration" : "empty" }));
}

function translatedUnitCaption(caption: string): string {
  const parsed = caption.match(/^(?:(amounts|(?:U\.?S\.?\s+)?dollars|USD|[$€£¥])\s+)?in\s+(thousands|millions|billions)(?:\s+of\s+((?:U\.?S\.?\s+)?dollars))?(?:\s*,?\s*except\s+((?:shares?\s+and\s+)?per[ -]share\s+(?:data|amounts)))?$/i);
  if (!parsed) return caption;
  const magnitudes: Record<string, string> = { thousands: "千", millions: "百万", billions: "十亿" };
  const magnitude = magnitudes[parsed[2].toLowerCase()];
  const statedCurrency = parsed[3] || (parsed[1]?.toLowerCase() === "amounts" ? "" : parsed[1]) || "";
  if (/^dollars$/i.test(statedCurrency)) return caption;
  const currency = /^(?:USD|U\.?S\.?\s+dollars)$/i.test(statedCurrency) ? "美元"
    : statedCurrency ? ` ${statedCurrency}` : "";
  const exception = parsed[4] ? /^shares?\s+and/i.test(parsed[4]) ? "，股份数量及每股数据除外" : "，每股数据除外" : "";
  return `单位：${magnitude}${currency}${exception}`;
}

export function statementUnitCaption(table: StatementTable): string | null {
  const candidates = [table.precedingText, ...table.rows.slice(0, 8).map(statementRowText)];
  for (const text of candidates) {
    const match = text.match(/(?:[$€£¥]\s*|\b(?:(?:amounts|USD|(?:[A-Za-z][A-Za-z.]*\s+){0,3}dollars)\s+)?)in\s+(?:thousands|millions|billions)(?:\s+of\s+(?:[A-Za-z][A-Za-z.]*\s+){0,3}dollars)?(?:\s*,?\s*except\s+[^.;)\n]{1,100})?/i);
    if (match) return translatedUnitCaption(match[0].trim());
  }
  return null;
}
