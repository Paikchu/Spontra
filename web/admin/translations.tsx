import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { useEffect, useMemo, useRef, useState } from "react";
import { Refresh as LoaderCircle, Refresh as RefreshCw, Search } from "reicon-react";
import type { TranslationEntry, TranslationsAdmin, TranslationPreference, TranslationStarted } from "@/src/api/admin/types/translations-admin";
import type { TranslatedResource } from "@/src/foundation/publishing/translation-runtime";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized, usePolling } from "./admin-utils";
import "./ai-runs.css";

const RESOURCE: Record<TranslatedResource, string> = {
  flow: "业务地图说明", explainer: "业务解读", tree: "业务脑图",
  events: "事件摘要", filings: "财报列表", filing: "完整财报", valuation: "估值评估", artifact: "HTML 报告",
};
const STATUS: Record<TranslationEntry["status"], [string, string]> = { ready: ["已翻译", "reviewed"], rejected: ["未通过", "failed"], pending: ["待翻译", "processing"] };
const PUBLICATION = { pending: "待翻译", translating: "翻译中", checking: "检查中", ready: "已发布", failed: "未通过" };
type Filter = "all" | TranslationEntry["status"];
const date = (value?: string | null) => fmtDateTime(value, { format: "mdhm" });
const label = (resource: TranslatedResource, scope: string) => scope ? `${RESOURCE[resource]} ${scope}` : RESOURCE[resource];

