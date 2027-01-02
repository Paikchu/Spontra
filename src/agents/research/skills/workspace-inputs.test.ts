import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../../../ai/computer/utils.ts";
import type { BusinessFlowQuarter, FlowAmount, PublicBusinessFlow } from "../../../foundation/financials/business-flow-contract.ts";
import type { CapitalLine, CapitalQuarter, CashFlowStatement } from "../../../foundation/financials/capital-structure-contract.ts";
import { readCompanyStatements, type MapDerived } from "../../../foundation/financials/data/derived.ts";
import { checkCompleteFlow } from "../../../foundation/financials/runtime/completeness.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { captureSnapshot } from "./expectations/snapshot.ts";
import { RESEARCH_SKILLS } from "./registry.ts";
import { buildResearchFinancials } from "./workspace-inputs.ts";
import { businessInputs, BUSINESS_VERSION } from "./business/index.ts";
import { sha256 } from "../../../lib/sha256.ts";

const accession = "0000000011-26-000001";
const url = secArchiveDocumentUrl(secArchiveRoot(11, accession), "test.htm");
const source = { accession, url, form: "10-Q", filedAt: "2026-11-10" };
const periodEnd = "2026-09-30";
const periodStart = "2026-07-01";
const currency = "USD";

function quarter(start: string, end: string): BusinessFlowQuarter {
  function amount(concept: string, value: string): FlowAmount {
    return {
      value, basis: "reported", definition: concept, comparabilityKey: concept, sourceIds: [accession],
      lineage: [{ accession, url, concept, contextId: "q", periodStart: start, periodEnd: end, dimensions: {}, parserVersion: "test" }],
    };
  }
  const figures = { revenue: 120, cost: 60, gross: 60, operatingExpenses: 20, operating: 40, other: -2, pretax: 38, tax: 8, net: 30 };
  return {
    id: end, label: end, periodType: "3M", periodStart: start, periodEnd: end, incomeModel: "standard",
    currency, scale: 1000, basisLabel: "test", reportedAt: source.filedAt, sources: [{ id: accession, title: "SEC filing", url }],
    figures: Object.fromEntries(Object.entries(figures).map(([key, value]) => [key, amount(key, String(value))])),
    segmentsComplete: true,
    segments: [{
      name: 'Cloud, "Core"', id: "cloud", revenue: amount("revenue", "120"), disclosure: "",
      description: "", products: [], customers: null, monetization: null, sourceIds: [accession],
    }],
  };
}

const current = quarter(periodStart, periodEnd);
const prior = quarter("2026-04-01", "2026-06-30");
const flow: PublicBusinessFlow = { schemaVersion: "business-flow.v1", ticker: "TEST", quarters: [current, prior], fetchedAt: null };

function line<Group extends string>(group: Group, value: string): CapitalLine<Group> {
  return { id: group + value, group, label: group, concept: group, value };
}

const cashFlow: CashFlowStatement = {
  periodStart, periodEnd, currency, basis: "reported", sources: [source],
  operating: { total: "32000", lines: null },
  investing: { total: "-76", lines: [line("capex", "-25.12"), line("capex", "-0.88"), line("acquisitions", "-50")] },
  financing: { total: "0", lines: null }, netChange: "31924", fxEffect: null, supplemental: [],
};
const capital: CapitalQuarter = {
  periodEnd, cashFlow, yearToDate: null,
  balanceSheet: {
    asOf: periodEnd, currency, source,
    assets: [line("cash", "70"), line("cash", "30"), line("inventory", "50")],
    liabilities: [line("debt", "40"), line("leases", "10")],
    equity: [line("retained", "100")],
    totals: { assets: "150", liabilities: "50", equity: "100", currentAssets: null, currentLiabilities: null },
  },
};
function derivedWith(quarter: CapitalQuarter): MapDerived {
  return {
    ticker: flow.ticker, builtAt: source.filedAt, inputs: "test", pendingFilings: 0, reports: null,
    flowKey: JSON.stringify([flow.ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]),
    capital: { schemaVersion: "capital-structure.v1", ticker: flow.ticker, quarters: [quarter] },
  };
}

