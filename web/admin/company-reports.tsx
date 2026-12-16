import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Fragment, useEffect, useRef, useState } from 'react';
import { Refresh as RefreshCw } from "reicon-react";
import type { ReportAdminItem, ReportAdminPage, ReportAdminStatus, ReportRunProcess } from '@/src/api/admin/types/admin';
import { adminApi } from './admin-api';
import { FilingRunControlDialog } from './filing-run-control-dialog';
import { isAdminUnauthorized, usePolling } from './admin-utils';
import './business-map-companies.css';

type State = { status: 'loading' } | { status: 'ready'; reports: ReportAdminItem[] } | { status: 'error' };
const STATUS: Record<ReportAdminStatus, string> = { unreviewed: '已生成', reviewed: '已检查', processing: '生成中', failed: '失败', pending: '未生成' };

/** The company's SEC filings, each with its report's state and a regenerate action. */
export function CompanyReports({
  ticker,
  onUnauthorized,
  onAuthenticated,
  onMutated,
}: {
  ticker: string;
  onUnauthorized: () => void;
  onAuthenticated?: () => void;
  onMutated?: () => void;
}) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [sent, setSent] = useState<Record<string, string>>({});
  const submitting = useRef(new Set<string>());
  const [rechecked, setRechecked] = useState<Record<string, Array<{ block: string; ref: string; shown: string; status: string; reason?: string }>>>({});
  const [viewing, setViewing] = useState<string | null>(null);
  const [process, setProcess] = useState<ReportRunProcess | 'loading' | 'error' | null>(null);
  const [controlDialog, setControlDialog] = useState<{ report: ReportAdminItem; mode: 'resume' | 'fresh' } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void adminApi<ReportAdminPage>(`reports?ticker=${encodeURIComponent(ticker)}`, { signal: controller.signal })
      .then(page => { setState({ status: 'ready', reports: page.reports }); onAuthenticated?.(); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (isAdminUnauthorized(error)) onUnauthorized();
        setState({ status: 'error' });
      });
    return () => controller.abort();
  }, [ticker, refresh, onUnauthorized, onAuthenticated]);
  usePolling(() => setRefresh(n => n + 1), 30_000);

  async function view(report: ReportAdminItem) {
    if (viewing === report.accessionNumber) { setViewing(null); return; }
    setViewing(report.accessionNumber);
    setProcess('loading');
    try { setProcess(await adminApi<ReportRunProcess>(`reports/${report.ticker}/${report.accessionNumber}/runs/${encodeURIComponent(report.workflowInstanceId ?? '')}`)); }
    catch (error) { if (isAdminUnauthorized(error)) onUnauthorized(); setProcess('error'); }
  }

  async function recheck(report: ReportAdminItem) {
    const key = report.accessionNumber;
    setSent(s => ({ ...s, [key]: '核对中' }));
    try {
      const result = await adminApi<{ version: number; checked: number; differs: number; unreadable: number; items: Array<{ block: string; ref: string; shown: string; status: string; reason?: string }> }>(`reports/${report.ticker}/${report.accessionNumber}/recheck`, { method: 'POST', body: '{}' });
      setSent(s => ({ ...s, [key]: `v${result.version} · ${result.checked} 处 · 不符 ${result.differs} · 读不到 ${result.unreadable}` }));
      setRechecked(s => ({ ...s, [key]: result.items.filter(i => i.status !== 'holds') }));
    } catch (error) {
      if (isAdminUnauthorized(error)) onUnauthorized();
      setSent(s => ({ ...s, [key]: error instanceof Error ? error.message : '核对失败' }));
    }
  }

  async function backfillCard(report: ReportAdminItem) {
    const key = report.accessionNumber;
    setSent(s => ({ ...s, [key]: '抽取要点中' }));
    try {
      const result = await adminApi<{ overallSignal: { direction: "up" | "down"; strength: 1 | 2 | 3 } | null; highlights: Array<{ signal: string; text: string }> }>(`reports/${report.ticker}/${report.accessionNumber}/backfill-card`, { method: 'POST', body: '{}' });
      const arrow = result.overallSignal ? `${result.overallSignal.direction === 'up' ? '↑' : '↓'}${result.overallSignal.strength}` : '中性';
      setSent(s => ({ ...s, [key]: `${arrow} · ${result.highlights.length} 要点` }));
      setRefresh(n => n + 1);
      onMutated?.();
    } catch (error) {
      if (isAdminUnauthorized(error)) onUnauthorized();
      setSent(s => ({ ...s, [key]: error instanceof Error ? error.message : '抽取失败' }));
    }
  }

  async function regenerate(report: ReportAdminItem, mode: 'analyze-only' | 'regenerate' | 'revise' = 'analyze-only') {
    const key = report.accessionNumber;
    if (submitting.current.has(key)) return;
    submitting.current.add(key);
    setSent(s => ({ ...s, [key]: '提交中' }));
    try {
      const res = await adminApi<{ jobId?: string; status?: string; stage?: string }>(`reports/${report.ticker}/${report.accessionNumber}/${mode}`, { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: '{}' });
      setSent(s => ({ ...s, [key]: res.status === 'failed' ? '提交失败' : '' }));
      setRefresh(n => n + 1);
      onMutated?.();
    } catch (error) {
      if (isAdminUnauthorized(error)) onUnauthorized();
      setSent(s => ({ ...s, [key]: error instanceof Error ? error.message : '提交失败' }));
    } finally { submitting.current.delete(key); }
  }

  const reports = state.status === 'ready' ? state.reports : [];
  return <section className="bm-usage" aria-label={`${ticker} SEC 文件分析`} aria-busy={state.status === 'loading'}>
    <header><h4>SEC 文件分析</h4><button className="ra-icon-button" type="button" aria-label="刷新 SEC 文件分析" onClick={() => setRefresh(n => n + 1)}><RefreshCw size={18} strokeWidth={1.5} /></button></header>
    {state.status === 'loading' && <p className="bm-empty" role="status">读取文件列表</p>}
    {state.status === 'error' && <p className="ra-error" role="alert">文件列表读取失败</p>}
    {state.status === 'ready' && !reports.length && <p className="bm-empty">无文件</p>}
    {reports.length > 0 && <div className="min-w-0" tabIndex={0} role="region" aria-label="SEC 文件与分析状态">
      <Table className="min-w-[42rem] [&_td:last-child]:text-right [&_th:last-child]:text-right"><TableHeader><TableRow><TableHead scope="col">文件</TableHead><TableHead scope="col">报告期</TableHead><TableHead scope="col">提交日</TableHead><TableHead scope="col">状态</TableHead><TableHead scope="col">生成日期</TableHead><TableHead scope="col">操作</TableHead></TableRow></TableHeader>
        <TableBody>{reports.map(r => <Fragment key={r.accessionNumber}><TableRow>
          <TableHead scope="row"><span className="ra-mono" title={r.accessionNumber}>{r.form}</span></TableHead>
          <TableCell>{r.reportDate || '—'}{r.sharedReport && <small className="block text-muted-foreground">同季共用研读</small>}</TableCell>
          <TableCell>{r.filingDate}</TableCell>
          <TableCell aria-live="polite" title={r.errorCode ?? undefined}><span className="bm-layer-status" data-state={r.status}>{r.status === 'pending' && r.automaticAnalysisPaused ? '已发现 · 未排队：自动分析暂停'
            : r.status === 'pending' && !r.indexed ? '已发现 · 尚未索引'
            : r.status === 'processing' && r.stage === 'manual-material' ? '已排队 · 等待材料'
            : r.status === 'failed' && r.errorCode === 'MANUAL_MATERIAL_BLOCKED' ? '材料准备失败'
            : STATUS[r.status]}{r.status === 'failed' && r.errorCode && r.errorCode !== 'MANUAL_MATERIAL_BLOCKED' ? ` · ${r.errorCode}` : ''}</span></TableCell>
          <TableCell>{r.generatedAt?.slice(0, 10) ?? '—'}</TableCell>
          <TableCell><div className="bm-report-actions">
            <button className="fm-button" type="button" disabled={!r.canRegenerate || r.status === 'processing' || sent[r.accessionNumber] === '提交中'} onClick={() => void regenerate(r, r.generatedAt ? 'regenerate' : 'analyze-only')} aria-label={`${r.generatedAt ? '重新分析' : '仅分析这份文件'} ${r.form} ${r.reportDate}`}>{r.generatedAt ? '重新分析' : '仅分析这份文件'}</button>
            {r.workflowInstanceId && r.stage !== 'manual-material' && <button className="fm-button" type="button" disabled={!r.canRegenerate || r.status === 'processing' || sent[r.accessionNumber] === '提交中'} onClick={() => setControlDialog({ report: r, mode: 'resume' })} aria-label={`断点续跑 ${r.form} ${r.reportDate}`}>断点续跑</button>}
            {r.generatedAt && /^(10-[QK]|20-F|40-F)/.test(r.form) && <button className="fm-button" type="button" disabled={!r.canRegenerate || r.status === 'processing' || sent[r.accessionNumber] === '提交中'} onClick={() => void regenerate(r, 'revise')} aria-label={`修订 ${r.form} ${r.reportDate}`}>修订</button>}
            {r.generatedAt && <button className="fm-button" type="button" disabled={sent[r.accessionNumber] === '核对中'} onClick={() => void recheck(r)} aria-label={`核对 ${r.form} ${r.reportDate}`}>核对</button>}
            {r.generatedAt && <button className="fm-button" type="button" disabled={!r.canRegenerate || r.status === 'processing' || sent[r.accessionNumber] === '抽取要点中'} onClick={() => void backfillCard(r)} aria-label={`提取要点卡片 ${r.form} ${r.reportDate}`}>要点卡片</button>}
            {r.workflowInstanceId && <button className="fm-button" type="button" aria-expanded={viewing === r.accessionNumber} aria-controls={viewing === r.accessionNumber ? `bm-run-${ticker}-${r.accessionNumber}` : undefined} onClick={() => void view(r)}>过程</button>}
          </div>{sent[r.accessionNumber] && <small role="status">{sent[r.accessionNumber]}</small>}</TableCell>
        </TableRow>{rechecked[r.accessionNumber]?.length ? <TableRow className="bm-report-detail"><TableCell colSpan={6}><ul className="bm-usage-caption ra-mono">{rechecked[r.accessionNumber]!.map((i, n) => <li key={n}>{i.block} · {i.ref} · {i.shown} · {i.reason}</li>)}</ul></TableCell></TableRow> : null}
        {viewing === r.accessionNumber && <TableRow className="bm-report-detail" id={`bm-run-${ticker}-${r.accessionNumber}`}><TableCell colSpan={6}><RunProcess process={process} /></TableCell></TableRow>}</Fragment>)}</TableBody>
      </Table>
    </div>}
    {controlDialog && (
      <FilingRunControlDialog
        open
        onClose={() => setControlDialog(null)}
        ticker={controlDialog.report.ticker}
        accession={controlDialog.report.accessionNumber}
        formLabel={`${controlDialog.report.form} ${controlDialog.report.reportDate || controlDialog.report.filingDate}`}
        initialMode={controlDialog.mode}
        initialRunId={controlDialog.report.workflowInstanceId}
        onUnauthorized={onUnauthorized}
        onSubmitted={({ mode, runId }) => {
          const acc = controlDialog.report.accessionNumber;
          setSent(s => ({ ...s, [acc]: `${mode === 'resume' ? '已提交续跑' : '已开新任务'} · ${runId.slice(-8)}` }));
          setRefresh(n => n + 1);
          onMutated?.();
        }}
      />
    )}
  </section>;
}

