import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Button } from "@/web/shared/ui/button";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Refresh as LoaderCircle, Xmark as X } from "reicon-react";
import type {
  MaterialBriefResponse,
  MaterialExtractFile,
  MaterialPage,
  MaterialSnapshot,
  MaterialState,
  MaterialTable,
} from "@/src/domains/filing-material/contract";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";
import "./filing-materials.css";

const FilingMarkdown = lazy(async () => ({ default: (await import("./filing-markdown")).FilingMarkdown }));

type Props = { onAuthenticated: () => void; onUnauthorized: () => void; ticker: string; accession: string; layer: "l1" | "l2"; source?: string; onOpenL1: (accession: string, source: string) => void };
type Tab = "brief" | "markdown" | "tables";
type BriefView = "structured" | "markdown" | "json";
type ReportPage = Pick<MaterialPage, "text" | "nextCursor">;
type ReadyMaterial = Extract<MaterialState, { status: "ready" }>;
type TableReadResponse = {
  ref: MaterialSnapshot["ref"];
  table: MaterialTable;
  csv: string;
  sourceId: string;
  rowStart: number;
  rowEnd: number;
  columns: string[];
  nextCursor: string | null;
};

const STATUS_LABEL: Record<MaterialState["status"], string> = {
  ready: "已就绪",
  preparing: "整理中",
  blocked: "已阻塞",
};

const BRIEF_STATUS_LABEL = {
  idle: "未生成",
  running: "抽取中",
  ready: "已就绪",
  failed: "失败",
} as const;

const TOC_GROUP_LABEL = {
  primary: "主文档",
  exhibit: "附件",
  technical: "技术与提交原件",
} as const;

function materialKey(m: MaterialState) {
  return `${m.filing.ticker}:${m.filing.accession}`;
}

function stripStateFiles(m: MaterialState): MaterialState {
  if (m.status === "ready" || !("files" in m) || !m.files) return m;
  const { files: _files, ...rest } = m;
  return rest as MaterialState;
}

