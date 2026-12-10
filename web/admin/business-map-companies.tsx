import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Switch } from "@/web/shared/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/web/shared/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/web/shared/ui/tooltip";
import { Button } from "@/web/shared/ui/button";
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Warning as AlertTriangle, ArrowDown2 as ChevronDown, ArrowLeft2 as ChevronLeft, ArrowRight2 as ChevronRight, Refresh as RefreshCw, Search, SliderHorizontal as SlidersHorizontal } from "reicon-react";
import type { BusinessMapCompanies, BusinessMapCompany, BusinessMapDirectory, DirectoryCompany } from '@/src/api/admin/types/business-map-admin';
import { FEATURES, LAYER_REQUIRES, LAYERS, type Feature, type Layer } from '@/src/foundation/policy/features-contract';
import { layersAbove } from '@/src/foundation/policy/features-runtime';
import { adminApi, AdminApiError } from './admin-api';
import { pendingRequestId, completeRequestId } from './financial-maintenance-state';
import { financialDate } from './financial-update-history';
import { CompanyLogo } from '@/web/shared/company-logo';
import { runElapsed, runView } from './run-progress';
import { ValuationInputs } from './valuation-inputs';
import { CompanyUsage } from './company-usage';
import { CompanyReports } from './company-reports';
import { useOnReturn, usePageActive } from './admin-page';
import './business-map-companies.css';

const stages: Record<string,string> = {identify:'识别公司',waiting_issuer:'等待同公司任务',collect:'采集及核验最新财报',history:'补充季度历史',audit:'检查披露完整性',complete:'任务结束'};
/** The financial map's preparation in order (financial-maintenance-runner.ts); waiting for the issuer comes before all of it. */
const TASK_PHASES = ['identify','collect','history','audit'] as const;
/** Which run a feature's progress line belongs to, when the feature has more than one kind of run. */
const RUN_LABEL: Record<string,string> = {report:'文件摘要',items:'逐文件分析',explainer:'业务解读',tree:'业务脑图',valuation:'估值评估'};
const errors: Record<string,string> = {
  SEC_ISSUER_NOT_FOUND:'SEC 目录无此代码',
  SEC_ACCESS_PAUSED:'SEC 访问受限 · 退避重试',
  SOURCE_TEMPORARILY_UNAVAILABLE:'来源不可读',
  SEC_FACT_FORMAT_UNSUPPORTED:'事实格式不受支持',
  NO_SUPPORTED_FILINGS:'无可解析的定期报告或业绩披露',
  NO_ARCHIVED_DISCLOSURES:'无原始披露存档',
  RESTATEMENT_REVIEW_REQUIRED:'重述或口径变化 · 可比期间待核验',
  LATEST_PERIOD_NOT_COLLECTED:'最新披露期间未提取完整',
  REVENUE_BREAKDOWN_NOT_VERIFIED:'业务收入拆分未核验',
  PREPARING:'准备中',
  MISSING_TWO_QUARTERS:'缺少两个相邻季度的完整数据',
  MISSING_DISCLOSURE:'利润、费用或收入来源缺失',
  INCOMPARABLE_QUARTERS:'相邻季度口径可比性未核验',
  UNBALANCED_STATEMENT:'报表勾稽未通过',
  NO_DIRECT_COMPARABLE_QUARTER:'无可直接提取的季度数据',
  NO_QUARTERLY_PERIOD:'未披露独立季度，无法比较',
  SEC_DOCUMENT_TOO_LARGE:'申报文件超过 20 MB',
  NEWER_PUBLICATION_CURRENT:'已有更新的发布',
  INVALID_PAYLOAD:'已发布数据未通过当前校验',
  MAINTENANCE_STOPPED:'维护任务已停止',
  WORKFLOW_STATUS_UNAVAILABLE:'分析状态不可读',
  CONFLICTING_REVENUE_ELIMINATIONS:'收入抵销数值互相矛盾',
  CONFLICTING_SEGMENT:'分部数值互相矛盾',
  CONFLICTING_CORPORATE_REVENUE:'公司层面收入互相矛盾',
  CONFLICTING_RECONCILING_ITEMS:'调节项互相矛盾',
  AMBIGUOUS_REVENUE_AXIS:'收入拆分维度不明确',
  UNSUPPORTED_NUMBER_FORMAT:'数字格式不受支持',
  DOCUMENT_TOO_LARGE:'文件过大',
};
const active = new Set(['queued','running','cancel_requested']);
/** The four analysis layers: `map` as the data foundation, and three independent features above it. */
const LAYER_LABEL: Record<Layer,string> = {map:'财务报表',filings:'财报',tree:'公司业务',valuation:'估值评估'};
const FEATURE_LABEL: Record<Feature,string> = LAYER_LABEL;
const LAYER_HINT: Record<Layer,string> = {
  map:'利润、现金流、资产负债表与原始文件（其他功能的数据底座）',
  filings:'财报摘要、解读、报告与分析记忆',
  tree:'业务脑图、业务解读与业务指南',
  valuation:'公司估值评估报告与区间对比',
};
/** One problem per code: a filing's code (`<accession>:<code>`) joins the others of the same code, with its filing listed. */
function groupIssues(codes:string[]):Array<{code:string;label:string;filings:string[]}> {
  const groups=new Map<string,{code:string;label:string;filings:string[]}>();
  for(const raw of codes){
    const m=/^(\d{10}-\d{2}-\d{6}):(.+)$/.exec(raw),code=m?m[2]!:raw,group=groups.get(code)??{code,label:issueText(code),filings:[]};
    if(m)group.filings.push(m[1]!);
    groups.set(code,group);
  }
  return [...groups.values()];
}
function issueText(code:string) { const parts=code.split(':'); if(parts[0]==='UNSUPPORTED_SOURCE_FACTS')return `${parts[1]} 项事实格式不受支持`; if(parts[0]==='CONFLICTING_FACT'&&parts[1])return `${parts[1]} 数值互相矛盾`; return errors[code] ?? (parts.length>1&&errors[parts.at(-1)!]?`${parts[0]}：${errors[parts.at(-1)!]}`:code); }
function storage() { try { return window.sessionStorage; } catch { return undefined; } }

