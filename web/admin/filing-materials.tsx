import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Refresh as LoaderCircle, Xmark as X } from "reicon-react";
import { ArrowUpRight, ChevronDown, CircleCheck, CloudDownload, Ellipsis, FolderOpen, PanelLeftClose, PanelLeftOpen, RefreshCw, RotateCw, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/web/shared/ui/popover";
import type { MaterialExtractFile, MaterialSnapshot, MaterialState } from "@/src/foundation/filing-material/contract";
import { AdminSidebarToggle } from "./app-sidebar";
import { FilingInspector, type InspectionTab } from "./filing-inspector";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";
import "./filing-materials.css";

type Props = { onAuthenticated: () => void; onUnauthorized: () => void; ticker: string; accession: string; source?: string };
const STATUS_LABEL: Record<MaterialState["status"], string> = {
  ready: "已就绪",
  preparing: "整理中",
  blocked: "已阻塞",
};

function materialKey(m: MaterialState) {
  return `${m.filing.ticker}:${m.filing.accession}`;
}

function stripStateFiles(m: MaterialState): MaterialState {
  if (m.status === "ready" || !("files" in m) || !m.files) return m;
  const copy = { ...m };
  delete copy.files;
  return copy;
}

function useScrollIndicators() {
  useEffect(() => {
    const timers = new Map<HTMLElement, number>();
    const supportsEnd = "onscrollend" in document;
    function onScroll(event: Event) {
      const area = event.target;
      if (!(area instanceof HTMLElement) || !area.closest(".report-admin, .l1-popover, [data-slot=sidebar]")) return;
      window.clearTimeout(timers.get(area));
      if (event.type === "scroll") {
        area.classList.add("l1-scrolling");
        if (supportsEnd) return;
      }
      timers.set(area, window.setTimeout(() => {
        area.classList.remove("l1-scrolling");
        timers.delete(area);
      }, 450));
    }
    document.addEventListener("scroll", onScroll, true);
    if (supportsEnd) document.addEventListener("scrollend", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("scrollend", onScroll, true);
      timers.forEach(timer => window.clearTimeout(timer));
      document.querySelectorAll(".l1-scrolling").forEach(area => area.classList.remove("l1-scrolling"));
    };
  }, []);
}

export function FilingMaterials({ onAuthenticated, onUnauthorized, ticker, accession, source }: Props) {
  useScrollIndicators();
  const [materials, setMaterials] = useState<MaterialState[] | null>(null);
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [selection, setSelection] = useState(accession);
  const [query, setQuery] = useState("");
  const [listOpen, setListOpen] = useState<boolean | null>(null);
  const [more, setMore] = useState(false);
  const [details, setDetails] = useState(false);
  const [tab, setTab] = useState<InspectionTab>("markdown");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");

  const [detail, setDetail] = useState<MaterialState | null>(null);
  const [snapshot, setSnapshot] = useState<MaterialSnapshot | null>(null);

  const filingListRef = useRef<HTMLUListElement>(null);
  const selectionRequest = useRef<AbortController | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [actionNote, setActionNote] = useState("");

  const callbacks = useRef({ onAuthenticated, onUnauthorized });
  useEffect(() => { callbacks.current = { onAuthenticated, onUnauthorized }; }, [onAuthenticated, onUnauthorized]);
  const visible = usePageActive();

  const fail = useCallback((e: unknown) => {
    if (e instanceof AdminApiError && e.status === 401) callbacks.current.onUnauthorized();
    else setError(e instanceof Error ? e.message : String(e));
  }, []);

  const fetchMaterials = useCallback((signal?: AbortSignal) => {
    return adminApi<{ materials: MaterialState[] }>(`library/companies/${encodeURIComponent(ticker)}`, { signal }).then(res => {
      if (signal?.aborted) return;
      setMaterials(res.materials.sort((a, b) => (b.filing.filedAt || "").localeCompare(a.filing.filedAt || "")));
      callbacks.current.onAuthenticated();
    }).catch(e => { if (!signal?.aborted) fail(e); });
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

  const reports = useMemo(() => {
    const search = query.trim().toLowerCase();
    return (materials ?? []).filter(({ filing, status }) => filing.ticker === ticker && (!blockedOnly || status === "blocked")
      && [filing.form, filing.filedAt, filing.accession, filing.primaryDocument].join(" ").toLowerCase().includes(search));
  }, [materials, ticker, blockedOnly, query]);
  const requestedReport = reports.find(report => report.filing.accession === selection);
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
  }, [selectedAccession, listOpen]);

  const readyDetail = detail && materialKey(detail) === selectedKey && detail.status === "ready" ? detail : null;
  const readyKey = readyDetail ? selectedKey : "";
  const readyVersion = readyDetail ? readyDetail.ref.version : "";
  const currentStatus = (detail && materialKey(detail) === selectedKey ? detail.status : selectedMaterial?.status) ?? null;

  const requestKey = selectedKey + ":" + refresh;
  const [lastRequest, setLastRequest] = useState(requestKey);
  if (lastRequest !== requestKey) {
    setLastRequest(requestKey);
    setDetail(null);
    setSnapshot(null);
    setError("");
    setActionNote("");
    setTab("markdown");
    setDetails(false);
  }

  useEffect(() => {
    if (!selectedTicker || !selectedAccession) return;
    const c = new AbortController();
    selectionRequest.current = c;
    void adminApi<MaterialState>(`library/materials/${selectedTicker}/${selectedAccession}`, { signal: c.signal })
      .then(d => {
        if (!c.signal.aborted) setDetail(d);
      })
      .catch(e => { if (!c.signal.aborted) fail(e); });

    return () => c.abort();
  }, [selectedTicker, selectedAccession, fail, refresh]);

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
    if (!readyKey || !readyVersion) return;
    const c = new AbortController();
    const path = `library/materials/${selectedTicker}/${selectedAccession}/index?version=${encodeURIComponent(readyVersion)}`;
    void adminApi<MaterialSnapshot>(path, { signal: c.signal }).then(index => {
      if (c.signal.aborted) return;
      setSnapshot(index);
      if (selectedAccession === accession && source && index.tables.some(t => t.tableId === source.split("#")[0])) setTab("tables");
    }).catch(e => { if (!c.signal.aborted) fail(e); });
    return () => c.abort();
  }, [readyKey, readyVersion, selectedTicker, selectedAccession, fail, source, accession]);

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
      setSelection(res.requested[0]?.accession ?? "");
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
    const signal = selectionRequest.current?.signal;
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
      if (signal?.aborted) return;
      setDetail(next);
      setMaterials(prev => prev ? prev.map(m => materialKey(m) === key ? stripStateFiles(next) : m) : prev);
      setActionNote(retryFailedSources ? "已安排重试失败文件。" : "已安排重新整理材料。");
      void adminApi<MaterialState>(`library/materials/${ticker}/${accession}`, { signal }).then(d => {
        if (signal?.aborted) return;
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
    const signal = selectionRequest.current?.signal;
    setActionBusy(true);
    setActionNote("");
    try {
      await adminApi(`library/materials/${ticker}/${accession}/prepare-pilot`, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), retryFailedSources: false }),
      });
      if (signal?.aborted) return;
      setActionNote("已安排分批整理。");
      void adminApi<MaterialState>(`library/materials/${ticker}/${accession}`, { signal }).then(d => {
        if (signal?.aborted) return;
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

  const hasSelectedDetail = detail !== null && materialKey(detail) === selectedKey;
  const currentMaterial = hasSelectedDetail ? detail : selectedMaterial;
  const index = readyDetail && snapshot?.ref.version === readyVersion && snapshot.ref.accession === selectedAccession ? snapshot : null;
  const filing = currentMaterial?.filing;
  const coverage = index?.coverage;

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

  const stats: [string, string, InspectionTab][] = coverage && index ? [
    ["文档", `${coverage.archivedDocuments} / ${coverage.expectedDocuments}`, "coverage"],
    ["保留内容块", `${coverage.retainedBlocks} / ${coverage.sourceBlocks}`, "blocks"],
    ["重复块", String(coverage.duplicates.length), "duplicates"],
    ["CSV 校验", `${coverage.checkedCells.toLocaleString()} / ${coverage.tableCells.toLocaleString()}`, "tables"],
    ["正文总长", `${index.markdown.chars.toLocaleString()} 字`, "markdown"],
  ] : [];

  const refreshButton = <button aria-label="刷新" title="刷新" onClick={() => { setMore(false); setRefresh(n => n + 1); }}><RefreshCw size={15}/></button>;
  const sec = filing?.documentUrl && <a href={filing.documentUrl} target="_blank" rel="noreferrer">SEC 原文 <ArrowUpRight size={14}/></a>;
  return (
    <div className="l1" data-list={listOpen ?? "auto"}>
      {listOpen && <button className="l1-backdrop" aria-label="关闭申报列表" onClick={() => setListOpen(false)}/>}
      <nav className="l1-filings" aria-label="财报文件">
        <div className="l1-row">
          <strong>申报文件</strong><small>{reports.length}</small>
          <button className="l1-end" aria-label="收起申报列表" onClick={() => setListOpen(false)}><PanelLeftClose size={16}/></button>
        </div>
        <label className="ra-search"><Search size={15}/><input type="search" aria-label="查找申报文件" placeholder="类型、日期或编号" value={query} onChange={e => setQuery(e.target.value)}/></label>
        <label className="l1-filter"><input type="checkbox" checked={blockedOnly} onChange={e => setBlockedOnly(e.target.checked)}/>仅显示阻塞<small className="l1-end">{materials?.filter(m => m.status === "blocked").length}</small></label>
        <ul ref={filingListRef}>
          {reports.map(({ filing: report, status }) => (
            <li key={report.accession}>
              <button aria-current={selectedAccession === report.accession} onClick={() => {
                setSelection(report.accession);
                if (window.matchMedia("(max-width: 1100px)").matches) setListOpen(false);
              }}>
                <span>{report.form} · {report.filedAt || report.reportDate}</span>
                {status !== "ready" && <small className={`fm2-badge ${status}`}>{STATUS_LABEL[status]}</small>}
                <code>{report.accession}</code>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <section className="l1-main" aria-label="财报原始材料检查区">
        <div className="l1-row l1-header">
          <AdminSidebarToggle mobileOnly/>
          <button className="l1-expand" aria-label="展开申报列表" onClick={() => setListOpen(true)}>
            <FolderOpen className="l1-phone" size={16}/><PanelLeftOpen className="l1-wide" size={16}/>
          </button>
          <h1>{ticker} {filing && <><span>{filing.companyName}</span> · {filing.form}</>}</h1>
          {filing && currentMaterial && <>
            <time title="报告期">{filing.reportDate || filing.filedAt}</time>
            <Popover open={details} onOpenChange={setDetails}>
              <PopoverTrigger asChild>
                <button className={`fm2-badge ${currentMaterial.status}`} aria-label={`${STATUS_LABEL[currentMaterial.status]}，处理详情`}>
                  {currentMaterial.status === "ready" && <CircleCheck size={15}/>}
                  <span>{STATUS_LABEL[currentMaterial.status]}</span><span className="l1-hint">处理详情</span><ChevronDown size={14}/>
                </button>
              </PopoverTrigger>
              <PopoverContent className="l1-popover">
                <strong>{filing.companyName} · {filing.form}</strong>
                <span>提交日 {filing.filedAt}　报告期 {filing.reportDate || "—"}</span><code>{filing.accession}</code>
                {stats.map(([label, value, target]) => <button key={label} onClick={() => { setTab(target); setDetails(false); }}>{label}<strong>{value}</strong></button>)}
                {index && <small>filing.md · UTF-8 · {index.markdown.bytes.toLocaleString()} 字节</small>}
              </PopoverContent>
            </Popover>
          </>}
          <div className="l1-end l1-wide">{sec}{refreshButton}</div>
          <Popover open={more} onOpenChange={setMore}>
            <PopoverTrigger asChild><button aria-label="更多操作"><Ellipsis size={17}/></button></PopoverTrigger>
            <PopoverContent align="end" className="l1-popover l1-menu">
              <div className="l1-phone">{sec}{refreshButton}</div>
              <button disabled={actionBusy} onClick={() => { setMore(false); void syncCompany(ticker); }}><CloudDownload size={15}/>拉取材料</button>
              {currentMaterial?.status === "ready" && <button disabled={actionBusy} onClick={() => { setMore(false); void triggerPrepare(false); }}><RotateCw size={15}/>重新整理 L1</button>}
            </PopoverContent>
          </Popover>
        </div>
        {error && <p role="alert">{error}</p>}
        {actionNote && <p role="status">{actionNote}</p>}
        {!currentMaterial ? <p>{materials ? "没有符合筛选条件的财报。" : "正在加载财报…"}</p>
          : currentMaterial.status !== "ready" ? renderExtractionTodo(currentMaterial)
          : index ? <FilingInspector key={`${selectedKey}:${readyVersion}`} snapshot={index} source={selectedAccession === accession ? source?.split("#")[0] : undefined}
              tab={tab} setTab={setTab} onError={fail}/>
          : !error && <p role="status">正在读取材料索引…</p>}
      </section>
    </div>
  );
}
