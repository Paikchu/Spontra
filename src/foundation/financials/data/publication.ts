import { AnalysisRequestError } from '../../../lib/errors.ts';
import {publicFlowSchema} from '../runtime/schema.ts';
import {edgarArchiveCik} from '../../sec-archive/sec-sources.ts';
import type {CompleteFlowPublication} from '../complete-business-flow-contract.ts';
import type {PublicBusinessFlow,FlowAmount,BusinessSegment} from '../business-flow-contract.ts';
import {checkCompleteFlow} from '../runtime/completeness.ts';
import {historyForIssuer,readRevenueHistory} from './history.ts';
import {historyFromSnapshot,mergeHistory,readHistory} from '../runtime/history.ts';
import type {RevenueHistoryQuarter} from '../revenue-history-contract.ts';
import { TICKER_PATTERN } from "../runtime/policy.ts";

type PublicationMetadataSource = {
  cik: string | null;
  currentPayload: string | null;
  publishedAt: string | null;
  historyPayload: string | null;
};

function readValidCurrentFlow(ticker: string, { currentPayload, cik }: PublicationMetadataSource) {
  if (!currentPayload) return null;
  try {
    const current = publicFlowSchema.parse(JSON.parse(currentPayload));
    if (!checkCompleteFlow(current).complete) return null;
    if (current.ticker === ticker) return current;
    return cik ? flowForIssuer(current, cik, ticker) : null;
  } catch {
    return null;
  }
}

function readOptionalHistory(ticker: string, { historyPayload, cik }: PublicationMetadataSource) {
  if (!cik || !historyPayload) return null;
  try {
    const candidate = historyForIssuer(JSON.parse(historyPayload), cik, ticker);
    return candidate ? readHistory(candidate, ticker) : null;
  } catch {
    return null;
  }
}

export function financialPublicationMetadata(ticker: string, source: PublicationMetadataSource) {
  const flow = readValidCurrentFlow(ticker, source);
  const history = readOptionalHistory(ticker, source);
  const periods = [...(flow?.quarters ?? []), ...(history?.quarters ?? [])]
    .map(quarter => quarter.periodEnd)
    .sort();
  const updates = [flow ? source.publishedAt ?? flow.fetchedAt : null, history?.updatedAt]
    .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return { latestPeriodEnd: periods.at(-1) ?? null, lastUpdatedAt: updates.at(-1) ?? null };
}

export async function readCompletePublication(db:D1Database,cik:string):Promise<CompleteFlowPublication>{
 const row=await db.prepare(`SELECT v.payload_json, v.version_id FROM financial_complete_current c JOIN financial_complete_versions v ON v.version_id=c.version_id WHERE c.cik=?`).bind(cik).first<{version_id:string;payload_json:string}>();
 const attempt=await db.prepare(`SELECT status,reasons_json,updated_at FROM financial_collection_jobs WHERE cik=? ORDER BY generation DESC LIMIT 1`).bind(cik).first<{status:string;reasons_json:string;updated_at:string}>();
 let flow:PublicBusinessFlow|null=null,invalid=false;
 if(row){try{const parsed=publicFlowSchema.safeParse(JSON.parse(row.payload_json));if(parsed.success&&checkCompleteFlow(parsed.data).complete)flow=parsed.data;else invalid=true;}catch{invalid=true;}}
 if(invalid){console.error(JSON.stringify({event:'published-snapshot-invalid',cik}));return {schemaVersion:'complete-business-flow.v1',status:'unavailable',flow:null,reasons:['INVALID_PAYLOAD'],outdated:false,lastAttemptAt:attempt?.updated_at??null};}
 return {...(row?.version_id ? { versionId: row.version_id } : {}),schemaVersion:'complete-business-flow.v1',status:flow?'ready':attempt?.status==='unavailable'?'unavailable':'preparing',flow,reasons:attempt&&attempt.status!=='succeeded'?JSON.parse(attempt.reasons_json):flow?[]:['MISSING_TWO_QUARTERS'],outdated:!!flow&&!!attempt&&attempt.status!=='succeeded',lastAttemptAt:attempt?.updated_at??null};
}

