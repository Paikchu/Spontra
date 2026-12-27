// Local D1/R2 and real UserAgent + ResearchAgent. Only --live allows provider traffic.
// node scripts/acceptance/chat-research.mjs [--live path/to/frozen/sec-fixture]
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { build } from "esbuild";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

const live = process.argv[2] === "--live";
const dir = process.argv[3];
if (live && (!dir || !process.env.OPENROUTER_API_KEY)) throw Error("Missing fixture or model configuration");
const question = "算力过剩论是真是假？";
const model = "deepseek/deepseek-v4.1-flash-1214";
const issuer = "https://auth.invalid";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(sub) {
  const signed = encode({ alg: "RS256", kid: "fixture" }) + "." + encode({ sub, email: sub + "@example.invalid",
    iss: issuer, aud: "local", exp: Date.now() / 1000 + 1200 });
  return signed + "." + sign("sha256", Buffer.from(signed), privateKey).toString("base64url");
}

const built = await build({
  stdin: { contents: `
    import { handleProfileRequest } from "./src/interface/http/profile-router.ts";
    export { UserAgent } from "./src/agents/user/chat/durable-agent.ts";
    export { ResearchAgent } from "./src/agents/research/agent.ts";
    export default {fetch(req,env,ctx) { return handleProfileRequest(req,env,ctx); }};`,
    resolveDir: process.cwd() },
  banner:{js:'import {createRequire} from "node:module";const require=createRequire(import.meta.url);'},
  bundle: true, minify: true, write: false, format: "esm", platform: "neutral", target: "es2022",
  mainFields: ["module","main"], conditions: ["workerd","worker","browser"], loader: {".txt":"text"},
  external: ["node:*","cloudflare:*",...builtinModules], define: {"process.env.NODE_ENV":'"production"'},
});
const replay = live && process.argv.includes("--resume") ? JSON.parse(readFileSync(dir+"/initial.json","utf8")) : null;
if (replay) assert.equal(replay.question,question);
const calls = [];
let direct = false;
let turns = 0;
let reportId;
const observers = [];
const records = [];
const endpoint = "https://openrouter.ai/api/v1/chat/completions";
function mockResult(step, body) {
  const facts = JSON.parse(body.messages[1].content);
  if (step === "guard" && direct) return { allowed:true, category:"equity", research:null };
  if (step === "guard") return { allowed:true, category:"industry_supply_chain", research:{ scope:"industry", topic:question } };
  if (step === "plan") return { companies:["DEMO","PEER"].map(ticker=>({ ticker, role:"运营商", terms:["capacity","contract"] })) };
  if (step === "draft") {
    const finding = { heading:"合同", analysis:"要看客户实际用了多少。", refs:[facts.sources[0].id] };
    return { title:question, summary:"收入增长，实际使用情况还不确定。", findings:[finding,{...finding, heading:"对照",refs:[facts.sources.at(-1).id]}],
      counterpoint:finding, unknowns:"缺少实际用量。", watch:"看续约价格。" };
  }
  return { approved:true, issues:[] };
}
async function outbound(req) {
  if (req.url === issuer + "/cdn-cgi/access/certs") return Response.json({ keys:[{...publicKey.export({format:"jwk"}),kid:"fixture"}] });
  if (req.url !== endpoint || req.method !== "POST" || calls.length >= (live ? 6 : 16)) return new Response("Unexpected outbound", {status:403});
  const body = await req.json();
  assert.equal(body.model, model);
  const system = body.messages[0].content;
  const step = system.includes("strict financial-domain") ? "guard" : system.includes("行业研究员") ? "plan"
    : system.includes("独立审阅") ? "review" : body.tools ? "chat" : "draft";
  const record = {step};
  calls.push(record);
  console.log("request", step);
  if (direct && step === "chat") {
    const last = body.messages.at(-1);
    const hasText = JSON.stringify(body.messages).includes("subject to delivery.");
    const turn = ++turns;
    assert.ok(body.tools.some(t=>t.function.name==="read_sec_filing"));
    assert.ok(body.messages.some(m=>JSON.stringify(m.content).includes(reportId)));
    let delta;
    if (turn === 1 || turn === 3) {
      assert.ok(!hasText && last.role === "user", "Previous evidence leaked into a new question");
      const name = turn === 1 ? "read_sec_filing" : "read_research_report";
      const args = turn === 1 ? {ticker:"DEMO",terms:["contract"]} : {publicationId:reportId,sectionIndex:1};
      delta = {role:"assistant",content:null,tool_calls:[{index:0,id:"check"+turn,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
    } else {
      if (turn === 2 || turn === 4) assert.ok(hasText && last.role === "tool", "Current evidence not visible to the model");
      else assert.ok(!hasText,"Evidence leaked across turns");
      delta = {role:"assistant",content:"本轮核验完毕。"};
    }
    const chunk = {id:"isolated"+turn,object:"chat.completion.chunk",model,choices:[{index:0,delta,finish_reason:delta.tool_calls?"tool_calls":"stop"}],
      usage:{prompt_tokens:22,completion_tokens:12}};
    return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  }
  const cached = replay?.records.find(r=>r.step===step && ["guard","plan"].includes(step));
  if (!live || cached) {
    const content = cached?.content ?? JSON.stringify(mockResult(step,body));
    if (cached) record.replayed = true;
    const chunk = {choices:[{index:0,delta:{content},finish_reason:"stop"}],usage:cached ? replay.calls.find(r=>r.step===step).usage : {prompt_tokens:20,completion_tokens:10}};
    return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  }
  const result = await fetch(endpoint, {method:"POST",redirect:"error",headers:{"content-type":"application/json",
    authorization:"Bearer "+process.env.OPENROUTER_API_KEY, "X-Title":"Spontra isolated SEC inquiry"},
    body:JSON.stringify(body),signal:AbortSignal.timeout(110000)});
  const [observe, send] = result.body.tee();
  observers.push(new globalThis.Response(observe).text().then(raw=>{
    let content = "";
    for (const line of raw.split("\n")) {
      if (!line.startsWith("data: {")) continue;
      const chunk = JSON.parse(line.slice(6));
      if (chunk.usage) record.usage = chunk.usage;
      if (chunk.model) record.model = chunk.model;
      content += chunk.choices?.[0]?.delta?.content ?? "";
    }
    console.log("response",step,result.status,content.slice(0,150));
    records.push({step,content});
  }));
  return new Response(send,{status:result.status,headers:{"content-type":result.headers.get("content-type") || "text/event-stream"}});
}
const mf = new Miniflare(convertV4MiniflareOptions({host:"127.0.0.1",workers:[{
  modules:true,script:built.outputFiles[0].text,compatibilityDate:"2026-12-08",compatibilityFlags:["nodejs_compat"],
  bindings:{ACCESS_TEAM_DOMAIN:issuer,PROFILE_ACCESS_AUD:"local",OPENROUTER_API_KEY:"local-only",SEC_AI_ENABLED:"true"},
  durableObjects:{USER_AGENTS:{className:"UserAgent",useSQLite:true},RESEARCH_AGENTS:{className:"ResearchAgent",useSQLite:true}},
  d1Databases:["DB"],r2Buckets:["SEC_FILINGS"],workerLoaders:{LOADER:{}},outboundService:outbound,
}]}));
let db;
const started = Date.now();
try {
  db = await mf.getD1Database("DB");
  const bucket = await mf.getR2Bucket("SEC_FILINGS");
  const migration = name => readFileSync("migrations/"+name+".sql","utf8").replace(/^--.*$/gm,"");
  const statements = [
    migration("0089_research_agent_v2").split("DROP TABLE")[0],
    migration("0023_ai_usage"),migration("0081_user_agent_subscribers"),migration("0071_macro_telemetry"),
    `ALTER TABLE ai_usage ADD COLUMN user_hash TEXT;
     ALTER TABLE ai_usage ADD COLUMN conversation_id TEXT;
     CREATE TABLE app_profiles(id,display_name);
     CREATE TABLE app_profile_watchlist(profile_id,ticker,added_at);
     CREATE TABLE ai_tool_settings(tool,provider_id,model,effort);
     CREATE TABLE ai_providers(provider_id,display_name,base_url,api_key,default_analysis_model,default_reasoning_model,supported_efforts,default_effort,effort_source,provider_routing,is_active,enabled,sort_order,updated_at);
     CREATE TABLE sec_cache(cache_key PRIMARY KEY,payload,fetched_at);
     CREATE TABLE sec_filings(ticker,accession_number,cik,form,filing_date,accepted_at,report_date,document_url);`,
  ].join(";").split(";").map(s=>s.trim()).filter(Boolean);
  await db.batch(statements.map(s=>db.prepare(s)));
  await db.prepare("INSERT INTO ai_providers VALUES('openrouter','OpenRouter','https://openrouter.ai/api/v1','',?,?,'[\"low\",\"high\"]','high','api',NULL,1,1,0,?)").bind(model,model,new Date().toISOString()).run();
  for (const key of ["user-chat","user-chat-guard"]) {
    await db.prepare("INSERT INTO ai_tool_settings VALUES(?,'openrouter',?,?)").bind(key,model,key==="user-chat"?"high":"low").run();
  }
  const load = file => JSON.parse(readFileSync(dir+"/"+file,"utf8"));
  const docs = live ? load("seed.json").map(r=>load("filings/"+r.accession_number+".json")) : ["DEMO","PEER"].map((ticker,i)=>{
    const accession = "000000000"+(i+1)+"-25-000001";
    const url = "https://www.sec.gov/Archives/edgar/data/"+(i+1)+"/"+accession.replaceAll("-","")+"/demo.htm";
    return {ref:{ticker,accession,version:"test"},filing:{ticker,cik:String(i+1),accession,form:"10-Q",reportDate:"2025-09-30",filedAt:"2025-11-01",documentUrl:url},
      documents:[{id:"doc",url}],blocks:[{id:"original",documentId:"doc",sourceUrl:url,readingText:"The contract for capacity is subject to delivery.",kind:"paragraph"}]};
  });
  for (const doc of docs) {
    const {ref,filing} = doc;
    const {ticker,accession,version} = ref;
    await db.prepare("INSERT INTO sec_filings VALUES(?,?,?,?,?,?,?,?)").bind(ticker,accession,filing.cik,filing.form,filing.filedAt,null,filing.reportDate,filing.documentUrl).run();
    await db.prepare("INSERT INTO sec_cache VALUES(?,?,?)").bind("filing-material:state:v1:"+ticker+":"+accession,JSON.stringify({status:"ready",ref,filing}),new Date().toISOString()).run();
    await bucket.put("sec-materials/v1/"+ticker+"/"+accession+"/"+version+"/index.json",JSON.stringify(doc));
  }
  if (live) for (const row of load("index-only.json")) {
    await db.prepare("INSERT INTO sec_filings VALUES(?,?,?,?,?,?,?,?)").bind(row.ticker,row.accession_number,row.cik,
      row.form,row.filing_date,row.accepted_at,row.report_date,row.document_url).run();
  }
  const request = (path, who="demo", body, caps="macro_signal,private_research") => mf.dispatchFetch("https://account.invalid/api/profile/v1/agent/"+path,{
    headers:{"cf-access-jwt-assertion":who ? token(who):"", "x-spontra-agent-capabilities":caps,"content-type":"application/json"},
    method:body ? "POST":"GET", body:body ? JSON.stringify(body):undefined,
  });
  const payload = {clientMessageId:"isolated-inquiry",text:question};
  const ack = await (await request("messages","demo",payload)).text();
  console.log(ack.slice(-600));
  assert.match(ack,/event: done/);
  assert.match(ack,/deep_research/);
  assert.equal(await (await request("messages","demo",payload)).text().then(s=>s.includes("deep_research")),true);
  let state, item;
  while (Date.now()-started < (live?500000:30000)) {
    await sleep(live?2200:400);
    state = await (await request("state?afterSeq=3")).json();
    assert.ok(state.items, JSON.stringify(state).slice(0,220));
    item = state.items.find(i=>i.itemId.startsWith("inquiry_"));
    if (item) break;
  }
  assert.ok(item,"No final assistant message");
  console.log(item.bubbles);
  const card = item.cards.at(0);
  assert.equal(card?.target?.kind,"private_research");
  const path = "research/"+card.target.reportId;
  const result = await request(path);
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"private, no-store");
  const report = await result.json();
  assert.equal(report.summary,item.bubbles.map(b=>b.text).join("\n\n"));
  assert.ok(new Set(report.sources.map(s=>s.ticker)).size >= 2);
  for (const s of report.sources) {
    const doc = docs.find(d=>d.ref.accession===s.accessionNumber && d.ref.ticker===s.ticker);
    const block = doc.blocks.find(b=>b.id===s.blockId && b.sourceUrl===s.url);
    assert.equal((block.readingText??block.text).slice(s.offset,s.offset+s.text.length),s.text);
    assert.ok(!JSON.stringify(state).includes(s.text));
  }
  assert.equal((await request(path,"second-user")).status,404);
  assert.equal((await request(path,"")).status,401);
  const again = await (await request("state")).json();
  assert.equal(again.items.filter(i=>i.itemId===item.itemId).length,1);
  const legacy = await (await request("state","demo",undefined,"macro_signal")).json();
  assert.ok(!JSON.stringify(legacy).includes("private_research"));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM research_publications").first()).n,0);
  assert.equal(calls.filter(c=>c.step==="guard").length,1);
  if (!live) {
    direct = true;
    reportId = card.target.reportId;
    for (const [i,text] of ["查一条 SEC 原文", "上一份报告的第一条证据是什么？", "我上次的偏好是什么？"].entries()) {
      const follow = await (await request("messages","demo",{clientMessageId:"next"+i,text})).text();
      assert.match(follow,/event: done/);
      assert.ok(!follow.includes("subject to delivery."));
    }
    assert.equal(turns,5);
  }
  if (live) writeFileSync(dir+"/report.json",JSON.stringify(report,null,2));
  console.log("PASS: two agents, async delivery, exact source spans, isolation, legacy, replay and no public report");
} finally {
  await Promise.allSettled(observers);
  const ledger = await db?.prepare("SELECT stage,model,input_tokens,cached_tokens,output_tokens,duration_ms,outcome FROM ai_usage ORDER BY id").all().catch(()=>null);
  const metrics = {question,ms:Date.now()-started,calls,ledger:ledger?.results};
  if (live) writeFileSync(dir+"/run.json",JSON.stringify({...metrics,records},null,2));
  console.log(JSON.stringify(metrics));
  await mf.dispose();
}