export function BusinessMapCompanies({onUnauthorized,onAuthenticated,companyTicker,onOpenCompany}:{onUnauthorized:()=>void;onAuthenticated:()=>void;companyTicker?:string;onOpenCompany?:(ticker:string)=>void}) {
  const [data,setData]=useState<BusinessMapCompanies|null>(null);
  // The directory: every listed issuer, paged and searched on the server; by default the companies with layer 1 on.
  const [directory,setDirectory]=useState<BusinessMapDirectory|null>(null);
  const [query,setQuery]=useState(()=>companyTicker??""),[typed,setTyped]=useState(query);
  const [scope,setScope]=useState<'on'|'scheduled'|'all'>('on'),[page,setPage]=useState(1);
  const [loadError,setLoadError]=useState('');
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(''),[refresh,setRefresh]=useState(0);
  const lock=useRef(false),pending=useRef(new Set<string>()),switched=useRef(0),callbacks=useRef({onUnauthorized,onAuthenticated});
  const pendingMap=useRef(new Set<string>());
  // Messages float over the page and leave on their own, so nothing below them moves.
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),2500);return()=>clearTimeout(timer);},[notice]);
  useEffect(()=>{if(!error)return;const timer=setTimeout(()=>setError(''),6000);return()=>clearTimeout(timer);},[error]);
  useEffect(()=>{callbacks.current={onUnauthorized,onAuthenticated};},[onUnauthorized,onAuthenticated]);
  const unauthorized=useCallback(()=>callbacks.current.onUnauthorized(),[]);
  useEffect(()=>{const timer=setTimeout(()=>{setQuery(typed.trim());setPage(1);},250);return()=>clearTimeout(timer);},[typed]);
  useEffect(()=>{
    const controller=new AbortController(),started=switched.current;
    void adminApi<BusinessMapCompanies>('business-map/companies',{signal:controller.signal}).then(result=>{
      // A read that started before a switch moved would flip it back; the next read picks the switch up.
      if(controller.signal.aborted||pending.current.size||pendingMap.current.size||switched.current!==started)return;setData(result);setLoadError('');callbacks.current.onAuthenticated();
    }).catch(err=>{if(controller.signal.aborted)return;if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();else setLoadError(err.message);});
    return ()=>controller.abort();
  },[refresh]);
  useEffect(()=>{
    const controller=new AbortController(),started=switched.current;
    const params=new URLSearchParams({filter:query?'all':scope,page:String(page)});if(query)params.set('q',query);
    void adminApi<BusinessMapDirectory>(`business-map/directory?${params}`,{signal:controller.signal}).then(result=>{
      if(controller.signal.aborted||pending.current.size||pendingMap.current.size||switched.current!==started)return;setDirectory(result);
    }).catch(err=>{if(controller.signal.aborted)return;if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();else setLoadError(err.message);});
    return ()=>controller.abort();
  },[query,scope,page,refresh]);
  // Every five seconds while a company is being prepared or a layer runs, every thirty otherwise: the list is a heavy read.
  const working=!!data?.companies.some(c=>(c.task&&active.has(c.task.status))||(c.collection&&['queued','running','retry'].includes(c.collection.status))||FEATURES.some(f=>c.features[f].run !== null));
  const shown=usePageActive();
  useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden&&shown.current&&!lock.current&&!pending.current.size&&!pendingMap.current.size)setRefresh(n=>n+1);},working?5000:30000);return()=>clearInterval(timer);},[working,shown]);
  useOnReturn(()=>{if(!lock.current&&!pending.current.size&&!pendingMap.current.size)setRefresh(n=>n+1);});
  /** Layer 1 (`map`) on or off for a company, or its financial map prepared again (enabled undefined). */
  async function mutate(symbol:string,enabled?:boolean) {
    if(lock.current||pendingMap.current.has(symbol)||[...pending.current].some(k=>k.startsWith(`${symbol}:`)))return;
    if(enabled===false&&!window.confirm(`关闭 ${symbol} 的财务报表？财报、公司业务与估值评估也将关闭。`))return;
    lock.current=true;pendingMap.current.add(symbol);setBusy(symbol);setError('');setNotice('');
    const key=`business-map:${symbol}:${enabled??'prepare'}`,requestId=pendingRequestId(key,storage());
    try {
      await adminApi(enabled===undefined?`financials/companies/${symbol}/actions`:`business-map/companies/${symbol}`,{
        method:'POST',headers:{'idempotency-key':requestId},body:JSON.stringify(enabled===undefined?{action:'extract',requestId}:{enabled,requestId})});
      completeRequestId(key,storage());switched.current++;
      if(enabled!==undefined){
        setDirectory(d=>d&&{...d,rows:d.rows.map(r=>r.ticker!==symbol?r:{...r,layers:enabled?{...r.layers,map:true}:{...r.layers,map:false,...Object.fromEntries(FEATURES.map(f=>[f,false]))} as Record<Layer,boolean>})});
        setData(d=>d&&{...d,companies:d.companies.map(c=>c.ticker!==symbol?c:{...c,dataEnabled:enabled,...(enabled?{}:{features:Object.fromEntries(FEATURES.map(f=>[f,{...c.features[f],on:false}])) as BusinessMapCompany['features']})})});
      }
      setRefresh(n=>n+1);
      setNotice(enabled===false?`${symbol} 已关闭`:enabled===true?`${symbol} 已开启财务报表`:`${symbol} 重新准备已提交`);
    } catch(err) {
      if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();
      else setError((err as Error).message);
      if(err instanceof AdminApiError&&err.status>=400&&err.status<500)completeRequestId(key,storage());
    } finally {lock.current=false;pendingMap.current.delete(symbol);setBusy('');}
  }
  /**
   * One feature switch for one company, or its global generation switch (symbol null). The switch moves at once (closing
   * a layer closes any dependents in `layersAbove`); a refused request puts it back and says why. The regular refresh brings run states.
   */
  async function switchFeature(symbol:string|null,feature:Feature,on:boolean) {
    const key=`${symbol??'*'}:${feature}`;
    if(pending.current.has(key)||(symbol&&pendingMap.current.has(symbol)))return;
    const row=symbol?directory?.rows.find(r=>r.ticker===symbol):null,below=LAYER_REQUIRES[feature]!;
    if(symbol&&on&&row&&!row.layers[below]){setError(`请先开启该公司的${LAYER_LABEL[below]}`);return;}
    const before={data,directory};
    pending.current.add(key);switched.current++;setError('');
    setData(d=>d&&applySwitch(d,symbol,feature,on));
    if(symbol)setDirectory(d=>d&&{...d,rows:d.rows.map(r=>r.ticker!==symbol?r:{...r,layers:applyLayers(r.layers,feature,on)})});
    try {await adminApi(symbol?`business-map/companies/${symbol}/features/${feature}`:`business-map/features/${feature}`,{method:'POST',body:JSON.stringify({on})});}
    catch(err){
      setData(d=>d&&before.data?restoreSwitch(d,before.data,symbol,feature,on):d);
      if(symbol)setDirectory(d=>{
        const old=before.directory?.rows.find(r=>r.ticker===symbol);
        if(!d||!old)return d;
        const affected:Layer[]=[feature,...(on?[]:layersAbove(feature))];
        return {...d,rows:d.rows.map(r=>r.ticker!==symbol?r:{...r,layers:{...r.layers,...Object.fromEntries(affected.map(layer=>[layer,old.layers[layer]]))}})};
      });
      if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();else setError((err as Error).message);
    }
    finally {pending.current.delete(key);setRefresh(n=>n+1);}
  }
  /** The project's scheduled-analysis switch, or one company's own (symbol given), which decides for it whatever the project's says. */
  async function switchScheduledAnalysis(symbol:string|null,on:boolean) {
    const key=`scheduled-analysis:${symbol??'*'}`;
    if(!data||pending.current.has(key)||pending.current.has('scheduled-analysis:*')||symbol===null&&[...pending.current].some(k=>k.startsWith('scheduled-analysis:')))return;
    const before=data;
    const affected=new Map(before.companies.filter(c=>symbol?c.ticker===symbol:c.scheduledAnalysis===before.scheduledAnalysis).map(c=>[c.ticker,c.scheduledAnalysis]));
    pending.current.add(key);switched.current++;setError('');
    // A company without a switch of its own follows the project's; the next read says which those are.
    setData(d=>d&&(symbol?{...d,companies:d.companies.map(c=>c.ticker!==symbol?c:{...c,scheduledAnalysis:on})}:{...d,scheduledAnalysis:on,companies:d.companies.map(c=>c.scheduledAnalysis===d.scheduledAnalysis?{...c,scheduledAnalysis:on}:c)}));
    try {await adminApi('business-map/scheduled-analysis',{method:'POST',body:JSON.stringify(symbol?{on,ticker:symbol}:{on})});}
    catch(err){
      setData(d=>d&&{...d,...(!symbol?{scheduledAnalysis:before.scheduledAnalysis}:{}),companies:d.companies.map(c=>affected.has(c.ticker)?{...c,scheduledAnalysis:affected.get(c.ticker)!}:c)});
      if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();else setError((err as Error).message);
    }
    finally {pending.current.delete(key);setRefresh(n=>n+1);}
  }
  async function judge(symbol:string) {
    if(lock.current)return;lock.current=true;setBusy(symbol);setError('');setNotice('');
    try {await adminApi(`business-map/companies/${symbol}/presentation`,{method:'POST',body:'{}'});setRefresh(n=>n+1);setNotice(`${symbol} 重新判定已提交`);}
    catch(err){if(err instanceof AdminApiError&&err.status===401)callbacks.current.onUnauthorized();else setError((err as Error).message);}
    finally {lock.current=false;setBusy('');}
  }
  const details=new Map(data?.companies.map(c=>[c.ticker,c])??[]);
  const rows=(directory?.rows??[]).filter(row=>!companyTicker||row.ticker===companyTicker);
  const scopedRow=companyTicker ? rows[0] : undefined;
  const scopedCompany=companyTicker ? details.get(companyTicker) : undefined;
  const scopedLayers=scopedRow ? (scopedCompany ? displayedLayers(scopedRow.layers,scopedCompany) : scopedRow.layers) : undefined;
  const globalPaused=data?FEATURES.filter(f=>!data.generation[f]).length+(data.scheduledAnalysis?0:1):0;
  return <section className="bm-admin" aria-label="公司">
    {!companyTicker && <header className="ra-page-header bm-directory-toolbar shrink-0">
      <label className="bm-admin-search"><span className="bm-admin-sr">搜索公司</span><span className="ra-search bm-admin-query"><Search size={18} strokeWidth={1.5}/><input aria-label="搜索公司" placeholder="代码或公司名" value={typed} onChange={e=>setTyped(e.target.value.toUpperCase())}/></span></label>
      <div className="bm-admin-filter">
        <div className="bm-admin-scope" role="group" aria-label="范围">
          <button aria-pressed={!query&&scope==='on'} disabled={!!query} onClick={()=>{setScope('on');setPage(1);}}>已开启</button>
          <button aria-pressed={!query&&scope==='scheduled'} disabled={!!query} onClick={()=>{setScope('scheduled');setPage(1);}}>定时分析</button>
          <button aria-pressed={!!query||scope==='all'} disabled={!!query} onClick={()=>{setScope('all');setPage(1);}}>全部美股</button>
        </div>
        <GlobalControls data={data} pausedCount={globalPaused} onFeature={(f,on)=>void switchFeature(null,f,on)} onScheduled={on=>void switchScheduledAnalysis(null,on)}/>
        <span>{directory?`${directory.total.toLocaleString('en-US')} 家`:''}</span>
        <button className="ra-icon-button" onClick={()=>setRefresh(n=>n+1)} disabled={!!busy} aria-label="刷新"><RefreshCw size={18} strokeWidth={1.5}/></button>
      </div>
    </header>}
    {createPortal(<div className="bm-toasts" aria-live="polite">{notice&&<p className="bm-toast" role="status">{notice}</p>}{(error||loadError)&&<p className="bm-toast" data-tone="error" role="alert">{error||loadError}</p>}</div>,document.body)}
    {!companyTicker&&data&&!data.automaticCollection&&<p className="bm-admin-warning">自动采集已暂停</p>}
    {!companyTicker&&data&&FEATURES.some(f=>!data.generation[f])&&<p className="bm-admin-warning">{FEATURES.filter(f=>!data.generation[f]).map(f=>FEATURE_LABEL[f]).join('、')}生成已全局暂停</p>}
    <p className="bm-admin-sr" id="bm-switch-guide">财务报表为各公司的数据底座；开启财务报表后，财报、公司业务、估值评估可按公司分别独立开关；关闭财务报表会同时关闭该公司的其余功能。全局自动生成与定时分析开关位于顶部全局控制菜单。</p>
    {!directory&&!loadError&&<div className="bm-admin-loading" role="status"><span>加载公司</span>{Array.from({length:6},(_,i)=><div key={i} aria-hidden="true"/>)}</div>}
    {companyTicker&&scopedRow&&scopedLayers&&<div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex min-w-0 items-center gap-2"><CompanyLogo symbol={scopedRow.ticker}/><strong>{scopedRow.name || scopedRow.ticker}</strong></div>
        <div className="bm-company-switches" role="group" aria-label={`${scopedRow.ticker} 功能开关`}>
          {LAYERS.map(layer => {
            const inputId = `bm-scoped-${scopedRow.ticker}-${layer}`;
            const tag = layerTag(layer, scopedCompany);
            return <div key={layer} className="bm-company-switch-item">
              <label htmlFor={inputId}>{LAYER_LABEL[layer]}</label>
              {tag && <span className="bm-layer-tag" data-tone={tag.tone}>{tag.label}</span>}
              <LayerSwitchControl
                id={inputId}
                ticker={scopedRow.ticker}
                layer={layer}
                layers={scopedLayers}
                company={scopedCompany}
                disabled={!!busy}
                onMap={on => void mutate(scopedRow.ticker, on)}
                onFeature={(feature, on) => void switchFeature(scopedRow.ticker, feature, on)}
              />
            </div>;
          })}
        </div>
        {scopedCompany&&scopedLayers.map&&<>
          <label className="flex items-center gap-2 text-sm"><span>定时分析</span><Switch checked={scopedCompany.scheduledAnalysis} disabled={!!busy} onCheckedChange={on=>void switchScheduledAnalysis(scopedCompany.ticker,on)}/></label>
          <Button variant="outline" size="sm" disabled={!!busy||!!scopedCompany.task&&active.has(scopedCompany.task.status)} onClick={()=>void mutate(scopedCompany.ticker)}>{scopedCompany.task&&active.has(scopedCompany.task.status)?'准备中':'重新准备'}</Button>
        </>}
      </div>
      {scopedCompany&&<CompanyDetails company={scopedCompany} busy={!!busy} onUnauthorized={unauthorized} onJudge={()=>void judge(scopedCompany.ticker)}/>}
    </div>}
    {!companyTicker&&rows.length>0&&<div className="min-w-0" tabIndex={0} role="region" aria-label="公司功能管理" aria-describedby="bm-switch-guide"><Table className="bm-company-table min-w-[56rem] [&_td:last-child]:text-right [&_th:last-child]:text-right">
      <TableHeader className="sticky top-0 z-10 bg-background"><TableRow>
        <TableHead scope="col" className="bm-company-col">公司</TableHead>
        {LAYERS.map(layer=>{
          const paused=layer!=='map'&&!!data&&!data.generation[layer];
          return <TableHead scope="col" key={layer} className="text-center">
            <Tooltip><TooltipTrigger asChild>
              <span className="bm-layer-head" tabIndex={0}>{LAYER_LABEL[layer]}{paused&&<i className="bm-layer-paused-dot" aria-label="全局自动生成已暂停"/>}</span>
            </TooltipTrigger><TooltipContent>{LAYER_HINT[layer]}{paused?'（全局自动生成已暂停）':''}</TooltipContent></Tooltip>
          </TableHead>;
        })}
        <TableHead scope="col" className="text-center">定时分析</TableHead>
        <TableHead scope="col">操作</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(row=>{
        const company=details.get(row.ticker);
        const activeLayers=company?displayedLayers(row.layers,company):row.layers;
        return <DirectoryRow
          key={row.ticker}
          row={row}
          company={company}
          layers={activeLayers}
          busy={!!busy}
          onMap={on=>void mutate(row.ticker,on)}
          onFeature={(feature,on)=>void switchFeature(row.ticker,feature,on)}
          onPrepare={()=>void mutate(row.ticker)}
          onScheduled={on=>void switchScheduledAnalysis(row.ticker,on)}
          onOpen={onOpenCompany?()=>onOpenCompany(row.ticker):undefined}
        />;
      })}</TableBody>
    </Table></div>}
    {directory&&!rows.length&&<div className="ra-empty" role="status"><Search size={18} strokeWidth={1.5} aria-hidden="true"/><h3>{companyTicker?'暂无公司数据':scope==='scheduled'&&!query?'暂无开启定时分析的公司':'无匹配公司'}</h3></div>}
    {!companyTicker&&directory&&directory.pages>1&&<nav className="bm-admin-pages" aria-label="分页">
      <button className="ra-icon-button" aria-label="上一页" disabled={page<=1} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={18} strokeWidth={1.5}/></button>
      <span className="ra-mono">{directory.page} / {directory.pages}</span>
      <button className="ra-icon-button" aria-label="下一页" disabled={page>=directory.pages} onClick={()=>setPage(p=>p+1)}><ChevronRight size={18} strokeWidth={1.5}/></button>
    </nav>}
  </section>;
}
/** Project-wide switches moved out of the table header into a single toolbar menu. */
function GlobalControls({data,pausedCount,onFeature,onScheduled}:{data:BusinessMapCompanies|null;pausedCount:number;onFeature:(f:Feature,on:boolean)=>void;onScheduled:(on:boolean)=>void}) {
  const [open,setOpen]=useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button variant="outline" size="sm" disabled={!data}>
    <SlidersHorizontal size={18} strokeWidth={1.5} aria-hidden="true"/>
    <span>全局控制</span>
    {pausedCount>0&&<span className="bm-global-badge" title={`${pausedCount} 项全局开关已暂停`}>{pausedCount}</span>}
    <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true"/>
  </Button></PopoverTrigger><PopoverContent align="end" className="shadow-none">
    <div className="bm-popover-section">
      <div className="bm-popover-title">自动生成（全部公司）</div>
      {FEATURES.map(f=>{const on=!!data?.generation[f];return <div key={f} className="bm-popover-row">
        <div><strong>{FEATURE_LABEL[f]}</strong></div>
        <Switch checked={on} aria-label={`${FEATURE_LABEL[f]}自动生成（全部公司）`} onCheckedChange={() => onFeature(f,!on)}/>
      </div>;})}
    </div>
    <div className="bm-popover-section">
      <div className="bm-popover-title">运行入口（全部公司）</div>
      <div className="bm-popover-row">
        <div><strong>定时分析</strong></div>
        <Switch checked={!!data?.scheduledAnalysis} aria-label="定时分析（全部公司）" onCheckedChange={() => onScheduled(!data?.scheduledAnalysis)}/>
      </div>
    </div>
  </PopoverContent></Popover>;
}

