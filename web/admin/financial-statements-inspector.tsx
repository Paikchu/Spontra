import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowDown2 as ChevronDown, FileText, Refresh as LoaderCircle, Maximize2, Search, Xmark as X } from "reicon-react";
import type { DisclosureAuditSummary } from "@/src/foundation/financials/disclosure-audit-contract";
import type { FinancialStatements, StatementCell, StatementTable } from "@/src/foundation/financials/runtime/financial-statements";
import { adminApi, AdminApiError } from "./admin-api";
import { classifyStatementCategory, STATEMENT_CATEGORY_LABELS, statementColumnLayout, statementUnitCaption, translateStatementLabel, type StatementCategory } from "./financial-statement-presentation";
import "./financial-statements.css";

const categoryOrder: StatementCategory[] = ["balance", "income", "cashflow", "other", "notes"];
const formLabel = (form: string) => `${/^(?:10-K|20-F)/.test(form) ? "年报" : form.startsWith("6-K") ? "中期报表（6-K 申报日）" : "季报"}${form.endsWith("/A") ? "（修订）" : ""}`;
const cellKey = (row: number, cell: StatementCell) => `${row}:${cell.column}`;
const hasNumericFact = (cell: StatementCell) => cell.facts.some(fact => fact.status === "parsed" && fact.value !== null && fact.value.trim() !== "" && Number.isFinite(Number(fact.value)));

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const result = [], lower = text.toLocaleLowerCase(), needle = query.toLocaleLowerCase();
  let cursor = 0, position = lower.indexOf(needle);
  while (position !== -1) {
    result.push(text.slice(cursor, position), <mark key={position}>{text.slice(position, position + query.length)}</mark>);
    cursor = position + query.length;
    position = lower.indexOf(needle, cursor);
  }
  result.push(text.slice(cursor));
  return <>{result}</>;
}

/** Never split a merged heading from the rows that belong to it. */
function headingRowCount(table: StatementTable) {
  const firstValue = table.rows.findIndex(row => row.cells.some(hasNumericFact));
  let explicit = 0;
  for (const row of table.rows) { if (!row.cells.length || row.cells.some(cell => !cell.header)) break; explicit++; }
  const count = firstValue > 0 && firstValue <= 6 ? firstValue : explicit;
  return table.rows.slice(0, count).some((row, index) => row.cells.some(cell => index + cell.rowSpan > count)) ? 0 : count;
}

