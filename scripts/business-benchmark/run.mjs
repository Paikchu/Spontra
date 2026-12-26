// Runs the actual ResearchAgent (including its sandbox, planning and publication) inside fresh local storage.
// Only the model endpoint is live. Every search/read is answered from the same versioned source cards.
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bundle, sandbox, Response } from "./build.mjs";

const dir = process.argv[2];
if (!dir || !process.env.OPENROUTER_API_KEY) throw Error("Pass an empty stage folder and set OPENROUTER_API_KEY");
const root = "benchmarks/business-suite/v1";
const config = JSON.parse(readFileSync(join(root,"protocol.json")));
const {model} = config;
const hash = v => createHash("sha256").update(v).digest("hex");
const save = (path,data) => writeFileSync(path, JSON.stringify(data,null,2)+"\n");
const parse = path => JSON.parse(readFileSync(path,"utf8"));
const canonical = url => { const u=new URL(url); u.hash="";return u.href; };
const modelURL = "https://openrouter.ai/api/v1/chat/completions";
const localSource = s => s.role==="filing" || /(^|\.)sec\.gov$/i.test(new URL(s.url).hostname);
const frozen = (item,body) => {
  const terms = body.query.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fa5]{2,4}/g) ?? [];
  const score = s => terms.filter(t => (s.title+" "+s.text).toLowerCase().includes(t)).length;
  return {results:item.sources.filter(s=>!localSource(s)).sort((a,b)=>score(b)-score(a)).slice(0,body.count).map(s=>({
    url:s.url, title:s.title, snippet:s.text.slice(0,70), date:s.date, rerank_score:score(s),
  }))};
};

