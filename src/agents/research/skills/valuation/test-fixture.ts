import type { ForecastBasis, Proposal } from "./model.ts";
import type { SourceDocument } from "../business/evidence.ts";
import type { ValuationDrivers } from "../business/valuation.ts";

export const businessBody = "# 测试企业业务\n\n## 估值假设与验证信号\n\n存量服务按月收费，签约后仍需验收。";

export function sampleInputs(end = "2026-09-30", asOf = "2026-12-01") {
  const drivers: ValuationDrivers = {
    schemaVersion: "business-drivers.v1",
    ticker: "DEMO",
    reportSha256: "a".repeat(64),
    dataAsOf: asOf,
    businessLines: [{ line: "测试订阅", industry: "software", models: ["subscription"] }],
    drivers: (["留存", "利润率"] as const).map((variable, i) => ({
      hypothesis: i ? "成本可能回升" : "客户续约保持稳定",
      variable,
      mechanism: i ? "服务交付成本影响营业利润率" : "续约扩大收费基础",
      evidence: "存量服务按月收费",
      counterEvidence: "尚未披露取消率",
      confidence: i ? "低" : "中",
      indicator: i ? "每客户服务成本" : "合同收入",
      reviewAt: "下次季度披露",
      upside: i ? "单位交付成本下降" : "合同提前续签",
      downside: i ? "服务成本增速超过收入增速" : "续签折扣扩大",
      sources: [{ id: "sec-001", url: "https://example.test/disclosure" }],
    })),
  };
  const basis: ForecastBasis = {
    ticker: "DEMO",
    asOf: asOf + "T19:30:00.000Z",
    periodEnd: end,
    currency: "USD",
    financialVersion: "accounts1",
    financialCompany: false,
    revenue: 1000,
    history: ["2026-09-30", "2026-06-30", "2026-03-31", "2025-12-31"].map((periodEnd) => ({
      periodStart: "2026-01-01",
      periodEnd,
      revenue: 250,
      income: 44,
      source: "test",
    })),
    business: { publicationId: "pub_business_DEMO_1", version: 1, drivers },
    earnings: null,
  };
  const facts = (amount: number, quote: string) => ({ amount, scale: 1 as const, sourceId: "capital", quote });
  const growth = (v: number) => ({
    growth: v,
    margin: 0.25,
    tax: 0.2,
    depreciation: 0.05,
    capex: 0.1,
    workingCapital: 0.02,
    interest: 0.03,
    shareGrowth: 0,
    terminal: { discount: 0.1, perpetualGrowth: 0.02, terminalReturn: 0.14 },
  });
  const evidence = [{ sourceId: "business", quote: "存量服务按月收费" }];
  const proposal: Proposal = {
    schemaVersion: "valuation-input.v1",
    ticker: "DEMO",
    periodEnd: end,
    currency: "USD",
    kind: "operating",
    selection: {
      primary: "dcf",
      crossCheck: null,
      reason: "收入可预测，按现金流折现。",
      alternative: "缺少可比样本，暂不使用前瞻倍数。",
      reconsider: "收入模型变更或融资结构重组时重估。",
    },
    shares: [facts(100, "Common shares outstanding | shares | 100")],
    dilutedShares: facts(110, "Diluted weighted shares | diluted | 110"),
    bridge: { debt: [facts(150, "Borrowings | debt | 150")], cash: [facts(60, "Cash | cash | 60")], otherClaims: [] },
    capitalNote: "金额和股数均使用基础单位，未包含经营租赁。",
    benchmarks: [],
    bear: growth(-0.04),
    base: growth(0.05),
    bull: growth(0.1),
    drivers: [
      { id: 1, field: "growth", reason: "续约稳定带动未来收入增加" },
      { id: 2, field: "watch", reason: "待核实成本构成" },
    ],
    assumptions: [
      { fields: ["growth", "margin"], reason: "按有效合约及历史服务收入区间预测", evidence },
      { fields: ["tax", "interest", "shareGrowth"], reason: "税率及融资规模保持平稳", evidence },
      { fields: ["depreciation", "capex", "workingCapital"], reason: "稳态折旧与设备更新节奏", evidence },
      { fields: ["discount", "perpetualGrowth", "terminalReturn"], reason: "以长期回报和资本成本为参照", evidence },
    ],
    risks: "取消率回升可能导致盈利下降。",
    reviewAt: new Date(Date.parse(asOf) + 86400000 * 45).toISOString().slice(0, 10),
  };
  const documents: SourceDocument[] = [
    { id: "business", title: "测试业务研究", text: JSON.stringify(drivers) },
    {
      id: "capital",
      title: "测试财报",
      text: [...proposal.shares, proposal.dilutedShares!, ...proposal.bridge!.debt, ...proposal.bridge!.cash]
        .map((x) => x.quote)
        .join("\n"),
    },
  ];
  return { basis, proposal, documents };
}