/** One company's Chinese: coverage per resource and every string beside its translation. */
export function TranslationsPanel({
  ticker,
  onUnauthorized,
  onAuthenticated,
}: {
  ticker: string;
  onUnauthorized: () => void;
  onAuthenticated?: () => void;
}) {
  const [data, setData] = useState<TranslationsAdmin | null>(null), [error, setError] = useState(""), [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<Filter>("all"), [resource, setResource] = useState(""), [search, setSearch] = useState("");
  const [submitting, setSubmitting] = useState(false), [queuedTicker, setQueuedTicker] = useState<string | null>(null), [triggerError, setTriggerError] = useState<{ ticker: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);
  const requestId = useRef<{ ticker: string; id: string } | null>(null);
  const callbacks = useRef({ onUnauthorized, onAuthenticated });
  useEffect(() => { callbacks.current = { onUnauthorized, onAuthenticated }; }, [onUnauthorized, onAuthenticated]);
  useEffect(() => {
    const c = new AbortController();
    void adminApi<TranslationsAdmin>(`ai/companies/${ticker}/translations`, { signal: c.signal }).then(r => { if (!c.signal.aborted) {
        setData(r);
        if (r.run && r.ticker === ticker) setQueuedTicker(current => current === ticker ? null : current);
        setError(""); callbacks.current.onAuthenticated?.();
      } })
      .catch(e => { if (c.signal.aborted) return; if (isAdminUnauthorized(e)) callbacks.current.onUnauthorized(); else setError((e as Error).message); });
    return () => c.abort();
  }, [ticker, refresh]);
  const queued = queuedTicker === ticker && !data?.run;
  useEffect(() => {
    if (queuedTicker !== ticker) return;
    const timeout = window.setTimeout(() => setQueuedTicker(null), 180_000);
    return () => window.clearTimeout(timeout);
  }, [queuedTicker, ticker]);
  const activeTriggerError = triggerError?.ticker === ticker ? triggerError.message : "";
  usePolling(() => setRefresh(n => n + 1), data?.run || queued ? 10000 : 300000);
  const savePreference = async (automatic: boolean | null) => {
    setSaving(true); setTriggerError(null);
    try {
      const result = await adminApi<TranslationPreference>(`ai/companies/${ticker}/translations/preference`, { method: "POST", body: JSON.stringify({ automatic }) });
      setData(current => current?.ticker === ticker ? { ...current, ...result } : current);
      setRefresh(n => n + 1);
    } catch (error) {
      if (isAdminUnauthorized(error)) callbacks.current.onUnauthorized();
      else setTriggerError({ ticker, message: error instanceof Error ? error.message : "未能保存自动翻译设置" });
    } finally { setSaving(false); }
  };
  const translate = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true); setTriggerError(null);
    if (!requestId.current || requestId.current.ticker !== ticker) requestId.current = { ticker, id: crypto.randomUUID() };
    try {
      await adminApi<TranslationStarted>(`ai/companies/${ticker}/translations/runs`, { method: "POST", body: JSON.stringify({ requestId: requestId.current.id }) });
      requestId.current = null;
      setQueuedTicker(ticker); setRefresh(n => n + 1);
    } catch (error) {
      if (isAdminUnauthorized(error)) callbacks.current.onUnauthorized();
      else setTriggerError({ ticker, message: error instanceof Error ? error.message : "翻译任务未能提交" });
    } finally { submittingRef.current = false; setSubmitting(false); }
  };
  const entries = useMemo(() => (data?.entries ?? []).filter(e => (filter === "all" || e.status === filter) && (!resource || `${e.resource}:${e.scope}` === resource)
    && (!search || e.source.toLowerCase().includes(search.toLowerCase()) || (e.text ?? "").includes(search))), [data, filter, resource, search]);

  if (error) return <p className="ra-error ai-pad" role="alert">{error}</p>;
  if (!data) return <p className="ai-empty" role="status"><LoaderCircle size={18} strokeWidth={1.5} className="ra-spin" /> 加载中</p>;
  const total = data.resources.reduce((n, r) => n + r.total, 0), translated = data.resources.reduce((n, r) => n + r.translated, 0), rejected = data.resources.reduce((n, r) => n + r.rejected, 0);
  const selectedResource = data.resources.find(r => `${r.resource}:${r.scope}` === resource);
  const counts = { all: data.entries.length, ready: 0, rejected: 0, pending: 0 } as Record<Filter, number>;
  for (const e of data.entries) counts[e.status]++;
  return <div className="ai-pad">
    <header className="ai-head">
      <div>
        <p className="tabular-nums">已翻译 {translated} / {total} · 未通过 {rejected}{data.run ? ` · 翻译中 ${date(data.run.startedAt)}` : ""} · {!data.scheduled ? "自动翻译暂停" : "自动翻译开启"}</p>
      </div>
      <div className="ai-trigger">
        <label>自动翻译 <select className="fm-button" disabled={saving || data.ticker !== ticker}
          value={data.automatic == null ? "inherit" : data.automatic ? "on" : "off"}
          onChange={e => void savePreference(e.target.value === "inherit" ? null : e.target.value === "on")}>
          <option value="inherit">跟随定时分析</option>
          <option value="on">独立开启</option>
          <option value="off">独立暂停</option>
        </select></label>
        <button type="button" className="fm-button" disabled={saving || submitting || queued || data.ticker !== ticker || !!data.run || !data.enabled} onClick={() => void translate()}>{submitting ? "提交中" : "翻译已发布内容"}</button>
        <button className="fm-button" onClick={() => setRefresh(n => n + 1)}><RefreshCw size={18} strokeWidth={1.5} />刷新</button>
      </div>
    </header>
    {queued && <p className="ai-hint" role="status">翻译任务已加入队列</p>}
    {activeTriggerError && <p className="ra-error" role="alert">{activeTriggerError}</p>}
    <div className="min-w-0" role="region" aria-label="译文覆盖表" tabIndex={0}><Table className="min-w-[42rem]">
      <TableHeader><TableRow><TableHead>资源</TableHead><TableHead>已翻译</TableHead><TableHead>未通过</TableHead><TableHead>待翻译</TableHead><TableHead>发布状态</TableHead><TableHead>译文表更新</TableHead><TableHead>预览</TableHead></TableRow></TableHeader>
      <TableBody>{data.resources.map(r => <TableRow key={`${r.resource}:${r.scope}`}>
        <TableCell><button className="tr-link" onClick={() => setResource(v => v === `${r.resource}:${r.scope}` ? "" : `${r.resource}:${r.scope}`)} aria-pressed={resource === `${r.resource}:${r.scope}`}>{label(r.resource, r.scope)}</button></TableCell>
        <TableCell>{r.translated} / {r.total}</TableCell><TableCell>{r.rejected || "—"}</TableCell><TableCell>{r.total - r.translated - r.rejected || "—"}</TableCell>
        <TableCell>{r.publication ? PUBLICATION[r.publication.status] : "—"}{r.publication?.error && <small className="ra-error">{r.publication.error}</small>}</TableCell><TableCell>{date(r.publishedAt)}</TableCell>
        <TableCell>{r.preview ? <a className="tr-link" href={r.preview.href} target="_blank" rel="noopener noreferrer">{r.preview.lang === "zh-CN" ? "中文预览" : "原文预览"}</a> : "—"}</TableCell>
      </TableRow>)}</TableBody>
    </Table></div>
    <div className="tr-filters">
      <div className="ra-segmented" role="group" aria-label="状态">{(["all", "rejected", "pending", "ready"] as Filter[]).map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "全部" : STATUS[f][0]}<small>{counts[f]}</small></button>)}</div>
      {selectedResource && <button type="button" className="fm-button" aria-label={`清除资源筛选 ${label(selectedResource.resource, selectedResource.scope)}`} onClick={() => setResource("")}>{label(selectedResource.resource, selectedResource.scope)} ✕</button>}
      <label className="ra-search"><Search size={18} strokeWidth={1.5} /><input aria-label="搜索原文或译文" placeholder="搜索原文或译文" value={search} onChange={e => setSearch(e.target.value)} /></label>
    </div>
    {data.truncated && <p className="ai-hint">显示前 {data.entries.length} 条</p>}
    {!entries.length ? <p className="ai-empty">无匹配条目</p> : <ul className="tr-entries">{entries.map((e, i) => <li key={`${e.resource}:${e.scope}:${i}`} data-status={e.status}>
      <header><span className="ra-badge" data-status={STATUS[e.status][1]}>{STATUS[e.status][0]}</span><small>{label(e.resource, e.scope)}{e.at ? ` · ${date(e.at)}` : ""}</small></header>
      <div className="tr-pair"><p lang="en">{e.source}</p><p lang="zh-CN">{e.text ?? "—"}</p></div>
      {e.problems.length > 0 && <ul className="ai-withheld">{e.problems.map(p => <li key={p}>{p}</li>)}</ul>}
    </li>)}</ul>}
  </div>;
}