test("report skills mount matching financials while short news tasks receive event context only", async () => {
  assert.deepEqual(checkCompleteFlow(flow), { complete: true, reasons: [] });
  const derived = derivedWith(capital);
  let annualAccession: string | undefined = undefined;
  const ref = { ticker: flow.ticker, accession, version: "test" };
  const filing = { ...ref, form: source.form, filedAt: source.filedAt, documentUrl: url, reportDate: periodEnd };
  const material = { ref, filing, documents: [], tables: [], facts: [], blocks: [{
    id: "p1", documentId: "main", filename: "test.htm", kind: "paragraph", text: "Reported revenue in thousands.",
    path: [], locator: { page: null },
  }] };
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first() {
              if (sql.includes("SELECT COALESCE(")) return { cik: "0000000011" };
              if (sql.includes("SELECT v.payload_json")) return { payload_json: JSON.stringify(flow) };
              if (values[0] === "sec:map-derived:v1:TEST") return { payload: JSON.stringify(derived) };
              if (sql.includes("FROM sec_filings") && values[1] === accession)
                return { ...filing, cik: "0000000011", filingDate: source.filedAt, accessionNumber: accession };
              if (values[0] === "filing-material:state:v1:TEST:" + accession)
                return { payload: JSON.stringify({ status: "ready", ref, filing }) };
              return null;
            },
            async all() {
              if (sql.includes("FROM sec_filings") && annualAccession) return { results: [{
                ...filing, form: "10-K", accessionNumber: annualAccession, filingDate: source.filedAt, cik: "0000000011",
              }] };
              return { results: [] };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const env = { DB: db, SEC_USER_AGENT: "test", SEC_FILINGS: {
    get: async () => ({ text: async () => JSON.stringify(material) }),
  } as unknown as R2Bucket };
  const snapshot = await captureSnapshot(env, flow.ticker, new Date("2026-11-12"), async () => new Response(null, { status: 503 }));
  for (const skill of Object.values(RESEARCH_SKILLS)) {
    if (skill.id === "news") {
      const event = { ticker: flow.ticker, title: "CEO interview", url: "https://example.org/news", publishedAt: snapshot.asOf };
      const workspace = await skill.prepareWorkspace(env, {
        runId: "news", ticker: flow.ticker, objective: "check headline",
        referenceInputs: [{ kind: "text", label: "news", content: JSON.stringify(event) }],
      });
      assert.deepEqual(workspace.workspaceFiles.map(file => file.path), ["/workspace/in/news.json"]);
      assert.equal(JSON.parse(workspace.contextSummary).article.title, event.title);
      continue;
    }
    const frozenJournal = new Map<string, string>();
    const workspace = await skill.prepareWorkspace(env, {
      journal: skill.id === "earnings" || skill.id === "business"
        ? {
            get: (key) => frozenJournal.get(key) ?? null,
            putOnce: (key, value) => {
              if (!frozenJournal.has(key)) frozenJournal.set(key, value);
              return frozenJournal.get(key)!;
            },
          }
        : { get: key => key === "snapshot" ? JSON.stringify(snapshot) : key === "valuation" ? JSON.stringify({
            basis:{ticker:flow.ticker,asOf:snapshot.asOf,business:{drivers:{ticker:flow.ticker,drivers:[]}}},
            documents:[{id:"financials",title:"测试财务数据",text:snapshot.financials}],filings:[],previous:null,
          }) : null, putOnce: () => assert.fail("unexpected write") },
      runId: "test", ticker: flow.ticker, objective: "check inputs", referenceInputs: [],
      accessionNumber: skill.id === "earnings" ? accession : null,
    });
    if (skill.id === "earnings") assert.ok(workspace.initialSources.some(s => s.url === url));
    const filename = skill.id === "earnings" ? "financials-history.csv" : "financials.csv";
    const csv = workspace.workspaceFiles.find(file => file.path === "/workspace/in/" + filename)?.content;
    assert.ok(typeof csv === "string");
    if (skill.id === "business") {
      assert.deepEqual(workspace.productLeads, ['Cloud, "Core"']);
      assert.equal(workspace.documents?.find(doc => doc.id === "financials")?.text, csv);
    }
    const [row, previous] = parseCsv(csv);
    if (skill.id === "expectations" || skill.id === "valuation") {
      assert.deepEqual([row.periodEnd, row.revenue, row.grossProfit, row.operatingIncome, row.netIncome, row.currency],
        [periodEnd, "120000", "60000", "40000", "30000", currency]);
      assert.equal(row.operatingCashFlow, "32000");
      assert.equal(row.capexOutflow, "26");
      assert.equal(previous.operatingCashFlow, "NA");
      assert.equal(previous.capexOutflow, "NA");
      assert.ok(workspace.initialSources.some(source => source.sourceType === "financials"));
      continue;
    }
    assert.deepEqual(row, {
      periodEnd, revenue: "120000", grossProfit: "60000", operatingIncome: "40000", netIncome: "30000",
      operatingCashFlow: "32000", capex: "26", currency,
      ...(skill.id === "business" ? { fiscal: "", research: "", cash: "100", debt: "40", segments: 'Cloud, "Core":120000' } : {}),
    });
    assert.equal(previous?.operatingCashFlow, "");
    assert.equal(previous?.capex, "");
    assert.ok(workspace.initialSources.some(source => source.sourceType === "financials"));
  }
  const earlier = quarter("2026-01-01", "2026-03-31");
  derived.reports = { ...flow, quarters: [current, prior, earlier] };
  const detail = await readCompanyStatements(db, flow.ticker);
  assert.deepEqual(detail.history?.quarters.map(q => q.periodEnd), [earlier.periodEnd, prior.periodEnd, current.periodEnd]);
  assert.equal(detail.reports?.quarters.at(-1)?.figures.net?.value, "30");
  derived.flowKey = "older financial version";
  assert.equal((await readCompanyStatements(db, flow.ticker)).history?.quarters.length, 2);
  const baseline = await businessInputs(db, flow.ticker);
  assert.equal(baseline?.fingerprint, await sha256(JSON.stringify({
    skill: BUSINESS_VERSION, ticker: flow.ticker, latestPeriod: periodEnd, annualAccession: null,
  })));
  annualAccession = "0000000011-26-000002";
  assert.notEqual((await businessInputs(db, flow.ticker))?.fingerprint, baseline?.fingerprint);
});

test("do not mix cumulative, mismatched or undisclosed amounts into a quarter", () => {
  const sheet = capital.balanceSheet!;
  for (const mismatch of [
    { ...capital, cashFlow: null, yearToDate: cashFlow, balanceSheet: null },
    { ...capital, cashFlow: { ...cashFlow, currency: "EUR" }, balanceSheet: { ...sheet, currency: "EUR" } },
    { ...capital, cashFlow: { ...cashFlow, periodStart: "2026-01-01" }, balanceSheet: { ...sheet, asOf: "2026-06-30" } },
    { ...capital, cashFlow: { ...cashFlow, periodEnd: "2026-06-30" }, balanceSheet: { ...sheet, assets: [], liabilities: [] } },
  ]) {
    const first = parseCsv(buildResearchFinancials("business", flow, derivedWith(mismatch)).csv)[0]!;
    for (const name of ["operatingCashFlow", "capex", "cash", "debt"]) assert.equal(first[name], "", name);
  }
});

test("keep zeros, negative amounts and large decimals distinct from missing disclosures", () => {
  const figures = {
    revenue: { ...current.figures.revenue!, value: "9007199254740993.125" },
    gross: { ...current.figures.gross!, value: null },
    operating: { ...current.figures.operating!, value: "0" },
    net: { ...current.figures.net!, value: "-0.0125" },
  };
  const custom = { ...flow, quarters: [{ ...current, figures }] };
  const first = parseCsv(buildResearchFinancials("earnings", custom, null).csv)[0]!;
  assert.equal(first.revenue, "9007199254740993125");
  assert.equal(first.operatingIncome, "0");
  assert.equal(first.grossProfit, "");
  assert.equal(first.netIncome, "-12.5");
});

test("the published quarter wins over a duplicate and the earnings file keeps the latest twelve periods", () => {
  const older = Array.from({ length: 12 }, (_, i) => ({ ...prior, periodEnd: `${2010 + i}-06-30` }));
  const reports = { ...flow, quarters: [{ ...current, figures: {} }, ...older] };
  const snapshot = { ...derivedWith(capital), reports };
  const history = buildResearchFinancials("earnings", flow, snapshot);
  const rows = parseCsv(history.csv);
  assert.equal(rows.length, 12);
  assert.equal(rows[0]!.revenue, "120000");
  assert.equal(rows.at(-1)!.periodEnd, "2012-06-30");
  assert.equal(buildResearchFinancials("business", flow, snapshot).quarterCount, 14);
});
