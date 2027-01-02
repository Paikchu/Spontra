import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkup } from "./disclosure-extraction.ts";
import { tableGrid, sourceTableText } from "./table-grid.ts";

const grid = (html: string) => tableGrid(parseMarkup(html).nodes.find(n => n.local === "table")!);
const body = (span: string) => '<table><tbody><tr><td rowspan="' + span + '">Debt</td><td>Current</td><td>120</td></tr><tr><td>Prior</td><td>(90)</td></tr></tbody><tbody><tr><td>Cash</td><td>Other</td><td>40</td></tr></tbody></table>';
test("zero rowspan ends at the last row of its own row group", () => {
  for (const span of ["0", "2"]) {
    const g = grid(body(span));
    assert.deepEqual(g.issues, []);
    assert.equal(g.columns, 3);
    assert.deepEqual(g.rows.map(r => r.cells.map(c => [c.column, c.text])), [
      [[0,"Debt"],[1,"Current"],[2,"120"]], [[1,"Prior"],[2,"(90)"]], [[0,"Cash"],[1,"Other"],[2,"40"]],
    ]);
    assert.equal(g.rows[0]!.cells[0]!.rowSpan, 2);
    assert.match(sourceTableText(g), /R2 \[B\] Prior   \[C\] \(90\)/);
  }
});
test("an excessive positive rowspan cannot cross into another row group", () => {
  const g = grid(body("5"));
  assert.ok(g.issues.some(i => i.startsWith("ROWSPAN_CROSSES_GROUP")));
  assert.equal(g.columns, 3);
  assert.deepEqual(g.rows[2]!.cells.map(c => c.column), [0,1,2]);
});
test("a spanning cell cannot silently overwrite occupied columns", () => {
  const g = grid('<table><tr><td>A</td><td rowspan="2">B</td></tr><tr><td colspan="2">C</td></tr></table>');
  assert.ok(g.issues.some(i => i.startsWith("OVERLAPPING_CELL")));
});