export function FinancialStatementsInspector({ ticker, documents, onUnauthorized, onRequestUpdate }: {
  ticker: string; documents: DisclosureAuditSummary[]; onUnauthorized: () => void; onRequestUpdate?: () => void;
}) {
  const filings = useMemo(() => documents.filter(document => /^(?:10-[QK]|20-F)(?:\/A)?$/.test(document.source.form)
    || (/^6-K(?:\/A)?$/.test(document.source.form) && document.statements?.status === "extracted" && document.statements.tables > 0))
    .sort((a, b) => b.source.reportDate.localeCompare(a.source.reportDate) || b.source.filedAt.localeCompare(a.source.filedAt)), [documents]);
  const [selected, setSelected] = useState("");
  const [resource, setResource] = useState<{ key: string; data: FinancialStatements } | null>(null);
  const [tableId, setTableId] = useState("");
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [focusedRow, setFocusedRow] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [dense, setDense] = useState(false);
  const unauthorized = useRef(onUnauthorized);
  const rememberedTable = useRef<{ key: string; id: string }>({ key: "", id: "" });
  const categoryChoices = useRef<Partial<Record<StatementCategory, string>>>({});
  const grid = useRef<HTMLDivElement>(null), expandedGrid = useRef<HTMLDivElement>(null), dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const doc = filings.find(document => document.documentId === selected)
    ?? filings.find(document => document.statements?.status === "extracted" && document.statements.tables > 0)
    ?? filings[0];
  const documentId = doc?.documentId;
  const documentKey = `${ticker}:${documentId ?? ""}`;
  const revision = doc ? `${doc.archivedAt}:${doc.contentSha256}:${doc.statements?.version ?? ""}:${doc.statements?.status ?? ""}` : "";
  const data = resource?.key === documentKey ? resource.data : null;
  const table = data?.tables.find(candidate => candidate.id === tableId);
  const category = table ? classifyStatementCategory(table.section) : undefined;
  const categories = categoryOrder.filter(kind => data?.tables.some(candidate => classifyStatementCategory(candidate.section) === kind));
  const categoryTables = data?.tables.filter(candidate => classifyStatementCategory(candidate.section) === category) ?? [];
  const search = query.trim();
  const matches = useMemo(() => table?.rows.flatMap((row, index) => row.cells.filter(cell => search && `${cell.text} ${translateStatementLabel(cell.text)}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(cell => cellKey(index, cell))) ?? [], [table, search]);
  const activeMatch = matches.length ? ((matchIndex % matches.length) + matches.length) % matches.length : 0;
  const activeCell = matches[activeMatch];
  const columns = useMemo(() => table ? statementColumnLayout(table) : [], [table]);
  const unitCaption = table ? statementUnitCaption(table) : null;
  const headerRows = table ? headingRowCount(table) : 0;

  useEffect(() => { unauthorized.current = onUnauthorized; }, [onUnauthorized]);
  useEffect(() => {
    if (!documentId) return;
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(false); } });
    void adminApi<FinancialStatements>(`financials/companies/${ticker}/documents/${documentId}/statements`, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      const remembered = rememberedTable.current;
      const preserved = remembered.key === documentKey && result.tables.find(candidate => candidate.id === remembered.id);
      const preferred = preserved || categoryOrder.flatMap(kind => result.tables.filter(candidate => classifyStatementCategory(candidate.section) === kind))[0];
      if (remembered.key !== documentKey) { categoryChoices.current = {}; setQuery(""); setMatchIndex(0); setFocusedRow(null); }
      rememberedTable.current = { key: documentKey, id: preferred?.id ?? "" };
      setTableId(preferred?.id ?? "");
      setResource({ key: documentKey, data: result });
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof AdminApiError && failure.status === 401) unauthorized.current();
      else setError(true);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [ticker, documentId, documentKey, revision, retry]);

  useEffect(() => {
    const modal = dialog.current;
    if (expanded && modal && !modal.open) modal.showModal();
    else if (!expanded && modal?.open) modal.close();
  }, [expanded]);
  useEffect(() => {
    if (!activeCell) return;
    const frame = requestAnimationFrame(() => {
      const container = expanded ? expandedGrid.current : grid.current;
      container?.querySelector<HTMLElement>(`[data-search-cell="${activeCell}"]`)?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeCell, expanded]);

  function chooseTable(value: string) {
    const next = data?.tables.find(candidate => candidate.id === value);
    if (!next) return;
    rememberedTable.current = { key: documentKey, id: value };
    categoryChoices.current[classifyStatementCategory(next.section)] = value;
    setTableId(value); setMatchIndex(0); setFocusedRow(null);
  }
  function chooseCategory(value: StatementCategory) {
    const options = data?.tables.filter(candidate => classifyStatementCategory(candidate.section) === value) ?? [];
    chooseTable(options.find(candidate => candidate.id === categoryChoices.current[value])?.id ?? options[0]?.id ?? "");
  }
  function moveMatch(direction: number) { if (matches.length) setMatchIndex(activeMatch + direction); }

  function renderRows(start: number, end: number) {
    return table!.rows.slice(start, end).map((row, offset) => {
      const rowIndex = start + offset;
      const label = row.cells.find(cell => columns[cell.column]?.kind === "label" && cell.text)?.text ?? "";
      const total = /^(?:total\b|net (?:income|loss|cash)|operating (?:income|loss)|income before)/i.test(label.trim());
      const foldedSigns = new Set<number>(), parenthesized = new Set<number>();
      const openingSign = new Set<number>(), closingSign = new Set<number>();
      // The filing sometimes puts each parenthesis in its own cell. Keep those cells and
      // spans, but place the visible glyphs next to their amount so columns cannot split them.
      for (let index = 0; index < row.cells.length - 2; index++) {
        const [open, amount, close] = row.cells.slice(index, index + 3);
        if (open.text.trim() === "(" && close.text.trim() === ")" && /^[+−-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)$/.test(amount.text.trim())
          && [open, amount, close].every(cell => cell.colSpan === 1 && cell.rowSpan === 1)
          && amount.column === open.column + 1 && close.column === amount.column + 1) {
          foldedSigns.add(index); foldedSigns.add(index + 2); parenthesized.add(index + 1);
        }
      }
      for (let index = 0; index < row.cells.length - 1; index++) {
        const [first, second] = row.cells.slice(index, index + 2);
        if (first.colSpan !== 1 || first.rowSpan !== 1 || second.colSpan !== 1 || second.rowSpan !== 1 || second.column !== first.column + 1) continue;
        if (/^\([+−-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)$/.test(first.text.trim()) && second.text.trim() === ")") {
          closingSign.add(index); foldedSigns.add(index + 1);
        } else if (first.text.trim() === "(" && /^[+−-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)\)$/.test(second.text.trim())) {
          openingSign.add(index + 1); foldedSigns.add(index);
        }
      }
      return <TableRow key={rowIndex} data-state={focusedRow === rowIndex ? "selected" : undefined} className={total ? "font-semibold" : undefined} data-total={total} onClick={() => setFocusedRow(previous => previous === rowIndex ? null : rowIndex)}>
        {row.cells.map((cell, index) => {
          const Tag = cell.header ? TableHead : TableCell;
          const key = cellKey(rowIndex, cell), kind = columns[cell.column]?.kind;
          const translated = kind === "label" ? translateStatementLabel(cell.text) : cell.text;
          const showOriginalMatch = search && translated !== cell.text && cell.text.toLocaleLowerCase().includes(search.toLocaleLowerCase()) && !translated.toLocaleLowerCase().includes(search.toLocaleLowerCase());
          return <Tag className={kind === "label" ? "sticky left-0 z-10 min-w-44 max-w-96 whitespace-normal bg-background font-medium" : "min-w-0"} key={index} colSpan={cell.colSpan} rowSpan={cell.rowSpan} data-column-kind={kind} data-numeric={hasNumericFact(cell)} data-empty={!cell.text} data-search-cell={key} data-active-match={activeCell === key} data-folded-sign={foldedSigns.has(index)} title={translated !== cell.text ? cell.text : undefined}>
            <span aria-hidden={foldedSigns.has(index) || undefined}>{(parenthesized.has(index) || openingSign.has(index)) && "("}<HighlightedText text={translated || "\u00a0"} query={search} />{(parenthesized.has(index) || closingSign.has(index)) && ")"}</span>
            {showOriginalMatch && <small className="fs-original-match"><HighlightedText text={cell.text} query={search} /></small>}
          </Tag>;
        })}
      </TableRow>;
    });
  }

  function reader(isExpanded: boolean) {
    if (!table || !category) return null;
    const originalTitle = table.section.trim();
    const title = translateStatementLabel(originalTitle) || STATEMENT_CATEGORY_LABELS[category];
    const headingId = `${titleId}-${isExpanded ? "expanded" : "inline"}`;
    return <div className="fs-reader data-[density=compact]:[&_td]:py-1 data-[density=compact]:[&_th]:h-auto data-[density=compact]:[&_th]:py-1 data-[density=compact]:[&_td]:text-xs data-[density=compact]:[&_th]:text-xs" data-density={dense ? "compact" : "comfortable"}>
      <div className="fs-reader-heading">
        <div className="fs-heading-copy"><h3 id={headingId} lang={title === originalTitle ? "en" : undefined}>{title}</h3>{originalTitle && title !== originalTitle && <p className="fs-original-title" lang="en">{originalTitle}</p>}</div>
        <div className="fs-reader-tools">
          <label className="fs-search"><Search size={18} strokeWidth={1.5} aria-hidden="true" /><input aria-label="搜索表内项目" placeholder="搜索项目" value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0); }} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1); } }} />{query && <button type="button" aria-label="清除搜索" onClick={() => { setQuery(""); setMatchIndex(0); }}><X size={18} strokeWidth={1.5} /></button>}</label>
          {search && <span className="fs-match-count" role="status">{matches.length ? `${activeMatch + 1} / ${matches.length}` : "无匹配"}</span>}
          {search && <div className="fs-search-navigation"><button type="button" className="fs-icon-button" aria-label="上一项" disabled={!matches.length} onClick={() => moveMatch(-1)}><ArrowUp size={18} strokeWidth={1.5} /></button><button type="button" className="fs-icon-button" aria-label="下一项" disabled={!matches.length} onClick={() => moveMatch(1)}><ArrowDown size={18} strokeWidth={1.5} /></button></div>}
          {isExpanded ? <button type="button" className="fs-button" onClick={() => setExpanded(false)}><X size={18} strokeWidth={1.5} />收起</button> : <button type="button" className="fs-button" onClick={() => setExpanded(true)}><Maximize2 size={18} strokeWidth={1.5} />展开</button>}
        </div>
      </div>
      <div className="fs-table-options">{unitCaption && <span>{unitCaption}</span>}<button type="button" className="fs-density" aria-pressed={dense} onClick={() => setDense(value => !value)}>紧凑</button></div>
      <div className="min-w-0 [&_[data-slot=table-container]]:max-h-[min(680px,70vh)]" ref={isExpanded ? expandedGrid : grid} tabIndex={0} role="region" aria-labelledby={headingId}>
        <Table className="min-w-[38rem] tabular-nums [&_td[data-numeric=true]]:text-right [&_td[data-column-kind=decoration]]:px-1 [&_[data-folded-sign=true]>span]:invisible [&_[data-active-match=true]]:bg-accent [&_[data-active-match=true]]:outline [&_[data-active-match=true]]:outline-primary" aria-labelledby={headingId}>
          <colgroup>{columns.map(column => <col key={column.index} className={column.kind === "decoration" ? "w-4" : column.kind === "empty" ? "w-1" : undefined} />)}</colgroup>
          {headerRows > 0 && <TableHeader className="sticky top-0 z-20 bg-background">{renderRows(0, headerRows)}</TableHeader>}
          <TableBody>{renderRows(headerRows, table.rows.length)}</TableBody>
        </Table>
      </div>
      {table.precedingText && <div className="fs-reader-footer"><details className="fs-notes"><summary>报表说明<ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" /></summary><p>{table.precedingText}</p></details></div>}
    </div>;
  }

  return <section className="fs-workspace" aria-label="财务报表">
    {!!filings.length && <div className="fs-report-control"><label htmlFor={`${titleId}-report`}>财报期间</label><Select value={documentId ?? ""} onValueChange={setSelected}><SelectTrigger id={`${titleId}-report`} aria-label="财报期间" className="w-56 max-w-full"><SelectValue /></SelectTrigger><SelectContent>{filings.map(filing => <SelectItem key={filing.documentId} value={filing.documentId}>{filing.source.reportDate} · {formLabel(filing.source.form)}</SelectItem>)}</SelectContent></Select>{loading && data && <span className="fs-refreshing" role="status"><LoaderCircle size={18} strokeWidth={1.5} className="fs-spin" />更新中</span>}</div>}
    {loading && documentId && !data ? <div className="fs-empty" role="status"><LoaderCircle className="fs-spin" size={18} strokeWidth={1.5} /><h3>加载中</h3></div> : !filings.length ? <div className="fs-empty"><FileText size={18} strokeWidth={1.5} /><h3>无报表</h3>{onRequestUpdate && <button type="button" className="fs-button fs-primary" onClick={onRequestUpdate}>获取财报数据</button>}</div> : !error && data && !table ? <div className="fs-empty"><FileText size={18} strokeWidth={1.5} /><h3>本期无报表</h3><button type="button" className="fs-button" onClick={onRequestUpdate ?? (() => setRetry(value => value + 1))}>{onRequestUpdate ? "更新数据" : "重新读取"}</button></div> : null}
    {error && documentId && <div className="fs-error" role="alert"><span>{data ? "刷新失败" : "加载失败"}</span><button type="button" className="fs-button" onClick={() => setRetry(value => value + 1)}>重新读取</button></div>}
    {table && <><nav className="fs-tabs" aria-label="报表类别">{categories.map(kind => <button type="button" key={kind} aria-pressed={kind === category} onClick={() => chooseCategory(kind)}>{STATEMENT_CATEGORY_LABELS[kind]}</button>)}</nav>
      {categoryTables.length > 1 && <div className="fs-table-picker"><label htmlFor={`${titleId}-table`}>{category && STATEMENT_CATEGORY_LABELS[category]}</label><Select value={tableId} onValueChange={chooseTable}><SelectTrigger id={`${titleId}-table`} aria-label="报表" className="w-72 max-w-full"><SelectValue /></SelectTrigger><SelectContent>{categoryTables.map((candidate, index) => <SelectItem key={candidate.id} value={candidate.id}>{translateStatementLabel(candidate.section)}{categoryTables.filter(other => other.section === candidate.section).length > 1 ? ` · 表 ${index + 1}` : ""}</SelectItem>)}</SelectContent></Select></div>}
      {reader(false)}</>}
    <dialog ref={dialog} className="fs-expanded" aria-labelledby={`${titleId}-expanded`} onCancel={() => setExpanded(false)} onClose={() => setExpanded(false)}>{expanded && reader(true)}</dialog>
  </section>;
}