function layerTag(layer:Layer,company?:BusinessMapCompany):{tone:'failed'|'run'|'queued';label:string}|null {
  const feat=layer!=='map'?company?.features[layer]:undefined;
  const status=company?.layerStatuses?.[layer];
  if(feat?.failure||status?.code==='failed')return {tone:'failed',label:'失败'};
  if(status?.code==='running'||feat?.run==='running')return {tone:'run',label:'运行中'};
  if(status?.code==='queued'||feat?.run==='queued')return {tone:'queued',label:'排队中'};
  return null;
}

function LayerSwitchControl({id,ticker,layer,layers,company,disabled,onMap,onFeature}:{id?:string;ticker:string;layer:Layer;layers:Record<Layer,boolean>;company?:BusinessMapCompany;disabled:boolean;onMap:(on:boolean)=>void;onFeature:(feature:Feature,on:boolean)=>void}) {
  const checked=layers[layer];
  const below=LAYER_REQUIRES[layer];
  const blocked=!checked&&!!below&&!layers[below];
  const feat=layer!=='map'?company?.features[layer]:undefined;
  const status=company?.layerStatuses?.[layer];
  const failed=!!feat?.failure||status?.code==='failed';
  const tip=blocked
    ? `请先开启${LAYER_LABEL[below!]}`
    : feat?.failure
      ? `失败${feat.failure.detail?`：${feat.failure.detail}`:''}（重新开启即可重试）`
      : status
        ? `${LAYER_LABEL[layer]}：${status.label}`
        : `${LAYER_LABEL[layer]}：${checked?'已开启':'未开启'}`;
  return <Tooltip>
    <TooltipTrigger asChild>
      <span className="inline-flex">
        <Switch
          id={id}
          className="bm-layer-switch"
          checked={checked}
          disabled={disabled||blocked}
          data-failed={failed||undefined}
          aria-label={`${ticker} ${LAYER_LABEL[layer]}`}
          onCheckedChange={on=>layer==='map'?onMap(on):onFeature(layer,on)}
        />
      </span>
    </TooltipTrigger>
    <TooltipContent>{tip}</TooltipContent>
  </Tooltip>;
}

