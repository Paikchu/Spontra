import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SidebarRight as PanelRight, Xmark as X } from "reicon-react";
import type { MaterialSnapshot } from "@/src/foundation/filing-material/contract";
import { ExportTools } from "./filing-export";
import { adminApi, adminText, AdminApiError } from "./admin-api";
import { safeHttps } from "./admin-utils";
import { MarkdownInspector, indexMarkdown } from "./filing-source";

const tabs = {
  agent: "SEC 原文切片", markdown: "导出预览", tables: "数据表格", blocks: "内容块", duplicates: "去重记录", coverage: "覆盖率",
};
export type InspectionTab = keyof typeof tabs;
const tabKeys = Object.keys(tabs) as InspectionTab[];
type Props = {
  snapshot: MaterialSnapshot;
  source?: string;
  tab: InspectionTab;
  setTab: (tab: InspectionTab) => void;
  onError: (error: unknown) => void;
};

type Slice = { kind: "text"|"table"|"image"; title:string; filename:string; content:string; refs:string[] };
const sliceLabel = {text:"正文",table:"表格",image:"图片"};
function AgentPages({slices, position, select}: {slices?: Slice[]; position:number; select:(index:number)=>void}) {
  if(!slices) return <p className="l1-pane" role="status">正在读取原文切片…</p>;
  const item=slices[position];
  if(!item)return <p className="l1-pane">该文件没有可读的原文切片。</p>;
  return <>
    <div className="l1-tools">
      <button aria-label="上一片" disabled={position===0} onClick={()=>select(position-1)}><ChevronLeft size={15}/></button>
      <span aria-live="polite">{position+1} / {slices.length}</span>
      <button aria-label="下一片" disabled={position+1>=slices.length} onClick={()=>select(position+1)}><ChevronRight size={15}/></button>
      <ExportTools text={item.content} name={item.filename+"-"+(position+1)+".txt"}/>
    </div>
    <div className="l1-pane" key={position}>
      <h2>{item.title || item.filename}</h2>
      <p>{sliceLabel[item.kind]} · {item.refs.length} 个原文引用 · {item.filename}</p>
      <pre>{item.content}</pre>
    </div>
  </>;
}

type Navigation = { openText: (id: string) => void; openBlock: (id: string) => void; openTable: (id: string) => void };
function Tables({ snapshot, initial, openText, openBlock }: Pick<Props,"snapshot"> & Pick<Navigation,"openText" | "openBlock"> & { initial?: string }) {
  const [query, setQuery] = useState("");
  const [id, setId] = useState(initial);
  const [mode, setMode] = useState("数值");
  const matches = useMemo(() => {
    const terms = query.toLowerCase().trim().split(/\s+/);
    return snapshot.tables.filter(t => {
      const value = [t.title, t.description, t.filename, t.tableId].join(" ").toLowerCase();
      return terms.every(term => value.includes(term));
    });
  }, [query, snapshot]);
  const entry = matches.find(t => t.tableId === id) ?? matches[0];
  const table = entry?.table;
  const csv = mode === "CSV";
  const files = useMemo(() => new Map(snapshot.documents.map(d => [d.id, d])), [snapshot]);
  return <>
    <div className="l1-tools">
      <input type="search" placeholder="筛选表名或关键字" aria-label="筛选表格名称" value={query} onChange={e => setQuery(e.target.value)}/>
      <select aria-label="选择表格" value={entry?.tableId ?? ""} onChange={e => setId(e.target.value)}>
        {matches.map(t => <option key={t.tableId} value={t.tableId}>{t.title} · {files.get(t.documentId)?.type} · {t.tableId.slice(-6)}</option>)}
      </select>
      {["数值", "CSV", "JSON"].map(label => <button key={label} aria-pressed={mode === label} onClick={() => setMode(label)}>{label}</button>)}
      {entry && mode !== "数值" && <ExportTools text={csv ? entry.csv : JSON.stringify(table, null, 2)} name={csv ? entry.filename : entry.tableId + ".json"}/>}
    </div>
    <div key={entry?.tableId} className="l1-pane">
      {entry && table ? <>
        <h2>{entry.title}</h2>
        <p>{files.get(entry.documentId)?.filename} · {files.get(entry.documentId)?.type} · {table.rows.length} 行 × {table.columns.length + 1} 列（含项目列）</p>
        <div className="l1-links">
          <button onClick={() => openText(entry.tableId)}>定位导出预览</button>
          <button onClick={() => openBlock(entry.tableId)}>内容块 JSON</button>
          {mode === "数值" && <><span>CSV</span><ExportTools text={entry.csv} name={entry.filename}/></>}
        </div>
        {table.unit ? <p>单位　{table.unit}</p> : <p className="l1-warning">单位字段为空　unit: null　请结合原文核对。</p>}
        {mode === "数值" ? <div className="l1-grid" tabIndex={0} role="region" aria-label="解析结果">
          <table><thead><tr><th>{table.rowHeader ?? "Item"}</th>{table.columns.map((label, i) => <th key={i}>{label}</th>)}</tr></thead>
            <tbody>{table.rows.map((row, i) => <tr key={i}><th scope="row">{[...row.path, row.label].join(" › ")}</th>
              {row.cells.map((cell, j) => <td key={j} title={cell.text}>{cell.value ?? cell.text}</td>)}</tr>)}</tbody>
          </table>
        </div> : <pre>{csv ? entry.csv : JSON.stringify(table, null, 2)}</pre>}
        <p>{entry.description}</p><code>{entry.tableId}</code>
      </> : "未找到匹配的表格"}
    </div>
  </>;
}