/** How the run's version differs from the one before it, block by block. */
function changesOf(summary: ReportRunProcess['summary']): string | null {
  const detail = summary?.detail as { mode?: string; edits?: number; changes?: { from: number | null; added: string[]; changed: string[]; removed: string[]; unchanged: string[] } } | undefined;
  const c = detail?.changes;
  if (!c) return null;
  const part = (label: string, ids: string[]) => ids.length ? `${label} ${ids.join('、')}` : null;
  return [detail?.mode === 'revise' ? '修订' : '重写', c.from === null ? '首个版本' : `对比 v${c.from}`, part('新增', c.added), part('改动', c.changed), part('删除', c.removed), `未变 ${c.unchanged.length} 块`, `编辑 ${detail?.edits ?? 0} 次`].filter(Boolean).join(' · ');
}

function RunProcess({ process }: { process: ReportRunProcess | 'loading' | 'error' | null }) {
  if (process === 'loading' || !process) return <p className="bm-empty">读取中</p>;
  if (process === 'error') return <p className="ra-error" role="alert">运行记录读取失败</p>;
  return <div>
    <p className="bm-usage-caption">{process.status ?? '—'}{process.step ? ` · ${process.step}` : ''}{process.updatedAt ? ` · ${process.updatedAt}` : ''}{process.error?.message ? ` · ${process.error.message}` : ''}</p>
    {process.summary && <p className="bm-usage-caption">{process.summary.settledBy === 'harness' ? '引擎结算' : process.summary.settledBy === 'agent' ? 'Agent 结算' : '未结算'} · 复核 {process.summary.reviewRounds} 轮 · 渲染 {process.summary.renderRounds} 轮 · 读 {process.summary.sectionsRead} 节 {process.summary.charsRead.toLocaleString('en-US')} 字 · 压缩 {process.summary.compactions} 次 · {process.summary.blocks} 块{process.summary.degraded.length ? ` · 降级 ${process.summary.degraded.join(', ')}` : ''}</p>}
    {changesOf(process.summary) && <p className="bm-usage-caption">{changesOf(process.summary)}</p>}
    {process.summary && <p className="bm-usage-caption ra-mono">{Object.entries(process.summary.tools).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${n}`).join(' · ')}</p>}
    {process.sessions.map(session => <div key={session.operationId}>
      <p className="bm-usage-caption">{session.kind} · {session.turns} 轮 · {session.spent.toLocaleString('en-US')} Token（未缓存输入与输出）{session.active ? ' · 运行中' : ''}</p>
      {session.trail.map((entry, index) => <details key={index}>
        <summary><span className="ra-mono">{entry.turn} · {entry.action}</span>{entry.failed && <span className="ra-error"> 失败</span>}</summary>
        {entry.thought && <p>{entry.thought}</p>}
        {entry.input && <pre>{entry.input}</pre>}
        <pre>{entry.observation}</pre>
      </details>)}
    </div>)}
  </div>;
}
