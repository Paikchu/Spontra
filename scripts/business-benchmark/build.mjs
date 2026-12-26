import { build } from "esbuild";
import { builtinModules } from "node:module";
import { readFileSync } from "node:fs";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

export async function bundle() {
  const entry = `
    import { launchResearchRun, getResearchAgentStub } from "./src/agents/research/binding.ts";
    import { ResearchAgent as Core } from "./src/agents/research/agent.ts";
    export class ResearchAgent extends Core {
      async inspectDraft() {
        const read = async name => this.workspace.fs.readFile('/workspace/out/'+name, 'utf8').catch(() => '');
        return {body:await read('report.md'), drivers:await read('valuation-drivers.json')};
      }
    }
    export default {async fetch(req, env) {
      if(req.headers.get("x-local-run")!==env.RUN_NONCE) return new Response(null,{status:404});
      const { action, input } = await req.json();
      try {
        if (action === 'start') return Response.json(await launchResearchRun(env, input));
        const stub = await getResearchAgentStub(env, input.runId);
        if (action === 'draft') return Response.json(await stub.inspectDraft());
        return Response.json(await stub.reportState());
      } catch(e) { return Response.json({error:String(e),stack:e.stack}, {status:500}); }
    }}
  `;
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd() }, bundle:true, minify:true, write:false, format:"esm",
    platform:"neutral", target:"es2022", mainFields:["module","main"], conditions:["workerd","worker","browser"],
    loader:{".txt":"text"},external:["node:*","cloudflare:*",...builtinModules],
    define:{"process.env.NODE_ENV":'"production"'},
  });
  return result.outputFiles[0].text;
}

// No wrangler configuration, remote bindings, persistence, or externally accessible application endpoints.
export async function sandbox(script, model, item, outboundService) {
  const nonce=crypto.randomUUID();
  const mf=new Miniflare(convertV4MiniflareOptions({
    host:"127.0.0.1", workers:[{modules:true, script, compatibilityDate:"2026-12-08", compatibilityFlags:["nodejs_compat"],
    bindings:{RUN_NONCE:nonce,OPENROUTER_API_KEY:"local-proxy-only",DEEPSEEK_API_KEY:"frozen-search-only",SEC_AI_ENABLED:"true"},
    d1Databases:["DB"],r2Buckets:["SEC_FILINGS"],workerLoaders:{LOADER:{}},
    durableObjects:{RESEARCH_AGENTS:{className:"ResearchAgent",useSQLite:true}},
    outboundService}],
  }));
  try {
    const db = await mf.getD1Database("DB");
    const schema = name => readFileSync("migrations/"+name+".sql","utf8").replace(/^--.*$/gm,"");
    const statements = [
      schema("0089_research_agent_v2").split("DROP TABLE")[0],
      schema("0023_ai_usage"),schema("0011_web_search_cache"),schema("0019_pipeline_events").split("CREATE INDEX")[0],
      `ALTER TABLE ai_usage ADD COLUMN user_hash TEXT;
       ALTER TABLE ai_usage ADD COLUMN conversation_id TEXT;
       CREATE TABLE ai_providers(provider_id,display_name,base_url,api_key,default_analysis_model,default_reasoning_model,supported_efforts,default_effort,effort_source,provider_routing,is_active,enabled,sort_order,updated_at);
       CREATE TABLE sec_cache(cache_key,payload,fetched_at);
       CREATE TABLE sec_filings(filing_id,ticker,accession_number,cik,form,filing_date,accepted_at,items,report_date,document_url,index_url);
       CREATE TABLE company_transcripts(id,ticker,period_end,accession,form,filed_at,fetched_at,title,source_url,content,fiscal_year,fiscal_quarter,status);`,
    ].join(";").split(";").map(s=>s.trim()).filter(Boolean);
    await db.batch(statements.map(s=>db.prepare(s)));
    await db.prepare("INSERT INTO ai_providers VALUES ('openrouter','OpenRouter','https://openrouter.ai/api/v1','',?,?,'[\"low\",\"medium\",\"high\"]','high','api',NULL,1,1,0,?)").bind(model,model,item.asOf).run();
    await db.prepare("INSERT INTO sec_cache VALUES (?,?,?)").bind('sec:discovery:v1:'+item.ticker,JSON.stringify({name:item.name}),item.asOf).run();
    const rpc=async(action,input)=>{
      const r=await mf.dispatchFetch("http://local.test/",{method:'POST',headers:{"x-local-run":nonce},body:JSON.stringify({action,input})});
      if(!r.ok) throw new Error((await r.text()).slice(0,1100));
      return r.json();
    };
    return {mf,db,rpc};
  }catch(e){await mf.dispose();throw e;}
}
export {Response};
