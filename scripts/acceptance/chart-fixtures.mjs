// Deterministic source data for the local UserAgent. Only writes to the isolated
// Miniflare DB and R2 bucket passed in by chat-research.mjs.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  computeMacroPointMetrics,
  evaluateMacroRegimeAndAnomalies,
  buildMacroValuationPack,
  synthesizeDerivedMacroSeries,
} from "../../src/foundation/macro/compute.ts";
import {
  ensureMacroSeriesCatalogSeeded,
  listMacroSeriesRows,
  insertMacroSnapshotRecord,
  defaultMacroHarnessConfig,
  upsertMacroSeriesPoints,
} from "../../src/foundation/macro/store.ts";
import { MACRO_SERIES_CATALOG } from "../../src/foundation/macro/catalog.ts";
import { prepareDraft, checkLabels, draftHash } from "../../src/agents/research/skills/valuation/model.ts";
import { renderValuation } from "../../src/agents/research/skills/valuation/report.ts";
import { sampleInputs } from "../../src/agents/research/skills/valuation/test-fixture.ts";
import { encodeModel } from "../../src/agents/research/skills/valuation/publication.ts";

const date = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
const tradingDay = () => {
  let ago = 1;
  while ([0, 6].includes(new Date(date(ago)).getUTCDay())) ago++;
  return date(ago);
};
const hash = (body) => createHash("sha256").update(body).digest("hex");

async function seedValuation(db, bucket) {
  const now = new Date().toISOString();
  const { basis, proposal, documents } = sampleInputs("2026-09-30", date(3));
  const disclosure = await db
    .prepare(
      "SELECT accession_number AS accession, filing_date AS publishedAt FROM sec_filings WHERE ticker='DEMO' ORDER BY filing_date DESC LIMIT 1",
    )
    .first();
  if (disclosure) basis.disclosure = { ...disclosure, needsCheck: false };
  const draft = await prepareDraft(proposal, basis, documents, null);
  const reviewed = {
    ...draft,
    schemaVersion: "valuation.v1",
    review: {
      digest: await draftHash(draft),
      reviewedAt: basis.asOf,
      round: 1,
      checks: checkLabels.map((key) => ({ key, pass: true, reason: "测试估值样本" })),
    },
  };
  const id = "pub_valuation_DEMO_1";
  const body = renderValuation(reviewed);
  const json = await encodeModel(reviewed, id, hash(body));
  const path = "local/" + id,
    prefix = path + "/" + hash(json);
  await bucket.put(path + ".md", body);
  await bucket.put(prefix + "/valuation.json", json);
  await db.batch([
    db.prepare("CREATE TABLE financial_complete_current(version_id TEXT)"),
    db.prepare("INSERT INTO financial_complete_current VALUES(?)").bind(basis.financialVersion),
    db.prepare(
      "CREATE TABLE research_valuation_closes(ticker, trading_day, closed_at, close, currency, recorded_at, source_url)",
    ),
    db
      .prepare("INSERT INTO research_valuation_closes VALUES(?,?,?,?,?,?,?)")
      .bind("DEMO", tradingDay(), tradingDay() + "T21:00:00Z", 18.74, "USD", now, "https://example.test/close"),
    db
      .prepare("INSERT INTO research_publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(
        id,
        "valuation:DEMO",
        "valuation",
        "DEMO",
        null,
        1,
        "local-valuation",
        "模拟估值",
        "三种情景",
        "[]",
        path + ".md",
        prefix,
        hash(body),
        basis.asOf,
        basis.asOf,
      ),
    ...[
      ["valuation", id],
      ["business", basis.business.publicationId],
    ].map(([skill, publication]) =>
      db
        .prepare("INSERT INTO research_current_publications VALUES (?,?,?,?,?,?,?,?)")
        .bind(skill + ":DEMO", skill, "DEMO", null, publication, 1, basis.asOf, basis.asOf),
    ),
  ]);
}