function DirectoryRow({row,company,layers,busy,onMap,onFeature,onPrepare,onScheduled,onOpen}:{row:DirectoryCompany;company?:BusinessMapCompany;layers:Record<Layer,boolean>;busy:boolean;onMap:(on:boolean)=>void;onFeature:(feature:Feature,on:boolean)=>void;onPrepare:()=>void;onScheduled:(on:boolean)=>void;onOpen?:()=>void}) {
  const running=!!company?.task&&active.has(company.task.status);
  const subtitle=company
    ? (company.name&&company.name!==company.ticker?company.name:'')
    : `${row.name}${row.classes.length?` · ${row.classes.join(' ')}`:''}`;
  return <TableRow aria-label={company&&layers.map?`${row.ticker} 数据准备`:row.ticker}>
    <TableHead scope="row" className="bm-company-col h-auto py-2 font-normal">
      <div className="bm-admin-company-cell">
        <CompanyLogo symbol={row.ticker}/>
        <span className="bm-admin-name">
          {onOpen ? <><strong className="ra-mono hidden md:inline">{row.ticker}</strong><Button variant="link" size="sm" className="ra-mono h-auto p-0 md:hidden" aria-label={`查看 ${row.ticker}`} onClick={onOpen}>{row.ticker}</Button></> : <strong className="ra-mono">{row.ticker}</strong>}
          {subtitle&&<small>{subtitle}</small>}
        </span>
      </div>
    </TableHead>
    {LAYERS.map(layer=>{
      const tag=layerTag(layer,company);
      return <TableCell key={layer} className="text-center">
        <div className="bm-layer-cell">
          <LayerSwitchControl
            ticker={row.ticker}
            layer={layer}
            layers={layers}
            company={company}
            disabled={busy}
            onMap={onMap}
            onFeature={onFeature}
          />
          {tag&&<span className="bm-layer-tag" data-tone={tag.tone}>{tag.label}</span>}
        </div>
      </TableCell>;
    })}
    <TableCell className="text-center">
      {company&&layers.map
        ? <Switch checked={company.scheduledAnalysis} disabled={busy} aria-label={`${row.ticker} 定时分析`} onCheckedChange={onScheduled}/>
        : <span className="bm-admin-dash">—</span>}
    </TableCell>
    <TableCell>
      <div className="bm-admin-actions">
        {onOpen&&<Button variant="ghost" size="sm" className="hidden md:inline-flex" onClick={onOpen}>查看公司</Button>}
        {company&&layers.map&&<Button variant="outline" size="sm" disabled={busy||running} onClick={onPrepare}>{running?'准备中':'重新准备'}</Button>}
      </div>
    </TableCell>
  </TableRow>;
}

