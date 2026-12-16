import test from "node:test";
import assert from "node:assert/strict";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import { indexReconciliationRows } from "./reconciliation-rows.ts";

const head = `R1 [A:AD] Reconciliation of GAAP to non-GAAP measures
R2 [A:AD] ($ in millions)
R3 [J:L] Three Months Ended   [AB:AD] Nine Months Ended
R4 [J:L] September 30,   [AB:AD] September 30,
R5 [J:L] 2026   [AB:AD] 2026`;
const rows = `R6 [A:F] Net cash provided by operating activities   [J] $   [K] 1,005   [AB] $   [AC] 3,000
R7 [D:F] Purchases of property   [J:K] (1,200)   [AB:AC] (1,700)
R8 [D:F] Principal payments on equipment   [J:K] (5)   [AB:AC] (30)
R9 [A:F] Free cash flow   [J] $   [K] (200)   [AB] $   [AC] 1,270`;
function example(header = head, body = rows): MaterialSnapshot {
  const block = { kind: "table", documentId: "doc", filename: "results.htm", sourceUrl: "https://example.test/report" };
  return {
    filing: { form: "8-K" },
    facts: [],
    blocks: [
      { ...block, id: "head", readingText: header },
      { ...block, id: "body", text: body },
    ],
  } as unknown as MaterialSnapshot;
}

test("physical reconciliation preserves signed outflows, a negative total, periods, and exact column identities", () => {
  const sources: Record<string, DataProvenanceSourceEntry> = {};
  const lines = indexReconciliationRows(example(), sources);
  assert.equal(lines.length, 8);
  assert.equal(sources.r_body_7_J.valueBase, -1_200_000_000);
  assert.equal(sources.r_body_9_K.valueBase, -200_000_000);
  assert.equal(sources.r_body_9_K.period, "3 months to 2026-09-30");
  assert.equal(sources.r_body_9_AC.period, "9 months to 2026-09-30");
  assert.equal(sources.r_body_9_AC.valueBase, 1_270_000_000);
  assert.equal(JSON.parse(lines[7]).header, "head");
  assert.deepEqual(indexReconciliationRows(example(), sources), []);
  assert.equal(indexReconciliationRows(example("", head + "\n" + rows), {}).length, 8);
});

test("missing, inconsistent, duplicated or cross-document headers and unsigned deductions fail closed", () => {
  const cross = example();
  cross.blocks[0].documentId = "other";
  const gap = example();
  gap.blocks.splice(1, 0, { ...gap.blocks[0], kind: "paragraph" });
  for (const material of [
    cross,
    gap,
    example(head.replace("$", "")),
    example(head.replace("millions", "")),
    example(head.replace("Three", "")),
    example(head.replace("Three", "Three and six")),
    example(head.replace("Nine", "Three")),
    example(head.replace("September 30", "September 31")),
    example(head.replace("[J:L] 2026", "[J:K] 2026")),
    example(head, rows.replace("(5)", "5")),
    example(head, rows.replace("1,270", "1,271")),
    example(head, rows.replace("[J:K] (5)", "[J:P] (5)")),
  ]) {
    const sources = {};
    assert.deepEqual(indexReconciliationRows(material, sources), []);
    assert.deepEqual(sources, {});
  }
});

const fiscal = `R2 [C:P] Fiscal 2028
R3 [C:D] Q1   [F:G] Q2   [I:J] Q3   [L:M] Q4   [O:P] TOTAL
R5 [A] GAAP Operating Cash Flow   [C] $   [D] 140   [F] $   [G] 80   [O] $   [P] 220
R7 [A] Capital Expenditures   [D] (50   [E] )   [G] (210   [H] )   [P] (260   [Q] )
R9 [A] Free Cash Flow   [C] $   [D] 90   [F] $   [G] (130   [H] )   [O] $   [P] (40   [Q] )`;
function release(body = fiscal) {
  const snapshot = example("($ in millions)", body);
  const heading = { ...snapshot.blocks[0]!, kind: "paragraph" as const };
  snapshot.blocks = [
    { ...heading, id: "cash" },
    { ...heading, id: "title", readingText: "FREE CASH FLOW (1)" },
    heading,
    snapshot.blocks[1]!,
  ];
  snapshot.blocks[0]!.kind = "table";
  const base = { passageId: "cash", col: 0, periodEnd: "2027-11-30", periodMonths: 6, unit: "USD" };
  snapshot.facts = [
    { ...base, label: "Net cash provided by operating activities", value: 220e6 },
    { ...base, label: "Capital expenditures", value: -260e6 },
  ] as MaterialSnapshot["facts"];
  return snapshot;
}

test("fiscal headings index only reported quarters and match two YTD statement facts for a dated quarter", () => {
  const sources: Record<string, DataProvenanceSourceEntry> = {};
  assert.equal(indexReconciliationRows(release(), sources).length, 6);
  assert.equal(sources.r_body_5_G.valueBase, 80e6);
  assert.equal(sources.r_body_7_G.valueBase, -210e6);
  assert.equal(sources.r_body_9_G.valueBase, -130e6);
  assert.equal(sources.r_body_9_G.shown, "(130)");
  assert.equal(sources.r_body_9_G.period, "3 months to 2027-11-30");
  assert.equal(sources.r_body_9_D.period, "FY2028 Q1");
  assert.ok(!sources.r_body_9_P);
  const ambiguous = release();
  ambiguous.facts[1]!.col = 1;
  const out: Record<string, DataProvenanceSourceEntry> = {};
  indexReconciliationRows(ambiguous, out);
  assert.equal(out.r_body_9_G.period, "FY2028 Q2");
});

test("fiscal reconciliation requires complete headings, adjacent USD scale, matched signs, totals and columns", () => {
  const missing = release();
  missing.blocks[2]!.readingText = "(in millions)";
  for (const s of [
    missing,
    release(fiscal.replace("Q3", "Q2")),
    release(fiscal.replace("[H] )", "[I] )")),
    release(fiscal.replace("(130", "(131")),
    release(fiscal.replace("220", "221").replace("(40", "(39")),
  ]) {
    assert.deepEqual(indexReconciliationRows(s, {}), []);
  }
});