async function seedRates(db) {
  const asOf = tradingDay();
  const now = new Date().toISOString();
  const days = Array.from({ length: 91 }, (_, i) => date(91 - i)).filter(
    (day) => ![0, 6].includes(new Date(day).getUTCDay()),
  );
  const samples = new Map();
  for (const [term, value] of Object.entries({
    "3m": 3.95,
    "6m": 3.89,
    "1y": 3.76,
    "2y": 3.68,
    "5y": 3.86,
    "10y": 4.18,
    "20y": 4.52,
    "30y": 4.61,
  })) {
    const history = days.map((day, i) => {
      const t = i / (days.length - 1);
      const bump = 0.05 * Math.sin(16 * t) + 0.025 * Math.sin(55 * t) - 0.16 * Math.sin(7 * t);
      const shift = term === "10y" ? -0.24 * (1 - t) + bump : -0.02 * (1 - t) + bump * 0.12;
      return { date: day, value: Number((value + (i === days.length - 1 ? 0 : shift)).toFixed(3)) };
    });
    samples.set("macro_us_ust_" + term, history);
  }
  for (const [key, values] of synthesizeDerivedMacroSeries(samples)) samples.set(key, values);
  await ensureMacroSeriesCatalogSeeded(db, now);
  for (const def of MACRO_SERIES_CATALOG) {
    const points = samples.get(def.seriesId);
    if (points?.length) await upsertMacroSeriesPoints(db, def, points, computeMacroPointMetrics(points), now);
  }
  const rows = await listMacroSeriesRows(db);
  const harness = defaultMacroHarnessConfig();
  const state = evaluateMacroRegimeAndAnomalies(rows, samples, harness, { asOf });
  const common = {
    snapshotId: "sim-macro",
    ledgerHash: "test-ledger",
    asOf,
    regime: state.regime,
    regimeConfidence: state.regimeConfidence,
    yieldCurveAnalysis: state.yieldCurveAnalysis,
    signals: state.signals,
  };
  const { pack } = await buildMacroValuationPack({ ...common, rows, harness });
  const summary = {
    ...common,
    materialAnchorHash: pack.materialAnchorHash,
    pillarScores: state.pillarScores,
    liquidityRegime: state.liquidityRegime,
    anomalies: state.anomalies,
    highlights: [],
    stageReportId: null,
    stageVersion: null,
    createdAt: now,
  };
  await insertMacroSnapshotRecord(db, {
    ...summary,
    valuationPack: pack,
    summary,
    r2Key: "test/ledger.json",
    stageR2Key: null,
  });
}

async function seedFinancials(db) {
  const dates = [
    "2024-12-31",
    "2025-03-31",
    "2025-06-30",
    "2025-09-30",
    "2025-12-31",
    "2026-03-31",
    "2026-06-30",
    "2026-09-30",
  ];
  for (const [ticker, margins] of Object.entries({
    DEMO: [38.2, 39.0, 41.7, 43.2, 45.9, 45.1, 46.7, 47.2],
    PEER: [44.8, 45.6, 44.1, 43.5, 43.1, 44.4, 43.7, 43.2],
  })) {
    const observation = (seriesId, unit, values) => ({
      seriesId,
      annual: [],
      quarters: dates.map((endDate, i) => ({
        endDate,
        sourceAccession: "synthetic-" + ticker + "-" + i,
        sourceFiledAt: endDate,
        periodScope: "quarter",
        qualityStatus: "validated_xbrl",
        seriesId,
        unit,
        ...(unit === "USD" ? { currency: "USD" } : {}),
        value: String(values[i]),
      })),
    });
    const payload = {
      registryVersion: "sec-canonical-series.v7",
      series: [
        observation(
          "revenue",
          "USD",
          margins.map((_, i) => (100 + i * 5) * 1000000),
        ),
        observation(
          "gross_margin",
          "ratio",
          margins.map((v) => v / 100),
        ),
        observation(
          "operating_margin",
          "%",
          margins.map((v) => Number((v - 18).toFixed(2))),
        ),
      ],
    };
    await db
      .prepare("INSERT INTO sec_cache VALUES(?,?,?)")
      .bind("sec:fundamentals:" + ticker, JSON.stringify(payload), new Date().toISOString())
      .run();
  }
}

export async function seedCharts(db, bucket, request) {
  await seedFinancials(db);
  await seedValuation(db, bucket);
  await seedRates(db);
  for (const [kind, threshold, ticker] of [
    ["max_single_weight", 30],
    ["min_cash_pct", 8],
    ["max_underlying_weight", 25, "PEER"],
  ]) {
    const response = await request("guardrails", "simulator", { kind, threshold, ticker });
    assert.equal(response.status, 200, await response.text());
  }
}