/** Layer switches after one moved: closing a layer closes any dependents in `layersAbove`. */
function applyLayers(layers:Record<Layer,boolean>,feature:Feature,on:boolean):Record<Layer,boolean> {
  return {...layers,[feature]:on,...(on?{}:Object.fromEntries(layersAbove(feature).map(l=>[l,false])))};
}
const coverage=(q:NonNullable<BusinessMapCompany['publication']['revenueCoverage']>[number])=>q.status==='verified'?`${q.segments} 个分部已核验${q.adjustments?` · ${q.adjustments} 项调节已对账`:''}`:q.status==='single_segment'?'单一报告部门':'仅合并收入 · 拆分待核验';
const presentationSource:Record<string,string>={calculation:'申报计算链',statement:'报表行',profile:'模型判定（算术核验）',degraded:'未拆分（合计）'};
const lineName:Record<string,string>={revenue:'营收',cost:'营业成本',gross:'毛利',research:'研发费用',sales:'销售费用',administration:'管理费用',operatingExpenses:'营业费用',operating:'营业利润',other:'营业外收支',pretax:'税前利润',tax:'所得税',net:'净利润'};
const taskStatus:Record<string,string>={succeeded:'已完成',partial:'部分完成',failed:'失败',cancelled:'已停止'};

/** A scan's progress as a labelled bar. */
function Meter({label,completed,total,done=false}:{label:string;completed:number;total:number;done?:boolean}) {
  // A scan that stopped once the newest pair verified is finished, not two tenths done.
  return <div className="bm-meter" data-done={done||undefined}><span>{label}</span><b>{done?`已完成 · 读取 ${completed} 份`:`${completed}/${total}`}</b><progress aria-label={label} value={done?1:completed} max={done?1:Math.max(total,1)}/></div>;
}
/** Ordered phases as a chain of named steps: the phases before `current` done, `current` in progress. */
function Phases({phases,current,label}:{phases:readonly string[];current:number;label:string}) {
  return <ol className="bm-chain" aria-label={label}>
    {phases.map((p,i)=><li key={p} data-state={i<current?'done':i===current?'current':undefined} aria-current={i===current?'step':undefined}>{p}</li>)}
  </ol>;
}
/** One run in flight as a line: what runs, its phases, the phase and step it is on, how many steps and how long. */
function RunProgress({run,name}:{run:BusinessMapCompany['features'][Feature]['progress'][number];name:string}) {
  const view=runView(run),phase=view.phases[view.current];
  return <div className="bm-run" role="listitem">
    <span>{name}</span>
    <Phases phases={view.phases} current={view.current} label={`${name} 进度`}/>
    <p>{view.step&&view.step!==phase?view.step:phase}</p>
    <small>{run.status==='waiting'?'等待中 · ':''}{view.steps?`${view.steps} 步 · `:''}已运行 {runElapsed(run)}</small>
  </div>;
}
/** The financial map's own preparation as the same line, with the current phase's count. */
function TaskProgress({task}:{task:NonNullable<BusinessMapCompany['task']>}) {
  const current=Math.max(0,TASK_PHASES.indexOf(task.stage as typeof TASK_PHASES[number]));
  return <div className="bm-run" role="listitem">
    <span>财务报表</span>
    <Phases phases={TASK_PHASES.map(s=>stages[s]!)} current={task.stage==='waiting_issuer'?-1:current} label="财务报表进度"/>
    <p>{task.stage==='waiting_issuer'?stages.waiting_issuer:stages[task.stage]??task.stage}{task.progress.total>0&&<span className="ra-mono">{task.progress.completed}/{task.progress.total}</span>}</p>
    <small>已运行 {runElapsed({startedAt:task.createdAt,updatedAt:task.updatedAt})}</small>
  </div>;
}
/** Per-document notes from a scan (a filing without a quarter, a fact format the reader skips): not problems with the data. */
const NOTE=/^(?:\d{10}-\d{2}-\d{6}:)?(?:NO_DIRECT_COMPARABLE_QUARTER|NO_QUARTERLY_PERIOD|RESTATEMENT_REVIEW_REQUIRED)$|^UNSUPPORTED_SOURCE_FACTS:/;