export async function readCompletePublicationForTicker(db:D1Database,ticker:string):Promise<CompleteFlowPublication>{
 ticker=ticker.trim().toUpperCase();if(!TICKER_PATTERN.test(ticker))throw new AnalysisRequestError('INVALID_TICKER','Invalid company ticker.');
 const resolved=await db.prepare(`SELECT COALESCE(
  (SELECT cik FROM financial_collection_jobs WHERE ticker=? ORDER BY generation DESC LIMIT 1),
  (SELECT v.cik FROM financial_complete_current c JOIN financial_complete_versions v ON v.version_id=c.version_id WHERE v.ticker=? ORDER BY v.generation DESC LIMIT 1),
  (SELECT substr(cache_key,length('sec:revenue-history:v1:')+1) FROM sec_cache
    WHERE cache_key >= 'sec:revenue-history:v1:' AND cache_key < 'sec:revenue-history:v1;' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.ticker') END=? LIMIT 1),
  (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.cik') END FROM sec_cache WHERE cache_key='admin:financial-issuer:'||?),
  (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.company.cik') END FROM sec_cache WHERE cache_key='sec:filings:'||?),
  (SELECT cik FROM sec_filings WHERE ticker=? AND cik IS NOT NULL LIMIT 1)
 ) cik`).bind(ticker,ticker,ticker,ticker,ticker,ticker).first<{cik:string|null}>();
 const identity=resolved?.cik!=null?{cik:resolved.cik}:null;
 const publication=await readFlowPublication(db,ticker,identity);
 const stored=identity?await readRevenueHistory(db,identity.cik,ticker).catch(()=>null):null;
 const anchors=(publication.flow?.quarters??[]).map(historyFromSnapshot).filter((q):q is RevenueHistoryQuarter=>q!==null);
 const history=stored||anchors.length?readHistory(mergeHistory(ticker,stored?.quarters??[],anchors,stored?.updatedAt??publication.flow?.fetchedAt??new Date().toISOString()),ticker):null;
 return {...publication,history};
}
async function readFlowPublication(db:D1Database,ticker:string,identity:{cik:string}|null):Promise<CompleteFlowPublication>{
 const current=identity?await readCompletePublication(db,identity.cik):null;
 if(current?.flow){
  if(current.flow.ticker===ticker)return current;
  const flow=flowForIssuer(current.flow,identity!.cik,ticker);
  return flow?{...current,flow}:{...current,status:'preparing',flow:null,reasons:['INVALID_SOURCE'],outdated:false};
 }
 return current??{schemaVersion:'complete-business-flow.v1',status:'preparing',flow:null,reasons:['MISSING_TWO_QUARTERS'],outdated:false,lastAttemptAt:null};
}

export function flowForIssuer(flow:PublicBusinessFlow,cik:string,ticker:string):PublicBusinessFlow|null{
 if(!/^\d{10}$/.test(cik)||Number(cik)<=0)return null;
 const sameIssuer=(value:string)=>edgarArchiveCik(value)===Number(cik);
 for(const quarter of flow.quarters){
  if(!quarter.sources.length||!quarter.sources.every(source=>sameIssuer(source.url)))return null;
  const sourceIds=new Set(quarter.sources.map(source=>source.id));
  const amounts:Array<FlowAmount|null|undefined>=Object.values(quarter.figures);
  const segments:BusinessSegment[]=[...quarter.segments,...(quarter.revenueBreakdowns??[]).flatMap(breakdown=>breakdown.nodes)];
  for(const segment of segments){
   if(!segment.sourceIds.every(id=>sourceIds.has(id)))return null;
   amounts.push(segment.revenue,...(segment.children??[]).map(child=>child.revenue));
  }
  amounts.push(...(quarter.revenueAdjustments??[]).map(component=>component.amount),...(quarter.expenseComponents??[]).map(component=>component.amount),...(quarter.otherComponents??[]).map(component=>component.amount));
  for(const amount of amounts){
   if(!amount)continue;
   if(amount.value!==null&&(!amount.sourceIds.length||!amount.lineage?.length))return null;
   if(!amount.sourceIds.every(id=>sourceIds.has(id))||!(amount.lineage??[]).every(lineage=>sameIssuer(lineage.url)))return null;
  }
 }
 return {...flow,ticker};
}
