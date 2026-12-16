import { safeHttps } from "./admin-utils";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SidebarRight as PanelRight, Xmark as X } from "reicon-react";
import type { MaterialSnapshot } from "@/src/foundation/filing-material/contract";
import { ExportTools } from "./filing-export";
import { adminApi, AdminApiError } from "./admin-api";

const tabs = { agent: "SEC 原文切片", tables: "数据表格" };
export type InspectionTab = keyof typeof tabs;
const tabKeys = Object.keys(tabs) as InspectionTab[];
type Props = {
  snapshot: Pick<MaterialSnapshot, "ref" | "tables" | "documents"> & {facts: (MaterialSnapshot["facts"][number] & { originalUrl?: string })[] };
  source?: string;
  tab: InspectionTab;
  setTab: (tab: InspectionTab) => void;
  onError: (error: unknown) => void;
};

type Slice = { kind: "text" | "table" | "image"; title: string; filename: string; content: string; refs: string[] };
const sliceLabel = { text: "正文", table: "表格", image: "图片" };
function AgentPages({
  slices,
  position,
  select,
}: {
  slices?: Slice[];
  position: number;
  select: (index: number) => void;
}) {
  if (!slices)
    return (
      <p className="l1-pane" role="status">
        正在读取原文切片…
      </p>
    );
  const item = slices[position];
  if (!item) return <p className="l1-pane">该文件没有可读的原文切片。</p>;
  return (
    <>
      <div className="l1-tools">
        <button aria-label="上一片" disabled={position === 0} onClick={() => select(position - 1)}>
          <ChevronLeft size={15} />
        </button>
        <span aria-live="polite">
          {position + 1} / {slices.length}
        </span>
        <button aria-label="下一片" disabled={position + 1 >= slices.length} onClick={() => select(position + 1)}>
          <ChevronRight size={15} />
        </button>
        <ExportTools text={item.content} name={item.filename + "-" + (position + 1) + ".txt"} />
      </div>
      <div className="l1-pane" key={position}>
        <h2>{item.title || item.filename}</h2>
        <p>
          {sliceLabel[item.kind]} · {item.refs.length} 个原文引用 · {item.filename}
        </p>
        <pre>{item.content}</pre>
      </div>
    </>
  );
}