/** The list with one switch moved: a company's feature (closing it closes any dependents) or a global one. */
function applySwitch(d:BusinessMapCompanies,symbol:string|null,feature:Feature,on:boolean):BusinessMapCompanies {
  if(!symbol)return {...d,generation:{...d.generation,[feature]:on}};
  // Optimistically move only the switch (and clear failure on retry); task states are replaced by the next server response.
  const moved=(f:BusinessMapCompany['features'][Feature],value:boolean)=>({...f,on:value,...(value?{failure:null}:{})});
  const closed=on?[]:layersAbove(feature).filter((l):l is Feature=>l!=='map');
  return {...d,companies:d.companies.map(c=>c.ticker!==symbol?c:{...c,features:{...c.features,[feature]:moved(c.features[feature],on),
    ...Object.fromEntries(closed.map(l=>[l,moved(c.features[l],false)]))}})};
}

/** A refused request restores only the switches it moved; other companies and controls keep their latest state. */
function restoreSwitch(d:BusinessMapCompanies,before:BusinessMapCompanies,symbol:string|null,feature:Feature,on:boolean):BusinessMapCompanies {
  if(!symbol)return {...d,generation:{...d.generation,[feature]:before.generation[feature]}};
  const old=before.companies.find(c=>c.ticker===symbol);
  if(!old)return d;
  const affected=[feature,...(on?[]:layersAbove(feature))] as Feature[];
  return {...d,companies:d.companies.map(c=>c.ticker!==symbol?c:{...c,features:{...c.features,...Object.fromEntries(affected.map(f=>[f,old.features[f]]))}})};
}

