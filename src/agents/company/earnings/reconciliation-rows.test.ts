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