function Tables({
  snapshot,
  initial,
  locate,
}: Pick<Props, "snapshot"> & { initial?: string; locate: (id: string) => void }) {
  const [facts, setFacts] = useState(false);
  const [query, setQuery] = useState("");
  const [id, setId] = useState(initial);
  const [mode, setMode] = useState("数值");
  const matches = useMemo(() => {
    const terms = query.toLowerCase().trim().split(/\s+/);
    return snapshot.tables.filter((t) => {
      const value = [t.title, t.description, t.filename, t.tableId].join(" ").toLowerCase();
      return terms.every((term) => value.includes(term));
    });
  }, [query, snapshot]);
  const entry = matches.find((t) => t.tableId === id) ?? matches[0];
  const table = entry?.table;
  const csv = mode === "CSV";
  const files = useMemo(() => new Map(snapshot.documents.map((d) => [d.id, d])), [snapshot]);
  const rows = useMemo(
    () =>
      facts
        ? snapshot.facts.filter(
            (f) =>
              !query.trim() ||
              [f.label, f.concept, f.factId, f.periodEnd].join(" ").toLowerCase().includes(query.toLowerCase().trim()),
          )
        : [],
    [facts, query, snapshot],
  );
  if (facts)
    return (
      <>
        <div className="l1-tools">
          <input
            type="search"
            placeholder="指标、日期或编号"
            aria-label="筛选财务事实"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            onClick={() => {
              setFacts(false);
              setQuery("");
            }}
          >
            返回表格
          </button>
        </div>
        <div className="l1-pane">
          <h2>财务事实 · {rows.length}</h2>
          <div className="l1-grid">
            <table>
              <thead>
                <tr>
                  <th>指标</th>
                  <th>期末日</th>
                  <th>期间（月）</th>
                  <th>数值</th>
                  <th>单位</th>
                  <th>来源编号</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f, i) => (
                  <tr key={i}>
                    <th scope="row">{f.label}</th>
                    <td>{f.periodEnd ?? "—"}</td>
                    <td>{f.periodMonths ?? "—"}</td>
                    <td>{f.value}</td>
                    <td>{f.unit}</td>
                    <td>
                      {f.originalUrl ? <a href={safeHttps(f.originalUrl) ?? undefined} target="_blank" rel="noreferrer" title={f.factId}>SEC 原件 · XBRL ↗</a>
                        : <button onClick={() => locate(f.passageId)}>{f.factId}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </>
    );
  return (
    <>
      <div className="l1-tools">
        <button
          onClick={() => {
            setFacts(true);
            setQuery("");
          }}
        >
          财务事实
        </button>
        <input
          type="search"
          placeholder="筛选表名或关键字"
          aria-label="筛选表格名称"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select aria-label="选择表格" value={entry?.tableId ?? ""} onChange={(e) => setId(e.target.value)}>
          {matches.map((t) => (
            <option key={t.tableId} value={t.tableId}>
              {t.title} · {files.get(t.documentId)?.type} · {t.tableId.slice(-6)}
            </option>
          ))}
        </select>
        {["数值", "CSV", "JSON"].map((label) => (
          <button key={label} aria-pressed={mode === label} onClick={() => setMode(label)}>
            {label}
          </button>
        ))}
        {entry && mode !== "数值" && (
          <ExportTools
            text={csv ? entry.csv : JSON.stringify(table, null, 2)}
            name={csv ? entry.filename : entry.tableId + ".json"}
          />
        )}
      </div>
      <div key={entry?.tableId} className="l1-pane">
        {entry && table ? (
          <>
            <h2>{entry.title}</h2>
            <p>
              {files.get(entry.documentId)?.filename} · {files.get(entry.documentId)?.type} · {table.rows.length} 行 ×{" "}
              {table.columns.length + 1} 列（含项目列）
            </p>
            <div className="l1-links">
              <button onClick={() => locate(entry.tableId)}>定位原文切片</button>
              {mode === "数值" && (
                <>
                  <span>CSV</span>
                  <ExportTools text={entry.csv} name={entry.filename} />
                </>
              )}
            </div>
            {table.unit ? (
              <p>单位　{table.unit}</p>
            ) : (
              <p className="l1-warning">单位字段为空　unit: null　请结合原文核对。</p>
            )}
            {mode === "数值" ? (
              <div className="l1-grid" tabIndex={0} role="region" aria-label="解析结果">
                <table>
                  <thead>
                    <tr>
                      <th>{table.rowHeader ?? "Item"}</th>
                      {table.columns.map((label, i) => (
                        <th key={i}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, i) => (
                      <tr key={i}>
                        <th scope="row">{[...row.path, row.label].join(" › ")}</th>
                        {row.cells.map((cell, j) => (
                          <td key={j} title={cell.text}>
                            {cell.value ?? cell.text}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <pre>{csv ? entry.csv : JSON.stringify(table, null, 2)}</pre>
            )}
            <p>{entry.description}</p>
            <code>{entry.tableId}</code>
          </>
        ) : (
          "未找到匹配的表格"
        )}
      </div>
    </>
  );
}

export function FilingInspector({ snapshot, source, tab, setTab, onError }: Props) {
  const { ticker, accession, version } = snapshot.ref;
  const [slices, setSlices] = useState<Slice[]>();
  const [sliceError, setSliceError] = useState("");
  const [position, setPosition] = useState(0);
  const [target, setTarget] = useState(source);
  useEffect(() => {
    if (tab !== "agent" || slices || sliceError) return;
    const controller = new AbortController();
    void adminApi<{ slices: Slice[] }>(
      "library/materials/" + ticker + "/" + accession + "/slices?version=" + encodeURIComponent(version),
      { signal: controller.signal },
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setSlices(data.slices);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (e instanceof AdminApiError && (e.status === 401 || e.status === 403)) onError(e);
        setSliceError(
          e instanceof AdminApiError && e.status === 409 ? "材料版本已更新，请刷新页面。" : "原文切片加载失败。",
        );
      });
    return () => controller.abort();
  }, [ticker, accession, version, tab, slices, source, onError, sliceError]);
  const [rail, setRail] = useState<boolean | null>(null);
  const [search, setSearch] = useState("");
  const panel = useRef<HTMLElement>(null);
  const query = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      slices
        ?.map((item, i) => ({ item, i }))
        .filter(
          ({ item }) =>
            !query || [item.title, item.filename, ...item.refs, item.content].join(" ").toLowerCase().includes(query),
        ),
    [slices, query],
  );
  const selected = target ? slices?.findIndex((s) => s.refs.includes(target)) : position;
  function select(i: number) {
    setTarget(undefined);
    setPosition(i);
    if (window.matchMedia("(max-width: 1350px)").matches) setRail(null);
  }
  function locate(id: string) {
    setSearch("");
    setTarget(id);
    setTab("agent");
  }
  useEffect(() => {
    panel.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, tab, rail]);
  return (
    <div className="l1-inspector" data-rail={tab === "tables" ? false : (rail ?? "auto")} data-tab={tab}>
      <nav className="l1-tabs" aria-label="SEC 文件内容">
        {tabKeys.map((key) => (
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {tabs[key]}
          </button>
        ))}
      </nav>
      <select
        className="l1-picker"
        aria-label="选择验收视图"
        value={tab}
        onChange={(e) => setTab(tabKeys[e.target.selectedIndex]!)}
      >
        {tabKeys.map((key) => (
          <option key={key} value={key}>
            {tabs[key]}
          </option>
        ))}
      </select>
      {tab === "tables" ? (
        <Tables snapshot={snapshot} initial={source} locate={locate} />
      ) : (
        <>
          <button
            className="l1-rail-toggle"
            title="切片目录"
            aria-label="切片目录"
            onClick={() => setRail(!panel.current?.offsetWidth)}
          >
            <PanelRight size={16} />
            <span>目录</span>
          </button>
          {sliceError ? (
            <div className="l1-pane" role="alert">
              {sliceError} <button onClick={() => setSliceError("")}>重新读取</button>
            </div>
          ) : selected === -1 ? (
            <div className="l1-pane">
              没有匹配的切片。<button onClick={() => select(0)}>查看第一片</button>
            </div>
          ) : (
            <AgentPages slices={slices} position={selected ?? 0} select={select} />
          )}
          {rail && <button className="l1-backdrop" aria-label="关闭目录" onClick={() => setRail(false)} />}
          <aside ref={panel} className="l1-rail">
            <div className="l1-row">
              <strong>切片目录</strong>
              <button className="l1-end" aria-label="收起目录" onClick={() => setRail(false)}>
                <X size={15} />
              </button>
            </div>
            <input
              type="search"
              aria-label="搜索切片"
              placeholder="查找原文或引用编号"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="l1-options">
              {filtered?.map(({ item, i }) => (
                <button key={i} aria-pressed={selected === i} onClick={() => select(i)}>
                  {i + 1} · {item.title || item.filename}
                  <small>
                    {sliceLabel[item.kind]} · {item.filename}
                  </small>
                </button>
              ))}
              {filtered?.length === 0 && <p>没有匹配的切片。</p>}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
