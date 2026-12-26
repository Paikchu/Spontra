export const canonicalTicker=(ticker:string):string=>ticker.trim().toUpperCase().replaceAll('-','.');
export const TICKER_PATTERN=/^[A-Z][A-Z0-9.-]{0,11}$/;
export const normalizeTicker=(value:string|null|undefined):string=>{const ticker=canonicalTicker(String(value??''));return TICKER_PATTERN.test(ticker)?ticker:'';};
class TickerListError extends Error{
 readonly invalidEntries:string[];
 constructor(invalidEntries:string[]){super(`Ticker list contains invalid ticker(s): ${invalidEntries.join(', ')}`);this.invalidEntries=invalidEntries;this.name='TickerListError';}
}
export function tickerList(text:string|null|undefined):string[]{
 const entries=String(text??'').split(/[,\n]+/).map(s=>s.trim()).filter(Boolean).map(canonicalTicker);
 const invalid=entries.filter(t=>!TICKER_PATTERN.test(t));if(invalid.length)throw new TickerListError([...new Set(invalid)]);
 return [...new Set(entries)].sort();
}
export function aiIsEnabled(env:{SEC_AI_ENABLED?:string}):boolean{const value=env.SEC_AI_ENABLED?.trim().toLowerCase();if(value===undefined)return true;if(value==='true')return true;if(value==='false')return false;throw new Error('Invalid AI enable policy');}
export const dataTickers=(env:{SEC_DATA_TICKERS?:string}):Set<string>=>new Set(tickerList(env.SEC_DATA_TICKERS));
export const allowData=(tickers:ReadonlySet<string>,ticker:string)=>tickers.has(canonicalTicker(ticker));
