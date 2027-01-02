import { descendants, nodeText, type Element } from './disclosure-extraction.ts';

export interface GridCell { column: number; rowSpan: number; colSpan: number; header: boolean; text: string; node: Element }
export interface TableGrid { rows: { cells: GridCell[] }[]; columns: number; issues: string[] }

function columnLabel(index: number): string {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  }
  return label;
}

export function sourceTableText(grid: TableGrid): string {
  return grid.rows.map((row, index) => {
    const cells = row.cells.filter(cell => cell.text).map(cell => {
      const first = columnLabel(cell.column);
      const last = cell.colSpan > 1 ? ":" + columnLabel(cell.column + cell.colSpan - 1) : "";
      const height = cell.rowSpan > 1 ? " rowspan=" + cell.rowSpan : "";
      return "[" + first + last + height + "] " + cell.text;
    });
    return cells.length ? "R" + (index + 1) + " " + cells.join("   ") : "";
  }).filter(Boolean).join("\n");
}

const ancestor = (n: Element, tag: string): Element | null => { for (let p = n.parent; p; p = p.parent) if (p.local === tag) return p; return null; };

export function tableGrid(table: Element): TableGrid {
  const rows = descendants(table).filter(n => n.local === 'tr' && ancestor(n, 'table') === table);
  // Row spans end at their own row group (including the implicit group of
  // unwrapped rows). A zero span extends to the end of that group.
  const rowGroup = (row: Element): Element => {
    for (let p = row.parent; p && p !== table; p = p.parent) {
      if (['thead', 'tbody', 'tfoot'].includes(p.local)) return p;
    }
    return table;
  };
  const groups = rows.map(rowGroup);
  const groupEnds: number[] = [];
  for (let r = rows.length - 1; r >= 0; r--) {
    groupEnds[r] = groups[r] === groups[r + 1] ? groupEnds[r + 1]! : r + 1;
  }
  const occupied = new Map<number, number>(), issues: string[] = [];
  let columns = 0;
  const result = rows.map((row, r) => {
    if (r === 0 || groups[r] !== groups[r - 1]) occupied.clear();
    let column = 0;
    return {
      cells: descendants(row).filter(n => ['td', 'th'].includes(n.local) && ancestor(n, 'tr') === row && ancestor(n, 'table') === table).map(cell => {
        while ((occupied.get(column) ?? 0) > r) column++;
        const span = (name: 'rowspan' | 'colspan') => {
          const raw = cell.attributes[name];
          if (raw === undefined) return 1;
          const v = Number(raw);
          if (!/^\s*\d+\s*$/.test(raw) || !Number.isSafeInteger(v) || v < (name === 'rowspan' ? 0 : 1) || v > 1000) {
            issues.push(`INVALID_${name.toUpperCase()}:${cell.start}`);
            return 1;
          }
          return v;
        };
        const colSpan = span('colspan'), requestedSpan = span('rowspan'), at = column;
        const remaining = groupEnds[r]! - r;
        if (requestedSpan > remaining) issues.push(`ROWSPAN_CROSSES_GROUP:${cell.start}`);
        const rowSpan = requestedSpan === 0 ? remaining : Math.min(requestedSpan, remaining);
        for (let c = at; c < at + colSpan; c++) {
          if ((occupied.get(c) ?? 0) > r) issues.push(`OVERLAPPING_CELL:${cell.start}:${c}`);
          occupied.set(c, Math.max(occupied.get(c) ?? 0, r + rowSpan));
        }
        column += colSpan; columns = Math.max(columns, column);
        return { column: at, colSpan, rowSpan, header: cell.local === 'th', text: nodeText(cell, { blocks: true, documentTextMode: true }).replace(/\s+/g, ' ').trim(), node: cell };
      }),
    };
  });
  if (!table.closed) issues.push('UNCLOSED_TABLE');
  return { rows: result, columns, issues };
}