function Coverage({ snapshot, inspect }: Pick<Props,"snapshot"> & { inspect: (id: string) => void }) {
  const { coverage } = snapshot;
  const ratio = (a: number, b: number) => b ? `${a.toLocaleString()} / ${b.toLocaleString()}` : "—";
  return <>
    <div className="l1-tools">覆盖记录 <ExportTools text={JSON.stringify(coverage, null, 2)} name="coverage.json"/></div>
    <div className="l1-pane">
      <h2>逐文件覆盖检查 · {coverage.documents.length} 份文件</h2>
      <p>保留量 / 源文件识别量。点击文件名查看来源与校验记录。</p>
      {coverage.issues.map(issue => <p key={issue} role="alert">{issue}</p>)}
      <div className="l1-grid" tabIndex={0} role="region" aria-label="覆盖明细">
        <table><thead><tr><th>文件</th><th>文本字符</th><th>表格</th><th>图片</th><th>HTML 文本节点</th><th>异常</th></tr></thead>
          <tbody>{coverage.documents.map(d => <tr key={d.documentId}>
            <th scope="row"><button onClick={() => inspect(d.documentId)}>{d.filename}</button></th>
            <td>{ratio(d.retainedTextChars, d.sourceTextChars)}</td><td>{ratio(d.retainedTables, d.sourceTables)}</td>
            <td>{ratio(d.retainedImages, d.sourceImages)}</td>
            <td>{d.htmlBaseline ? ratio(d.htmlBaseline.mappedLeaves, d.htmlBaseline.textLeaves) : "—"}</td>
            <td>{d.issues.length}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p>CSV 校验逐格比对结构化结果与导出值，金额单位和表头归属需另行核对。</p>
    </div>
  </>;
}
type Filter = { id?: string; documentId?: string };
function Blocks({ snapshot, initial, duplicates, openText, openTable, openBlock, openDuplicate }:
  Pick<Props,"snapshot"> & Navigation & { initial: Filter; duplicates: boolean; openDuplicate: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [file, setFile] = useState(initial.documentId ?? "");
  const [kind, setKind] = useState("");
  const [id, setId] = useState(initial.id);
  const list = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(snapshot.blocks.map(b => [b.id, b])), [snapshot]);
  const targets = useMemo(() => new Map(snapshot.coverage.duplicates.map(d => [d.blockId, d.target])), [snapshot]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.blocks.filter(b => (!duplicates || targets.has(b.id)) && (!file || file === b.documentId) && (!kind || kind === b.kind)
      && (!q || [b.title, b.id, targets.get(b.id), b.text, b.filename].some(x => x?.toLowerCase().includes(q))));
  }, [snapshot, duplicates, targets, file, kind, query]);
  const block = matches.find(b => b.id === id) ?? matches[0];
  const target = block && byId.get(targets.get(block.id) ?? "");
  const text = JSON.stringify(duplicates ? { duplicate: block, retained: target } : block, null, 2);
  useEffect(() => { list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [block]);
  return <>
    <div className="l1-tools">
      <input type="search" placeholder="搜索内容或 ID" aria-label="搜索内容或 ID" value={query} onChange={e => setQuery(e.target.value)}/>
      <select aria-label="筛选来源" value={file} onChange={e => setFile(e.target.value)}>
        <option value="">全部文件</option>
        {snapshot.documents.map(d => <option key={d.id} value={d.id}>{d.container ? "ZIP / " : ""}{d.filename}</option>)}
      </select>
      <select aria-label="内容类型" value={kind} onChange={e => setKind(e.target.value)}>
        <option value="">全部类型</option><option value="paragraph">段落</option><option value="table">表格</option><option value="image">图片</option><option value="code">代码</option>
      </select>
      <span>{matches.length}</span>
      {block && <ExportTools text={text} name={block.id + ".json"}/>}
    </div>
    <div className="l1-split">
      <div ref={list} className="l1-options">
        {matches.map(b => <button key={b.id} aria-pressed={b === block} onClick={() => setId(b.id)}>
          {b.title}<small>{b.kind} · {targets.has(b.id) ? "重复" : b.range ? "保留" : "排除"} · {b.id.slice(-8)}</small>
        </button>)}
      </div>
      {block ? <div className="l1-pane" key={block.id}>
        <h2>{duplicates ? "重复块与保留块" : block.title}</h2>
        <p>{block.filename} · {block.kind} · {block.storage}</p>
        {duplicates && target && <div className="l1-compare">{[block, target].map(b => <div key={b.id}>
          <strong>{b === block ? "重复" : "保留"} · {snapshot.documents.find(d => d.id === b.documentId)?.type}</strong>
          <p>{b.filename}</p><button onClick={() => openBlock(b.id)}>{b.id}</button>
        </div>)}</div>}
        <div className="l1-links">
          {(target ?? block).range && <button onClick={() => openText(block.id)}>定位导出预览</button>}
          {block.tableId && <button onClick={() => openTable(block.tableId!)}>查看表格</button>}
          {!duplicates && target && <button onClick={() => openDuplicate(block.id)}>查看去重记录</button>}
        </div>
        <pre>{text}</pre>
      </div> : <p>没有匹配的记录</p>}
    </div>
  </>;
}

export function FilingInspector({ snapshot, source, tab, setTab, onError }: Props) {
  const { ticker, accession, version } = snapshot.ref;
  const path = `library/materials/${ticker}/${accession}/markdown?version=${encodeURIComponent(version)}`;
  const [text, setText] = useState<string>();
  const [slices, setSlices] = useState<Slice[]>();
  const [sliceError, setSliceError] = useState("");
  const [position, setPosition] = useState(0);
  useEffect(()=>{
    if(tab!=="agent" || slices || sliceError) return;
    const controller=new AbortController();
    void adminApi<{slices:Slice[]}>("library/materials/"+ticker+"/"+accession+"/slices?version="+encodeURIComponent(version),
      {signal:controller.signal}).then(data=>{
        if(controller.signal.aborted) return;
        setSlices(data.slices);
        if(source)setPosition(Math.max(0,data.slices.findIndex(item=>item.refs.includes(source))));
      }).catch(e=>{
        if(controller.signal.aborted) return;
        if(e instanceof AdminApiError && (e.status===401 || e.status===403)) onError(e);
        setSliceError(e instanceof AdminApiError && e.status===409 ? "材料版本已更新，请刷新页面。" : "原文切片加载失败。");
      });
    return ()=>controller.abort();
  },[ticker,accession,version,tab,slices,source,onError,sliceError]);
  const [location, setLocation] = useState({ anchor: source });
  const [table, setTable] = useState(source);
  const [filter, setFilter] = useState<Filter & { tab?: InspectionTab }>({});
  const [section, setSection] = useState("");
  const [rail, setRail] = useState<boolean | null>(null);
  const [files, setFiles] = useState(false);
  const [search, setSearch] = useState("");
  const [docId, setDocId] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const doc = snapshot.documents.find(d => d.id === docId);
  const index = useMemo(() => text === undefined ? null : indexMarkdown(text), [text]);
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const b of snapshot.blocks) result.set(b.documentId, (result.get(b.documentId) ?? 0) + 1);
    return result;
  }, [snapshot]);
  useEffect(() => {
    if(tab!=="markdown" || text!==undefined) return;
    const c = new AbortController();
    void adminText(path + "&view=file", c.signal).then(value => {
      if (!c.signal.aborted) setText(value);
    }).catch(e => { if (!c.signal.aborted) onError(e); });
    return () => c.abort();
  }, [path, onError,tab,text]);

  function canonical(id: string) {
    return snapshot.coverage.duplicates.find(d => d.blockId === id)?.target ?? id;
  }
  function closeOverlay() {
    dialog.current?.close();
    if (window.matchMedia("(max-width: 1350px)").matches) setRail(null);
  }
  function openText(id: string) {
    closeOverlay();
    setLocation({ anchor: canonical(id) });
    setTab("markdown");
  }
  function showBlocks(next: Filter, target: InspectionTab = "blocks") {
    closeOverlay();
    setFilter({ ...next, tab: target });
    setTab(target);
  }
  function inspect(id: string) {
    setDocId(id);
    dialog.current?.showModal();
  }
  function openTable(id: string) {
    closeOverlay();
    setTable(id);
    setTab("tables");
  }
  const navigation = { openText, openTable, openBlock: (id: string) => showBlocks({ id }) };
  const query = search.trim().toLowerCase();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const list = panel.current?.querySelector(".l1-options");
    const active = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !active || !list.clientHeight) return;
    const bounds = list.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) list.scrollTop += rect.top - bounds.top - 30;
  }, [section, files, rail, tab, position, slices]);
  const primary = snapshot.blocks.find(b => b.range && b.filename === snapshot.filing.primaryDocument && b.kind !== "code");
  const anchor = location.anchor ? canonical(location.anchor) : primary?.id;
  return <div className="l1-inspector" data-rail={rail ?? "auto"} data-tab={tab}>
    <nav className="l1-tabs" aria-label="SEC 文件内容">
      {tabKeys.map(key => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{tabs[key]}</button>)}
    </nav>
    <select className="l1-picker" aria-label="选择验收视图" value={tab} onChange={e => setTab(tabKeys[e.target.selectedIndex]!)}>
      {tabKeys.map(key => <option key={key} value={key}>{tabs[key]}</option>)}
    </select>
    <button className="l1-rail-toggle" title="目录与源文件" aria-label="目录与源文件" onClick={() => setRail(!panel.current?.offsetWidth)}><PanelRight size={16}/><span>目录</span></button>
    {index && <div className="l1-reader" hidden={tab !== "markdown"}>
      <MarkdownInspector index={index} onSection={setSection} anchor={anchor} location={location} openBlock={navigation.openBlock} openText={openText}/>
    </div>}
    {tab === "markdown" && !index && <p className="l1-pane" role="status">正在读取 Markdown…</p>}
    {tab === "tables" && <Tables snapshot={snapshot} initial={table} {...navigation}/>}
    {(tab === "blocks" || tab === "duplicates") && <Blocks key={[tab, filter.id, filter.documentId].join(":")} snapshot={snapshot} initial={filter.tab === tab ? filter : {}}
      duplicates={tab === "duplicates"} openDuplicate={id => showBlocks({ id }, "duplicates")} {...navigation}/>}
    {tab === "coverage" && <Coverage snapshot={snapshot} inspect={inspect}/>}
    {tab === "agent" && (sliceError
      ? <div className="l1-pane" role="alert">{sliceError} <button onClick={() => setSliceError("")}>重新读取</button></div>
      : <AgentPages slices={slices} position={position} select={setPosition}/>)}
    {rail && <button className="l1-backdrop" aria-label="关闭目录" onClick={() => setRail(false)}/>}
    <aside ref={panel} className="l1-rail">
      <div className="l1-row">
        <button aria-pressed={!files} onClick={() => { setFiles(false); setSearch(""); }}>原文目录</button>
        <button aria-pressed={files} onClick={() => { setFiles(true); setSearch(""); }}>源文件</button>
        <button className="l1-end" aria-label="收起目录" onClick={() => setRail(false)}><X size={15}/></button>
      </div>
      <input type="search" aria-label="查找目录或文件" placeholder={files ? "搜索文件名或类型" : "查找目录"} value={search} onChange={e => setSearch(e.target.value)}/>
      <div className="l1-options">
        {files ? snapshot.documents.filter(d => (d.filename + " " + d.type).toLowerCase().includes(query)).map(d =>
          <button key={d.id} onClick={() => inspect(d.id)}>{d.filename}<small>{d.container ? "ZIP / " : ""}{d.type} · {(d.bytes / 1024).toFixed(1)} KB · {counts.get(d.id) ?? 0} 块</small></button>)
          : tab==="agent" ? slices?.map((s,i)=>({s,i})).filter(({s})=>[s.title,s.filename,...s.refs,s.content].join(" ").toLowerCase().includes(query)).map(({s,i})=>
            <button key={i} aria-pressed={position===i} onClick={()=>{setPosition(i);closeOverlay()}}>{i+1} · {s.title||s.filename}<small>{sliceLabel[s.kind]} · {s.filename}</small></button>)
          : (index?.outline ?? snapshot.toc.map(row=>({id:row.anchor,title:row.title,section:true,count:1}))).filter(o => o.title.toLowerCase().includes(query)).map(o =>
            <button key={o.id} className={o.section ? "l1-section" : ""} aria-pressed={section === o.id} onClick={() => openText(o.id)}>{o.title}{o.count > 1 && ` × ${o.count}`}</button>)}
      </div>
    </aside>
    <dialog className="l1-document" ref={dialog}>
      {doc && <>
        <div className="l1-row"><strong>{doc.type}</strong><button className="l1-end" aria-label="关闭" onClick={() => dialog.current?.close()}><X size={16}/></button></div>
        <h2>{doc.filename}</h2><p>{doc.bytes.toLocaleString()} bytes</p><code>SHA-256　{doc.sha256}</code>
        <div className="l1-links">
          {safeHttps(doc.url) && <a target="_blank" rel="noreferrer" href={safeHttps(doc.url)}>SEC 原件</a>}
          <button onClick={() => showBlocks({ documentId: doc.id })}>内容块 · {counts.get(doc.id) ?? 0}</button>
          {snapshot.blocks.filter(b => b.documentId === doc.id && b.range).slice(0, 1).map(b => <button key={b.id} onClick={() => openText(b.id)}>定位导出预览</button>)}
          {snapshot.tables.filter(t => t.documentId === doc.id).slice(0, 1).map(t => <button key={t.tableId} onClick={() => openTable(t.tableId)}>查看表格</button>)}
        </div>
        <details><summary>覆盖记录 JSON</summary><pre>{JSON.stringify(snapshot.coverage.documents.find(d => d.documentId === doc.id), null, 2)}</pre></details>
      </>}
    </dialog>
  </div>;
}