async function run(script, item) {
  const {ticker}=item, file=join(dir,ticker), calls=[], activity=[], observers=[];
  const tick=(extra)=>{const line={ticker,at:Date.now(),...extra};appendFileSync(file+".jsonl",JSON.stringify(line)+"\n");};
  const outbound=async request=>{
    if (request.url===modelURL && request.method==="POST") {
      const payload=await request.json();
      if(payload.model!==model || calls.length>=config.maxRequests) return new Response("invalid request",{status:403});
      const call={at:Date.now(),n:calls.length+1,model,tools:payload.tools?.length ?? 0};
      calls.push(call);
      tick({phase:"request",n:call.n,tools:call.tools});
      try {
        const response=await fetch(modelURL,{method:"POST",redirect:"error",
          headers:{"content-type":"application/json","authorization":"Bearer "+process.env.OPENROUTER_API_KEY,"X-Title":"Spontra isolated business benchmark"},
          body:JSON.stringify(payload), signal:AbortSignal.timeout(180_000)});
        call.status=response.status;
        const [watch,send]=response.body.tee();
        observers.push(new globalThis.Response(watch).text().then(raw=>{
          for(const line of raw.split("\n")){
            if(!line.startsWith("data: {"))continue;
            const event=JSON.parse(line.slice(6));
            if(event.usage)call.usage=event.usage;
            if(event.model)call.actualModel=event.model;
            if(event.provider)call.provider=event.provider;
            const choice=event.choices?.[0];
            if(choice?.finish_reason)call.finish=choice.finish_reason;
            const tool=choice?.delta?.tool_calls?.[0]?.function?.name;
            if(tool)(call.actions??=[]).push(tool);
          }
        }).catch(e=>{call.observeError=e.name;}).finally(()=>{call.ms=Date.now()-call.at;tick({phase:"response",...call});}));
        return new Response(send,{status:response.status,headers:{"content-type":response.headers.get("content-type")||"text/event-stream"}});
      }catch(e){call.error=e.name;tick({phase:"transport",...call});return new Response("transport failed",{status:503});}
    }
    if(request.url==="https://api.deepseek.com/v1/tools/search"){
      const body=await request.json();activity.push({search:body.query});return Response.json(frozen(item,body));
    }
    const fallback=request.url==="https://api.deepseek.com/v1/tools/fetch";
    const target=canonical(fallback?(await request.json()).url:request.url);
    const doc=item.sources.find(s=>!localSource(s) && canonical(s.url)===target);
    activity.push({url:target,source:doc?.id??null,fallback});
    if(!doc)return new Response("Not in frozen evidence",{status:404});
    const content=doc.title+"\n"+doc.text;
    return fallback?Response.json({content}):new Response(content,{headers:{"content-type":"text/plain"}});
  };
  const {mf,db,rpc}=await sandbox(script,model,item,outbound);
  try{
    const fixtures=item.sources.filter(s=>localSource(s)||s.role==="transcript");
    const referenceInputs=[{kind:"text",label:"资料范围与检索目录",content:
      "研究日 "+item.asOf+"。本次仅可使用以下冻结资料。申报与电话会的事实摘记见下文，其余资料请用联网工具读取清单网址（返回原文的中文事实摘记）。禁止补造清单外的事实。\n"+
      item.sources.map(s=>[s.title,s.date||"未标日期",s.url].join(" ")).join("\n")},
      ...fixtures.map(s=>({kind:"text",label:s.title,content:[s.date,s.url,s.text].join("\n")}))];
    const started=Date.now();
    tick({phase:"start"});
    let row,err,body="",drivers="",verified=false;
    try {
      const {run}=await rpc("start",{skillId:"business",ticker,triggerMode:"admin",referenceInputs});
      const select=db.prepare("SELECT * FROM research_runs WHERE run_id = ?").bind(run.runId);
      while(Date.now()-started<config.timeoutMs) {
        row=await select.first();
        if(["completed","failed","cancelled"].includes(row.status))break;
        if(row.status==="running" && (Date.now()-Date.parse(row.updated_at))>75_000)await rpc("poll",run);
        await sleep(1000);
      }
      const draft=await rpc("draft",run);
      body=draft.body;drivers=draft.drivers;
      if(row.status==="completed"){
        const pub=await db.prepare("SELECT p.* FROM research_publications p JOIN research_current_publications c ON c.publication_id=p.publication_id WHERE p.run_id=?").bind(run.runId).first();
        const record=await (await mf.getR2Bucket("SEC_FILINGS")).get(pub.body_r2_key);
        body=await record.text(); verified=hash(body)===pub.content_sha256;
      }
    }catch(e){err=String(e).slice(0,1000);}
    const totalMs=row?.completed_at?Date.parse(row.completed_at)-started:Date.now()-started;
    await Promise.allSettled(observers);
    const usage=(await db.prepare("SELECT * FROM ai_usage ORDER BY id").all()).results;
    const ledger=usage.filter(u=>u.model!=="search-fetch-api");
    const sum=key=>ledger.reduce((n,u)=>n+u[key],0);
    const input=sum("input_tokens"),output=sum("output_tokens"),cached=sum("cached_tokens");
    const status=verified?"completed":"failed";
    const metrics={input,output,cached,total:input+output,uncachedWithOutput:input+output-cached,
      totalMs,executionMs:row?.execution_ms??null,requests:calls.length,ledgerRows:ledger.length,
      cost:calls.every(c=>typeof c.usage?.cost==="number")?calls.reduce((n,c)=>n+c.usage.cost,0):null,
      tokenCoverage:calls.length===ledger.length && ledger.every(l=>l.input_tokens+l.output_tokens>0)};
    save(file+".json",{ticker,status,err:err||row?.error_message,metrics,verified,run:row,body,drivers,usage,calls,activity});
    if(body)writeFileSync(file+".md",body);
    console.log(JSON.stringify({ticker,status,metrics,err:err||row?.error_message}));
    if(!verified||!metrics.tokenCoverage)process.exitCode=1;
  }finally{await mf.dispose();}
}

if(existsSync(dir)) throw Error("Refusing to overwrite any previous run");
const items=config.cases.map(t=>parse(join(root,t+".json")));
for(const [file,digest] of Object.entries(parse(join(root,"lock.json")))){
  if(hash(readFileSync(file))!==digest)throw Error("Frozen input differs: "+file);
}
const script=await bundle();
mkdirSync(dir,{recursive:true});
save(join(dir,"manifest.json"),{config,startedAt:new Date().toISOString(),bundleSha256:hash(script),lock:parse(join(root,"lock.json"))});
const settled=await Promise.allSettled(items.map(item=>run(script,item)));
for(const result of settled)if(result.status==="rejected"){console.error(result.reason);process.exitCode=1;}