function displayedLayers(layers:Record<Layer,boolean>, company:BusinessMapCompany):Record<Layer,boolean> {
  return {...layers,...(company.dataEnabled===layers.map?Object.fromEntries(FEATURES.map(f=>[f,company.features[f].on])):{})};
}

function CompanyDetails({company:c,busy,onJudge,onUnauthorized}:{company:BusinessMapCompany;busy:boolean;onJudge:()=>void;onUnauthorized:()=>void}) {
  const running=!!c.task&&active.has(c.task.status);
  const ready=c.publication.status==='ready';
  const revenuePending=c.publication.revenueCoverage?.some(q=>q.status==='unverified');
  // A maintenance task's findings count while it is the latest work on the company; a later collection supersedes them.
  const taskCurrent=!!c.task&&(active.has(c.task.status)||!c.collection||c.task.updatedAt>=c.collection.updatedAt);
  const taskIssues=taskCurrent?[...(c.task?.issues??[]),...(c.task?.errorCode?[c.task.errorCode]:[])]:[];
  const notes=taskIssues.filter(code=>NOTE.test(code));
  const issues=[...new Set([...(revenuePending?['REVENUE_BREAKDOWN_NOT_VERIFIED']:[]),...taskIssues.filter(code=>!NOTE.test(code)),...(c.collection?.status==='succeeded'?[]:c.collection?.reasons??[]),...(!ready||c.publication.outdated?c.publication.reasons:[])])].filter(s=>s!=='PREPARING');
  const skipped=notes.filter(code=>!code.startsWith('UNSUPPORTED_SOURCE_FACTS:')).length,unsupported=notes.filter(code=>code.startsWith('UNSUPPORTED_SOURCE_FACTS:')).reduce((n,code)=>n+Number(code.split(':')[1]??0),0);
  const problems=groupIssues(issues);
  const runs=FEATURES.flatMap(feature=>(c.features[feature].progress??[]).map((run,_,all)=>({feature,run,count:all.length})));
  return <div className="bm-detail" aria-label="公司详情">
      <CompanyUsage ticker={c.ticker} onUnauthorized={onUnauthorized} rows={LAYERS.map(layer => ({ layer, label: LAYER_LABEL[layer], state: c.layerStatuses?.[layer] }))}/>
      {(running&&c.task||runs.length>0)&&<div className="bm-progress" role="list" aria-label="进行中">
        {running&&c.task&&<TaskProgress task={c.task}/>}
        {runs.map(({feature,run,count})=><RunProgress key={`${run.kind}:${run.startedAt}`} run={run} name={count>1||RUN_LABEL[run.kind]!==FEATURE_LABEL[feature]?`${FEATURE_LABEL[feature]} · ${RUN_LABEL[run.kind]}`:FEATURE_LABEL[feature]}/>)}
      </div>}
      <header className="bm-detail-head">
        <div><span>可展示期间</span>{ready&&c.publication.periods.length?<ul className="bm-periods">{c.publication.periods.map(p=><li key={p}>{p}</li>)}</ul>:<em>—</em>}</div>
        {c.task&&!running&&<div><span>最近任务</span><em>{stages[c.task.stage]??c.task.stage}{taskStatus[c.task.status]?` · ${taskStatus[c.task.status]}`:''} · {financialDate(c.task.updatedAt)}</em></div>}
      </header>
      <div className="bm-rows" role="list" aria-label="生成状态与数据">
        <section role="listitem" className="bm-col"><h4>营收构成</h4><div>
          {c.publication.revenueCoverage?.length?<dl data-kind="periods">{c.publication.revenueCoverage.map(q=><div key={q.period} data-status={q.status}><dt>{q.period}</dt><dd>{coverage(q)}</dd></div>)}</dl>:<p className="bm-empty">无</p>}</div></section>
        <section role="listitem" className="bm-col"><h4>采集</h4><div>
          {running&&c.task&&<Meter label={stages[c.task.stage]??c.task.stage} completed={c.task.progress.completed} total={c.task.progress.total}/>}
          {!!c.collection?.total&&<Meter label="最新财报扫描" completed={c.collection.completed} total={c.collection.total} done={c.collection.status==='succeeded'}/>}
          {c.history&&<Meter label="历史披露扫描" completed={c.history.completed} total={c.history.total}/>}
          {!running&&!c.collection?.total&&!c.history&&<p className="bm-empty">无采集记录</p>}
          {(skipped>0||unsupported>0)&&<p className="bm-empty">{[skipped?`${skipped} 份文件无可提取的季度`:'',unsupported?`${unsupported} 项事实格式未读取`:''].filter(Boolean).join(' · ')}</p>}</div></section>
        <section role="listitem" className="bm-col"><h4>税前至净利润</h4><div>
          {c.presentation?.source?<>
            <span className="ra-badge" data-status={c.presentation.source==='degraded'?'caution':'reviewed'}>{presentationSource[c.presentation.source]}</span>
            {c.presentation.afterTax.length>0&&<dl>{c.presentation.afterTax.map(a=><div key={a.name}><dt>{a.name}</dt><dd className="ra-mono">{Number(a.value).toLocaleString('en-US')}</dd></div>)}</dl>}
            {c.presentation.basisChanges.length>0&&<p>重述项：{c.presentation.basisChanges.map(k=>lineName[k]??k).join('、')}</p>}
            {c.presentation.profile&&<p>模型判定：{c.presentation.profile.status==='verified'?'已核验':'未通过'} · {c.presentation.profile.attempts} 次{c.presentation.profile.issues.length>0&&<small>{c.presentation.profile.issues.slice(0,3).join('；')}</small>}</p>}
            {(c.presentation.source==='degraded'||c.presentation.profile)&&<button className="fm-button" disabled={busy} onClick={onJudge}>重新判定</button>}
          </>:<p className="bm-empty">暂无记录</p>}</div></section>
        <section role="listitem" className="bm-col" data-tone={problems.length?'caution':undefined}><h4>{problems.length>0&&<AlertTriangle size={18} strokeWidth={1.5} aria-hidden="true"/>}问题{problems.length?` · ${problems.length}`:''}</h4><div>
          {problems.length?<ul>{problems.map(p=><li key={p.code} title={p.code}>{p.label}{p.filings.length>0&&<small>{p.filings.length} 份文件 · {p.filings.join(', ')}</small>}</li>)}</ul>:<p className="bm-empty">无</p>}</div></section>
      </div>
      <CompanyReports ticker={c.ticker} onUnauthorized={onUnauthorized}/>
      <ValuationInputs ticker={c.ticker} onUnauthorized={onUnauthorized}/>
    </div>;
}