function baseSourceId(id: string) {
  return id.replace(/#(?:(?:rows:)?\d+-\d+|cell:\d+:\d+)$/, "");
}

function formatChars(chars: number) {
  return chars >= 1000 ? `${(chars / 1000).toFixed(1)}k 字` : `${chars} 字`;
}

export function FilingMaterials({ onAuthenticated, onUnauthorized, ticker, accession, layer, source, onOpenL1 }: Props) {
  const initialAccession = accession;
  const [materials, setMaterials] = useState<MaterialState[] | null>(null);
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [selection, setSelection] = useState({ ticker, accession });
  const [tab, setTab] = useState<Tab>(layer === "l2" ? "brief" : "markdown");
  const [briefView, setBriefView] = useState<BriefView>("structured");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");

  const [detail, setDetail] = useState<MaterialState | null>(null);
  const [snapshot, setSnapshot] = useState<MaterialSnapshot | null>(null);
  const [briefData, setBriefData] = useState<MaterialBriefResponse | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);

  const [mdPage, setMdPage] = useState<ReportPage | null>(null);
  const [mdLoading, setMdLoading] = useState(false);
  const [activeAnchor, setActiveAnchor] = useState<string>("");
  const materialRequest = useRef<AbortController | null>(null);
  const mdScrollRef = useRef<HTMLDivElement | null>(null);
  const markdownRequest = useRef(0);
  const filingListRef = useRef<HTMLUListElement>(null);
  const [outline, setOutline] = useState<HTMLDivElement | null>(null);

  const [tableQuery, setTableQuery] = useState("");
  const [tablesList, setTablesList] = useState<MaterialTable[]>([]);
  const [tablesCursor, setTablesCursor] = useState<string | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [loadedTable, setLoadedTable] = useState<TableReadResponse | null>(null);
  const [copiedTable, setCopiedTable] = useState<TableReadResponse | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [actionNote, setActionNote] = useState("");

  const callbacks = useRef({ onAuthenticated, onUnauthorized });
  useEffect(() => { callbacks.current = { onAuthenticated, onUnauthorized }; }, [onAuthenticated, onUnauthorized]);
  const visible = usePageActive();

  const fail = useCallback((e: unknown) => {
    if (e instanceof AdminApiError && e.status === 401) callbacks.current.onUnauthorized();
    else setError(e instanceof Error ? e.message : String(e));
  }, []);

  const fetchMaterials = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await adminApi<{ materials: MaterialState[] }>(`library/companies/${encodeURIComponent(ticker)}`, { signal });
      if (signal?.aborted) return;
      const sorted = [...res.materials].sort((a, b) => (b.filing.filedAt || "").localeCompare(a.filing.filedAt || ""));
      setMaterials(sorted);
      setError("");
      callbacks.current.onAuthenticated();
    } catch (e) {
      if (!signal?.aborted) fail(e);
    }
  }, [fail, ticker]);

  useEffect(() => {
    const c = new AbortController();
    void fetchMaterials(c.signal);
    return () => c.abort();
  }, [refresh, fetchMaterials]);

  useOnReturn(() => {
    void fetchMaterials();
  });

  useEffect(() => {
    const onVisible = () => {
      if (visible.current && document.visibilityState === "visible") void fetchMaterials();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fetchMaterials, visible]);

  const hasPreparing = useMemo(() => (materials ?? []).some(m => m.status === "preparing"), [materials]);

  useEffect(() => {
    const intervalMs = hasPreparing ? 3000 : 15000;
    const timer = window.setInterval(() => {
      if (!visible.current || document.visibilityState !== "visible") return;
      void fetchMaterials();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasPreparing, fetchMaterials, visible]);

  const reports = useMemo(() => (materials ?? []).filter(m => m.filing.ticker === ticker && (!blockedOnly || m.status === "blocked")), [ticker, materials, blockedOnly]);
  const company: [string, MaterialState[]] = [ticker, reports];
  const requestedReport = company?.[0] === selection.ticker
    ? reports.find(report => report.filing.accession === selection.accession)
    : undefined;
  const selectedMaterial = requestedReport ?? reports[0] ?? null;
  const selectedTicker = selectedMaterial?.filing.ticker ?? "";
  const selectedAccession = selectedMaterial?.filing.accession ?? "";
  const selectedKey = selectedTicker && selectedAccession ? `${selectedTicker}:${selectedAccession}` : "";

  useEffect(() => {
    const list = filingListRef.current;
    const active = list?.querySelector('[aria-current="true"]');
    if (!list || !active) return;
    const viewport = list.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.top < viewport.top) list.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom;
    if (item.left < viewport.left) list.scrollLeft += item.left - viewport.left;
    else if (item.right > viewport.right) list.scrollLeft += item.right - viewport.right;
  }, [selectedAccession]);

  const loadBrief = useCallback(async (material: ReadyMaterial, signal?: AbortSignal) => {
    const { ticker, accession } = material.filing;
    const params = new URLSearchParams({ version: material.ref.version });
    try {
      const res = await adminApi<MaterialBriefResponse>(`library/materials/${ticker}/${accession}/brief?${params}`, { signal });
      if (!signal?.aborted) setBriefData(res);
    } catch (e) {
      if (!signal?.aborted) fail(e);
    }
  }, [fail]);

  const loadMarkdown = useCallback(async (material: ReadyMaterial, signal: AbortSignal, cursor?: string, anchor?: string, reveal = false) => {
    const { ticker, accession } = material.filing;
    const endpoint = `library/materials/${ticker}/${accession}/markdown`;
    const params = new URLSearchParams({ version: material.ref.version });
    if (cursor) params.set("cursor", cursor);
    if (anchor && !cursor) params.set("anchor", anchor);
    // A slower section or next-page read must not replace a newer navigation.
    const request = ++markdownRequest.current;
    const isCurrent = () => request === markdownRequest.current && !signal.aborted;
    setMdLoading(true);
    try {
      const page = await adminApi<ReportPage>(`${endpoint}?${params}`, { signal });
      if (isCurrent()) {
        setMdPage(previous => ({ text: (cursor ? previous?.text ?? "" : "") + page.text, nextCursor: page.nextCursor }));
        if (!cursor) {
          setActiveAnchor(anchor ?? "");
          mdScrollRef.current?.scrollTo({ top: 0 });
          if (reveal) requestAnimationFrame(() => {
            if (isCurrent()) mdScrollRef.current?.scrollIntoView({ block: "start" });
          });
        }
      }
    } catch (e) {
      if (isCurrent()) fail(e);
    } finally {
      if (isCurrent()) setMdLoading(false);
    }
  }, [fail]);

  const loadTables = useCallback(async (material: ReadyMaterial, name = "", cursor = "", signal?: AbortSignal) => {
    const { ticker, accession } = material.filing;
    const params = new URLSearchParams({ version: material.ref.version });
    if (name.trim()) params.set("name", name.trim());
    if (cursor) params.set("cursor", cursor);
    try {
      const res = await adminApi<{ tables: MaterialTable[]; nextCursor: string | null }>(`library/materials/${ticker}/${accession}/tables?${params}`, { signal });
      if (signal?.aborted) return;
      setTablesList(prev => cursor ? [...prev, ...res.tables] : res.tables);
      setTablesCursor(res.nextCursor);
      if (!cursor) {
        setSelectedTableId(prev => (prev && res.tables.some(t => t.tableId === prev) ? prev : res.tables[0]?.tableId ?? ""));
        if (!res.tables.length) setLoadedTable(null);
      }
    } catch (e) {
      if (!signal?.aborted) fail(e);
    }
  }, [fail]);

  const loadTableDetail = useCallback(async (material: ReadyMaterial, tableId: string, signal: AbortSignal) => {
    const { ticker, accession } = material.filing;
    const version = encodeURIComponent(material.ref.version);
    try {
      const res = await adminApi<TableReadResponse>(`library/materials/${ticker}/${accession}/tables/${encodeURIComponent(tableId)}?version=${version}`, { signal });
      if (!signal.aborted) setLoadedTable(res);
    } catch (e) {
      if (!signal?.aborted) fail(e);
    }
  }, [fail]);

  const readyDetail = detail && materialKey(detail) === selectedKey && detail.status === "ready" ? detail : null;
  const readyKey = readyDetail ? selectedKey : "";
  const readyVersion = readyDetail ? readyDetail.ref.version : "";
  const readyDetailRef = useRef<ReadyMaterial | null>(null);
  readyDetailRef.current = readyDetail;

  const currentStatus = (detail && materialKey(detail) === selectedKey ? detail.status : selectedMaterial?.status) ?? null;

  useEffect(() => {
    if (!selectedKey || !selectedTicker || !selectedAccession) {
      setDetail(null);
      setSnapshot(null);
      setBriefData(null);
      setMdPage(null);
      setTablesList([]);
      setLoadedTable(null);
      return;
    }
    setActionNote("");
    setDetail(null);
    setSnapshot(null);
    setBriefData(null);
    setMdPage(null);
    setMdLoading(false);
    setActiveAnchor("");
    setTablesList([]);
    setTablesCursor(null);
    setSelectedTableId("");
    setTableQuery("");
    setLoadedTable(null);
    const c = new AbortController();
    materialRequest.current = c;

    void adminApi<MaterialState>(`library/materials/${selectedTicker}/${selectedAccession}`, { signal: c.signal })
      .then(d => {
        if (!c.signal.aborted) setDetail(d);
      })
      .catch(e => { if (!c.signal.aborted) fail(e); });

    return () => c.abort();
  }, [selectedKey, selectedTicker, selectedAccession, fail]);

  useEffect(() => {
    if (!selectedKey || !selectedTicker || !selectedAccession || currentStatus !== "preparing") return;
    const controller = new AbortController();
    const pollDetail = () => {
      if (!visible.current || document.visibilityState !== "visible") return;
      void adminApi<MaterialState>(`library/materials/${selectedTicker}/${selectedAccession}`, { signal: controller.signal })
        .then(next => {
          if (controller.signal.aborted) return;
          setDetail(next);
          setMaterials(prev => prev ? prev.map(m => materialKey(m) === selectedKey ? stripStateFiles(next) : m) : prev);
        })
        .catch(() => { /* retry next interval */ });
    };
    const timer = window.setInterval(pollDetail, 2500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [selectedKey, selectedTicker, selectedAccession, currentStatus, visible]);

  useEffect(() => {
    const current = readyDetailRef.current;
    if (!readyKey || !readyVersion || !current) return;
    const c = new AbortController();
    const { ticker, accession } = current.filing;
    const anchor = layer === "l1" && source && accession === initialAccession ? baseSourceId(source) : undefined;
    void adminApi<MaterialSnapshot>(`library/materials/${ticker}/${accession}/index?version=${encodeURIComponent(readyVersion)}`, { signal: c.signal })
      .then(idx => {
        if (c.signal.aborted) return;
        setSnapshot(idx);
        if (anchor && idx.tables.some(t => t.tableId === anchor)) {
          setTab("tables");
          setSelectedTableId(anchor);
        } else if (layer === "l1") void loadMarkdown(current, c.signal, undefined, anchor);
      })
      .catch(e => { if (!c.signal.aborted) fail(e); });
    if (layer === "l2") void loadBrief(current, c.signal);
    else void loadTables(current, "", "", c.signal);
    return () => c.abort();
  }, [readyKey, readyVersion, fail, loadBrief, loadMarkdown, loadTables, layer, source, initialAccession]);

  useEffect(() => {
    if (!detail || detail.status !== "ready" || materialKey(detail) !== selectedKey) return;
    if (briefData?.state.status !== "running") return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadBrief(detail, controller.signal);
    }, 3000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [detail, selectedKey, briefData?.state.status, loadBrief]);

  useEffect(() => {
    const current = readyDetailRef.current;
    if (briefData?.state.status === "ready" && current && readyKey) {
      void loadTables(current, tableQuery, "", materialRequest.current?.signal);
    }
  }, [briefData?.state.status, readyKey, readyVersion, tableQuery, loadTables]);

  useEffect(() => {
    if (!detail || detail.status !== "ready" || materialKey(detail) !== selectedKey || !selectedTableId || tab !== "tables") return;
    const controller = new AbortController();
    void loadTableDetail(detail, selectedTableId, controller.signal);
    return () => controller.abort();
  }, [detail, selectedKey, selectedTableId, tab, loadTableDetail]);

  useEffect(() => {
    if (!selectedTicker || !selectedAccession || !visible.current) return;
    try {
      window.history.replaceState(null, "", `${window.location.pathname}?${new URLSearchParams({ ticker: selectedTicker, accession: selectedAccession, ...(source && selectedAccession === accession ? { source } : {}) })}`);
    } catch { /* ignore */ }
  }, [selectedTicker, selectedAccession, visible, source, accession]);

  async function syncCompany(ticker: string) {
    const upper = ticker.trim().toUpperCase();
    if (!upper) return;
    setActionBusy(true);
    setActionNote("");
    setError("");
    try {
      const res = await adminApi<{ requested: Array<{ accession: string; form: string }> }>(
        `library/companies/${encodeURIComponent(upper)}/sync`,
        { method: "POST" },
      );
      setActionNote(`已触发 ${upper} 财报 L1 拉取与提取（${res.requested.length} 份）。`);
      setSelection({ ticker: upper, accession: res.requested[0]?.accession ?? "" });
      void fetchMaterials();
    } catch (e) {
      fail(e);
    } finally {
      setActionBusy(false);
    }
  }

  async function triggerPrepare(retryFailedSources: boolean) {
    if (!selectedMaterial) return;
    const { ticker, accession } = selectedMaterial.filing;
    const key = materialKey(selectedMaterial);
    setActionBusy(true);
    setActionNote("");
    try {
      const body = retryFailedSources
        ? { retryFailedSources: true, requestId: crypto.randomUUID() }
        : {};
      const next = await adminApi<MaterialState>(`library/materials/${ticker}/${accession}/prepare`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setDetail(next);
      setMaterials(prev => prev ? prev.map(m => materialKey(m) === key ? stripStateFiles(next) : m) : prev);
      setActionNote(retryFailedSources ? "已安排重试失败文件。" : "已安排重新整理材料。");
      void adminApi<MaterialState>(`library/materials/${ticker}/${accession}`).then(d => {
        setDetail(d);
        setMaterials(prev => prev ? prev.map(m => materialKey(m) === key ? stripStateFiles(d) : m) : prev);
      }).catch(() => { /* poll will refresh */ });
      void fetchMaterials();
    } catch (e) {
      fail(e);
    } finally {
      setActionBusy(false);
    }
  }

  async function triggerPilotPrepare() {
    if (!selectedMaterial) return;
    const { ticker, accession } = selectedMaterial.filing;
    const key = materialKey(selectedMaterial);
    setActionBusy(true);
    setActionNote("");
    try {
      await adminApi(`library/materials/${ticker}/${accession}/prepare-pilot`, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), retryFailedSources: false }),
      });
      setActionNote("已安排分批整理。");
      void adminApi<MaterialState>(`library/materials/${ticker}/${accession}`).then(d => {
        setDetail(d);
        setMaterials(prev => prev ? prev.map(m => materialKey(m) === key ? stripStateFiles(d) : m) : prev);
      }).catch(() => { /* poll will refresh */ });
      void fetchMaterials();
    } catch (e) {
      fail(e);
    } finally {
      setActionBusy(false);
    }
  }

  async function triggerBrief(force: boolean) {
    if (!detail || detail.status !== "ready") return;
    const { ticker, accession } = detail.filing;
    setBriefBusy(true);
    setError("");
    try {
      const res = await adminApi<MaterialBriefResponse | { state: MaterialBriefResponse["state"] }>(
        `library/materials/${ticker}/${accession}/brief`,
        { method: "POST", body: JSON.stringify({ version: detail.ref.version, force }) },
      );
      if ("brief" in res) setBriefData(res);
      else setBriefData(prev => ({ state: res.state, brief: force ? null : prev?.brief ?? null, markdown: force ? null : prev?.markdown ?? null }));
    } catch (e) {
      fail(e);
    } finally {
      setBriefBusy(false);
    }
  }

  function downloadBrief(kind: "json" | "md") {
    if (!briefData?.brief || !detail || detail.status !== "ready") return;
    const content = kind === "json" ? JSON.stringify(briefData.brief, null, 2) : (briefData.markdown ?? "");
    const mime = kind === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8";
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${detail.filing.ticker}-${detail.filing.accession}-brief.${kind}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function jumpToSource(sourceId: string) {
    if (!detail || detail.status !== "ready") return;
    if (layer === "l2") { onOpenL1(detail.filing.accession, sourceId); return; }
    const base = baseSourceId(sourceId);
    const isTable = snapshot?.tables.some(t => t.tableId === base) || tablesList.some(t => t.tableId === base);
    if (isTable) {
      setTab("tables");
      setSelectedTableId(base);
      return;
    }
    setTab("markdown");
    const signal = materialRequest.current?.signal;
    if (signal) void loadMarkdown(detail, signal, undefined, base);
  }

  const hasSelectedDetail = detail !== null && materialKey(detail) === selectedKey;
  const currentMaterial = hasSelectedDetail ? detail : selectedMaterial;
  const reportPage = hasSelectedDetail ? mdPage : null;
  const currentSnapshot = hasSelectedDetail ? snapshot : null;
  const tableDetail = hasSelectedDetail && detail.status === "ready"
    && loadedTable?.ref.version === detail.ref.version && loadedTable.table.tableId === selectedTableId
    ? loadedTable : null;
  const copiedCsv = tableDetail !== null && copiedTable === tableDetail;

  const groupedToc = useMemo(() => {
    const items = currentSnapshot?.toc ?? [];
    const groups: Array<{ kind: "primary" | "exhibit" | "technical"; items: typeof items }> = [
      { kind: "primary", items: [] },
      { kind: "exhibit", items: [] },
      { kind: "technical", items: [] },
    ];
    for (const item of items) {
      const kind = item.kind ?? (item.title === "Technical & Submission Originals" ? "technical" : "primary");
      groups.find(g => g.kind === kind)!.items.push(item);
    }
    return groups.filter(g => g.items.length > 0);
  }, [currentSnapshot?.toc]);

  const relatedCatalogEntry = useMemo(() => {
    if (!tableDetail || !briefData?.brief) return null;
    return briefData.brief.tableCatalog.find(entry => entry.tableId === tableDetail.table.tableId) ?? null;
  }, [tableDetail, briefData?.brief]);

  function copyCsv() {
    if (!tableDetail?.csv) return;
    void navigator.clipboard?.writeText(tableDetail.csv).then(() => {
      setCopiedTable(tableDetail);
      setTimeout(() => setCopiedTable(copied => copied === tableDetail ? null : copied), 1500);
    });
  }

  const renderCitations = (ids: string[]) => ids.length ? (
    <span className="fm2-cite-list">
      {ids.map(id => (
        <button key={id} type="button" className="fm2-cite-btn" title={`跳转到 L1 来源 ${id}`} onClick={() => jumpToSource(id)}>
          {id}
        </button>
      ))}
    </span>
  ) : null;

  const renderExtractionTodo = (material: Exclude<MaterialState, { status: "ready" }>, notice?: string) => {
    const files: MaterialExtractFile[] = Array.isArray(material.files) ? material.files : [];
    const doneCount = files.filter(f => f.status === "done").length;
    const isStalled = material.status === "preparing" && material.stalled === true;
    return (
      <div className="fm2-card">
        {notice && <p className="fm2-meta" style={{ margin: 0 }}>{notice}</p>}
        <div className="fm2-todo-head">
          <div className="fm2-todo-head-left">
            <strong>提取文件清单</strong>
            <span className="fm2-meta">
              {files.length ? `已完成 ${doneCount} / ${files.length}` : "等待获取 SEC 文件清单"}
            </span>
          </div>
          {material.status === "preparing" && (
            isStalled
              ? <span className="fm2-badge blocked">后台已中断（疑似超限/超时）</span>
              : <span className="fm2-meta">自动刷新中</span>
          )}
        </div>
        {isStalled && (
          <p className="fm2-meta" style={{ margin: 0, color: "var(--danger)" }} role="alert">
            后台任务已超过 3 分钟无心跳更新（可能触发 Worker 内存或子请求上限中断），请点击下方「重新整理 L1 材料」继续完成剩余步骤。
          </p>
        )}
        {material.status === "preparing" && material.progress && (
          <div className="fm2-meta" role="status">{material.progress}</div>
        )}
        <ul className="fm2-todo-list" aria-label="L1 提取文件进度清单">
          {files.length > 0 ? files.map((file, idx) => (
            <li key={`${file.container ?? ""}:${file.filename}:${idx}`} className="fm2-todo-item">
              <span className={`fm2-todo-check ${file.status}`} aria-label={file.status}>
                {file.status === "done" && <Check size={18} strokeWidth={1.5} />}
                {file.status === "extracting" && <LoaderCircle size={18} strokeWidth={1.5} className="fm2-spin" />}
                {file.status === "failed" && <X size={18} strokeWidth={1.5} />}
              </span>
              <span className="fm2-todo-name">
                <code>{file.filename}</code>
                {file.container ? <small className="fm2-todo-container">来自 {file.container}</small> : null}
              </span>
              <span className="fm2-todo-type">{file.type}</span>
            </li>
          )) : material.status === "preparing" ? (
            <li className="fm2-todo-item">
              <span className="fm2-todo-check extracting" aria-label="extracting">
                <LoaderCircle size={18} strokeWidth={1.5} className="fm2-spin" />
              </span>
              <span className="fm2-todo-name">
                <span>获取 SEC 提交文件清单 (manifest.json)</span>
              </span>
              <span className="fm2-todo-type">MANIFEST</span>
            </li>
          ) : null}
        </ul>
        {material.status === "blocked" && material.issues.length > 0 && (
          <ul className="fm2-todo-issues">{material.issues.map((issue, idx) => <li key={idx}>{issue}</li>)}</ul>
        )}
        <div className="fm2-actions">
          <button type="button" className="fm2-btn" disabled={actionBusy} onClick={() => void triggerPrepare(false)}>重新整理 L1 材料</button>
          {material.status === "blocked" && (
            <button type="button" className="fm2-btn" disabled={actionBusy} onClick={() => void triggerPrepare(true)}>重试失败文件</button>
          )}
          <button type="button" className="fm2-btn" disabled={actionBusy} onClick={() => void triggerPilotPrepare()}>分批整理 L1</button>
        </div>
      </div>
    );
  };

  const briefState = briefData?.state ?? null;
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-6">
      <nav aria-label="财报文件" className="min-w-0 border-b border-border pb-3 lg:sticky lg:top-6 lg:row-span-2 lg:border-r lg:border-b-0 lg:pr-4 lg:pb-0">
        <h2 className="px-2 pb-2 text-sm font-semibold">财报文件</h2>
        <ul ref={filingListRef} className="flex gap-1 overflow-x-auto p-1 lg:max-h-[calc(100dvh-6rem)] lg:flex-col lg:overflow-y-auto">
          {reports.map(({ filing }) => {
            const active = filing.accession === selectedAccession;
            return (
              <li key={filing.accession} className="shrink-0">
                <Button
                  type="button"
                  variant={active ? "secondary" : "ghost"}
                  aria-current={active ? "true" : undefined}
                  onClick={() => setSelection({ ticker, accession: filing.accession })}
                  className="h-auto min-h-12 w-full flex-col items-start gap-1 px-2 py-2 text-left"
                >
                  <span>{filing.form} · {filing.filedAt || filing.reportDate}</span>
                  <span className="font-mono text-xs text-muted-foreground">{filing.accession}</span>
                </Button>
              </li>
            );
          })}
        </ul>
        {!reports.length && <p className="px-2 text-sm text-muted-foreground">{materials ? "暂无财报" : "加载中…"}</p>}
      </nav>
      <div className="flex min-w-0 flex-wrap items-center gap-3 lg:col-start-2">
        <Button type="button" variant={blockedOnly ? "secondary" : "ghost"} aria-pressed={blockedOnly} onClick={() => setBlockedOnly(v => !v)}>仅显示阻塞</Button>
        <Button type="button" variant="ghost" onClick={() => setRefresh(n => n + 1)}>刷新</Button>
        {layer === "l1" && <Button type="button" variant="outline" disabled={actionBusy} onClick={() => void syncCompany(ticker)}>拉取材料</Button>}
        {error && <p className="basis-full" role="alert">{error}</p>}
      </div>
      <section className="ra-detail lg:col-start-2 xl:data-[reader=markdown]:overflow-visible!" data-reader={tab} aria-label="L1/L2 财报材料检查区">
        {!currentMaterial ? (
          <p className="bs-empty">{materials ? "没有符合筛选条件的财报。" : "正在加载财报…"}</p>
        ) : (
          <>
            <div className="fm2-head">
              <div className="fm2-title">
                <h2>{currentMaterial.filing.ticker} · {currentMaterial.filing.companyName}</h2>
                <span className={`fm2-badge ${currentMaterial.status}`}>{STATUS_LABEL[currentMaterial.status]}</span>
              </div>
              <div className="fm2-meta">
                <span>报告期：<strong>{currentMaterial.filing.reportDate || "—"}</strong></span>
              </div>
            </div>

            {layer === "l1" && <div className="flex flex-wrap gap-2" role="group" aria-label="L1 视图">
              <Button variant={tab === "markdown" ? "secondary" : "ghost"} aria-pressed={tab === "markdown"} onClick={() => setTab("markdown")}>原文 Markdown</Button>
              <Button variant={tab === "tables" ? "secondary" : "ghost"} aria-pressed={tab === "tables"} onClick={() => setTab("tables")}>数据表格</Button>
            </div>}

            {actionNote && <div className="fm2-badge ready">{actionNote}</div>}

            {tab === "brief" && (
              <div className="fm2-panel">
                {currentMaterial.status !== "ready" ? (
                  renderExtractionTodo(currentMaterial, "L1 原始材料尚未就绪，需先完成 L1 提取后才能启动 L2 事实卡片抽取。")
                ) : !briefState ? (
                  <div className="fm2-card" role="status">
                    <div className="fm2-todo-head">
                      <div className="fm2-todo-head-left">
                        <span className="fm2-badge preparing">L2 状态：加载中…</span>
                        <span className="fm2-meta">正在读取 L2 事实卡片状态…</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="fm2-bar">
                      <div className="fm2-meta">
                        <span className={`fm2-badge ${briefState.status === "ready" ? "ready" : briefState.status === "running" ? "preparing" : briefState.status === "failed" ? "blocked" : ""}`}>
                          L2 状态：{BRIEF_STATUS_LABEL[briefState.status]}
                        </span>
                        {briefState.status === "running" && <span>Run: <code>{briefState.runId}</code> · 模型 {briefState.model}</span>}
                        {briefState.status === "ready" && (
                          <>
                            <span>模型：<strong>{briefState.model}</strong></span>
                            <span>指标 {briefState.metricsCount} · 信号 {briefState.signalsCount} · 表格描述 {briefState.tablesDescribed}</span>
                            {briefState.inputTokens !== undefined && <span>Tokens：{briefState.inputTokens.toLocaleString()} / {briefState.outputTokens?.toLocaleString() ?? "—"}</span>}
                            {briefState.durationMs !== undefined && <span>耗时 {(briefState.durationMs / 1000).toFixed(1)}s</span>}
                          </>
                        )}
                      </div>
                      <div className="fm2-actions">
                        <button
                          type="button"
                          className="fm2-btn primary"
                          disabled={briefBusy || briefState.status === "running"}
                          onClick={() => void triggerBrief(briefState.status === "ready")}
                        >
                          {briefState.status === "running" ? "L2 抽取中…" : briefState.status === "ready" ? "重新生成 L2" : "启动 L2 抽取"}
                        </button>
                        {briefData?.brief && (
                          <>
                            <button type="button" className="fm2-btn" onClick={() => downloadBrief("md")}>下载 brief.md</button>
                            <button type="button" className="fm2-btn" onClick={() => downloadBrief("json")}>下载 brief.json</button>
                          </>
                        )}
                      </div>
                    </div>

                    {briefState.status === "failed" && (
                      <div className="fm2-card">
                        <strong>L2 抽取失败</strong>
                        <p className="fm2-meta">{briefState.error}</p>
                      </div>
                    )}

                    {briefData?.brief ? (
                      <>
                        <div className="fm2-filters" role="group" aria-label="L2 视图模式">
                          <button type="button" className="fm2-filter-pill" aria-pressed={briefView === "structured"} onClick={() => setBriefView("structured")}>结构化核对视图</button>
                          <button type="button" className="fm2-filter-pill" aria-pressed={briefView === "markdown"} onClick={() => setBriefView("markdown")}>brief.md</button>
                          <button type="button" className="fm2-filter-pill" aria-pressed={briefView === "json"} onClick={() => setBriefView("json")}>brief.json</button>
                        </div>

                        {briefView === "structured" && (
                          <div className="flex min-w-0 flex-col gap-8">
                            <div className="flex min-w-0 flex-col gap-3">
                              <h3 className="text-base font-semibold">核心主线</h3>
                              <div className="fm2-meta" style={{ marginBottom: 8 }}>
                                <span>覆盖期末：<strong>{briefData.brief.disclosureMeta.coveredPeriodEnd ?? "—"}</strong></span>
                                <span>财季：<strong>{briefData.brief.disclosureMeta.fiscalPeriod ?? "—"}</strong></span>
                                <span>类型：<strong>{briefData.brief.disclosureMeta.disclosureKind}</strong></span>
                                <span>货币：<strong>{briefData.brief.disclosureMeta.currency ?? "—"}</strong></span>
                                {briefData.brief.invalidSourceIdsDropped > 0 && (
                                  <span>已剔除无效引用：{briefData.brief.invalidSourceIdsDropped}</span>
                                )}
                              </div>
                              <p style={{ margin: "0 0 8px", fontWeight: 600, fontSize: 14 }}>{briefData.brief.headline}</p>
                              <ul className="fm2-brief-list">
                                {briefData.brief.keyTakeaways.map((item, idx) => (
                                  <li key={idx}>{item.text}{renderCitations(item.sourceIds)}</li>
                                ))}
                              </ul>
                            </div>

                            {briefData.brief.metrics.length > 0 && (
                              <div className="flex min-w-0 flex-col gap-3">
                                <h3 className="text-base font-semibold">财务与分部指标 ({briefData.brief.metrics.length})</h3>
                                <div className="min-w-0">
                                  <Table className="min-w-[56rem] table-fixed">
                                    <TableHeader>
                                      <TableRow>
                                        <TableHead className="w-52">指标</TableHead><TableHead>分部</TableHead><TableHead className="w-32">报告期</TableHead><TableHead>标准期</TableHead><TableHead className="w-28">数值</TableHead><TableHead>口径</TableHead><TableHead>YoY</TableHead><TableHead>QoQ</TableHead><TableHead className="w-40">L1 溯源</TableHead>
                                      </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                      {briefData.brief.metrics.map((m, idx) => (
                                        <TableRow key={idx}>
                                          <TableCell className="align-top whitespace-normal break-words"><strong>{m.name}</strong>{m.note ? <div className="fm2-meta">{m.note}</div> : null}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.segment ?? "—"}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.period}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.calendarPeriod ?? "—"}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.unit ? `${m.value} (${m.unit})` : m.value}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.basis}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.yoy ?? "—"}</TableCell>
                                          <TableCell className="align-top whitespace-normal break-words">{m.qoq ?? "—"}</TableCell>
                                          <TableCell className="align-top whitespace-normal [&_button]:max-w-full [&_button]:truncate">{renderCitations(m.sourceIds)}</TableCell>
                                        </TableRow>
                                      ))}
                                    </TableBody>
                                  </Table>
                                </div>
                              </div>
                            )}

                            {briefData.brief.guidanceAndChanges.length > 0 && (
                              <div className="flex min-w-0 flex-col gap-3">
                                <h3>业绩指引、CapEx 与口径变更 ({briefData.brief.guidanceAndChanges.length})</h3>
                                <ul className="fm2-brief-list">
                                  {briefData.brief.guidanceAndChanges.map((item, idx) => (
                                    <li key={idx}>
                                      <strong>{item.topic}</strong>：{item.summary}
                                      {item.quantitativeTerms ? `（${item.quantitativeTerms}）` : ""}
                                      {renderCitations(item.sourceIds)}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            {briefData.brief.risksAndFootnotes.length > 0 && (
                              <div className="flex min-w-0 flex-col gap-3">
                                <h3>附注风险与表外条款 ({briefData.brief.risksAndFootnotes.length})</h3>
                                <ul className="fm2-brief-list">
                                  {briefData.brief.risksAndFootnotes.map((item, idx) => (
                                    <li key={idx}>
                                      <strong>{item.topic}</strong>：{item.summary}
                                      {item.quantitativeTerms ? `（${item.quantitativeTerms}）` : ""}
                                      {renderCitations(item.sourceIds)}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            {briefData.brief.industrySignals.length > 0 && (
                              <div className="flex min-w-0 flex-col gap-3">
                                <h3>行业横向信号 ({briefData.brief.industrySignals.length})</h3>
                                <ul className="fm2-brief-list">
                                  {briefData.brief.industrySignals.map((item, idx) => (
                                    <li key={idx}>
                                      <span className="fm2-badge" style={{ marginRight: 6 }}>{item.dimension} · {item.stance}</span>
                                      {item.summary}
                                      {renderCitations(item.sourceIds)}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        )}

                        {briefView === "markdown" && (
                          <div className="fm2-content fm2-report-scroll">
                            <Suspense fallback={<p className="bs-empty" role="status">正在渲染 brief.md…</p>}>
                              <FilingMarkdown text={briefData.markdown ?? ""} />
                            </Suspense>
                          </div>
                        )}

                        {briefView === "json" && (
                          <pre className="fm2-pre">{JSON.stringify(briefData.brief, null, 2)}</pre>
                        )}
                      </>
                    ) : briefState.status === "idle" ? (
                      <div className="fm2-card">
                        <strong>尚未生成 L2 事实卡片</strong>
                        <p className="fm2-meta">点击右上角「启动 L2 抽取」，将整份 L1 财报（主报 + 附件 + 表格）一次性送入 DeepSeek 生成标准化 L2 卡片并回填表格目录。</p>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            )}

            {tab === "markdown" && (
              <div className="fm2-panel xl:overflow-visible!">
                {currentMaterial.status !== "ready" ? (
                  renderExtractionTodo(currentMaterial)
                ) : (
                  <>
                    {currentSnapshot && (
                      <div className="fm2-bar">
                        <div className="fm2-meta">
                          <span>文档 {currentSnapshot.coverage.archivedDocuments}/{currentSnapshot.coverage.expectedDocuments}</span>
                          <span title="同一内容只保留一份。左侧为整理后保留的内容片段，右侧为整理前的片段总数。">内容片段（保留 / 原始） {currentSnapshot.coverage.retainedBlocks}/{currentSnapshot.coverage.sourceBlocks}</span>
                          <span>表格单元格 {currentSnapshot.coverage.checkedCells}/{currentSnapshot.coverage.tableCells}</span>
                          <span>正文总长 {formatChars(currentSnapshot.markdown.chars)}</span>
                          {activeAnchor && <span>当前定位：<code>{activeAnchor}</code></span>}
                        </div>
                        <div className="fm2-actions">
                          {activeAnchor && (
                            <button type="button" className="fm2-btn" onClick={() => {
                              const signal = materialRequest.current?.signal;
                              if (signal) void loadMarkdown(currentMaterial, signal, undefined, undefined, true);
                            }}>回到开头</button>
                          )}
                          <button type="button" className="fm2-btn" disabled={actionBusy} onClick={() => void triggerPrepare(false)}>重新整理 L1</button>
                        </div>
                      </div>
                    )}
                    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_12rem]">
                      <aside aria-label="Markdown 目录" className="min-w-0 xl:sticky xl:top-6 xl:col-start-2 xl:row-start-1">
                        <details open className="min-w-0">
                          <summary className="cursor-pointer text-sm font-semibold">原文目录</summary>
                          <div className="mt-2 flex max-h-56 flex-col gap-2 overflow-y-auto overscroll-contain xl:max-h-[calc(100dvh-7rem)]">
                            <div ref={setOutline} />
                            <details open className="min-w-0"><summary className="cursor-pointer px-2 text-sm text-muted-foreground">完整文档索引</summary>
                              {groupedToc.map(group => (
                                <div key={group.kind}>
                                  <div className="fm2-toc-group">{TOC_GROUP_LABEL[group.kind]}</div>
                                  {group.items.map(item => (
                                    <button
                                      key={item.anchor}
                                      type="button"
                                      className="fm2-toc-btn"
                                      aria-pressed={activeAnchor === item.anchor}
                                      onClick={() => {
                                        const signal = materialRequest.current?.signal;
                                        if (signal) void loadMarkdown(currentMaterial, signal, undefined, item.anchor, true);
                                      }}
                                    >
                                      <div>{item.title}</div>
                                      <small>{formatChars(item.chars)}</small>
                                    </button>
                                  ))}
                                </div>
                              ))}
                            </details>
                          </div>
                        </details>
                      </aside>
                      <div ref={mdScrollRef} className="fm2-content fm2-report-scroll min-w-0 xl:col-start-1 xl:row-start-1">
                        {reportPage?.text ? (
                          <Suspense fallback={<p className="bs-empty" role="status">正在加载报告…</p>}>
                            <FilingMarkdown text={reportPage.text} outline={outline} />
                          </Suspense>
                        ) : (
                          <p className="bs-empty" role="status">{mdLoading || !hasSelectedDetail ? "正在加载报告…" : "暂无报告内容"}</p>
                        )}
                        {reportPage?.nextCursor && (
                          <button type="button" className="fm2-btn" disabled={mdLoading} onClick={() => {
                            const signal = materialRequest.current?.signal;
                            if (signal) void loadMarkdown(currentMaterial, signal, reportPage.nextCursor!);
                          }}>
                            {mdLoading ? "加载中…" : "加载下一段"}
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === "tables" && (
              <div className="fm2-panel">
                {currentMaterial.status !== "ready" ? (
                  renderExtractionTodo(currentMaterial, `当前材料状态为「${STATUS_LABEL[currentMaterial.status]}」，L1 提取完成后将展示结构化数据表格。`)
                ) : (
                  <div className="flex min-w-0 flex-col gap-4">
                    <details className="min-w-0" aria-label="表格列表" open><summary>表格列表</summary>
                      <form onSubmit={e => { e.preventDefault(); void loadTables(currentMaterial, tableQuery, "", materialRequest.current?.signal); }} style={{ marginBottom: 8 }}>
                        <input
                          aria-label="筛选表格名称"
                          placeholder="筛选表名/关键字，回车搜索"
                          value={tableQuery}
                          onChange={e => setTableQuery(e.target.value)}
                          style={{ width: "100%", padding: "5px 8px", border: "1px solid var(--line)", borderRadius: 6, background: "transparent", color: "var(--ink)", fontSize: 12 }}
                        />
                      </form>
                      {tablesList.map(t => (
                        <button key={t.tableId} type="button" className="fm2-toc-btn" aria-pressed={selectedTableId === t.tableId} onClick={() => setSelectedTableId(t.tableId)}>
                          <div>{t.title}</div>
                          <small style={{ color: "var(--ink-muted)" }}>{t.table.rows.length} 行 · {t.table.columns.length} 列</small>
                        </button>
                      ))}
                      {tablesCursor && (
                        <button type="button" className="fm2-btn" style={{ width: "100%", marginTop: 8 }} onClick={() => void loadTables(currentMaterial, tableQuery, tablesCursor, materialRequest.current?.signal)}>
                          加载更多表格
                        </button>
                      )}
                    </details>
                    <div className="fm2-content">
                      {!tableDetail ? (
                        <p className="bs-empty" role="status">{tablesList.length ? "加载表格内容中…" : "未提取到匹配表格"}</p>
                      ) : (
                        <>
                          <div className="fm2-bar">
                            <div>
                              <strong>{tableDetail.table.title}</strong>
                              {tableDetail.table.table.unit && <span className="fm2-meta">单位：{tableDetail.table.table.unit}</span>}
                            </div>
                            <div className="fm2-actions">
                              <button type="button" className="fm2-btn" onClick={copyCsv}>
                                {copiedCsv ? <Check size={18} strokeWidth={1.5} /> : <Copy size={18} strokeWidth={1.5} />}
                                {copiedCsv ? "已复制 CSV" : "复制 CSV"}
                              </button>
                            </div>
                          </div>
                          {tableDetail.table.description && (
                            <p className="fm2-meta" style={{ marginTop: 0 }}>
                              {tableDetail.table.description}
                              {relatedCatalogEntry?.relatedSourceIds.length ? renderCitations(relatedCatalogEntry.relatedSourceIds) : null}
                            </p>
                          )}
                          <div className="min-w-0">
                            <Table className="min-w-max tabular-nums">
                              <TableHeader>
                                <TableRow>
                                  {tableDetail.columns.map((col, idx) => <TableHead key={idx}>{col}</TableHead>)}
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {tableDetail.table.table.rows.map((row, rIdx) => (
                                  <TableRow key={rIdx}>
                                    <TableCell><strong>{row.label}</strong></TableCell>
                                    {row.cells.map((cell, cIdx) => <TableCell key={cIdx}>{cell.text}</TableCell>)}
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
