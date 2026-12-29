// Local D1/R2 and real UserAgent + ResearchAgent. Only --live allows provider traffic.
// node scripts/acceptance/chat-research.mjs [--live path/to/frozen/sec-fixture]
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { webTransport } from "./inquiry-web.mjs";
import { scheduledTasksFixture } from "./scheduled-tasks.mjs";
import { builtinModules } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { build } from "esbuild";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

const live = process.argv[2] === "--live";
const dir = process.argv[3];
if (live && (!dir || !process.env.OPENROUTER_API_KEY)) throw Error("Missing fixture or model configuration");
const question = live ? "算力过剩论是真是假？" : "零售行业的提价能力是否可持续？";
const bridge = process.argv.includes("--web-bridge");
if (live && (existsSync(dir+"/run.json") || existsSync(dir+"/web"))) throw Error("Use a separate empty run directory");
if (live && !process.env.DEEPSEEK_API_KEY && !bridge) throw Error("Pass web provider credentials or --web-bridge");
const web = webTransport({live,bridge,dir});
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
const calls = [];
let direct = false;
let turns = 0;
let reportId;
const styleEdits = ["我看重自由现金流，单股不超过 15%。", "我优先考虑股息覆盖率，不使用杠杆。", ""];
let currentStyle;
const observers = [];
const records = [];
const endpoint = "https://openrouter.ai/api/v1/chat/completions";
function mockResult(step, body) {
  const facts = JSON.parse(body.messages[1].content);
  if (step === "guard" && direct) return { allowed:true, category:"equity", research:null };
  if (step === "guard") return { allowed:true, category:"industry_supply_chain", research:{ scope:"industry", topic:question } };
  if (step === "plan") return {
    tests:[{claim:"需求强劲",test:"查询销量",refute:"折扣增加"},{claim:"价格暂时上行",test:"查实际成交",refute:"成交量稳定"}],
    companies:["DEMO","PEER"].map(ticker=>({ticker,role:"商户",terms:["capacity","contract"]})), searches:["sector sales survey"],
  };
  if (step === "investigate") {
    const read = facts.evidence.some(e=>e.kind==="web");
    return {gap:read?"已获对照":"需要实测样本",done:read,reads:read ? [] : [{hit:1,terms:["transaction price"]}]};
  }
  if (step === "draft") {
    const sec = facts.sources.filter(s=>s.kind==="filing");
    const webSource = facts.sources.find(s=>s.kind==="web");
    const call = facts.sources.find(s=>s.kind==="transcript");
    assert.ok(call && webSource);
    assert.ok(!JSON.stringify(facts).includes("999999"));
    const finding = { heading:"合同", analysis:"要看客户实际用了多少。", refs:[sec[0].id,call.id] };
    return { title:question, summary:"收入增长，实际使用情况还不确定。", findings:[finding,{...finding,heading:"对照",refs:[sec.at(-1).id,webSource.id]}],
      counterpoint:finding, unknowns:"缺少实际用量。", watch:"看续约价格。",
      impact:{target:"独立零售商",transmission:"按销量计费的商户先受影响。",metric:"收入",unit:"美元",horizon:"下一季",mechanism:"销量固定，成交价格改变收入。",limit:"不代表实际成交。",formula:"a*b",
        refs:[webSource.id],inputs:[
          {key:"a",label:"单价",unit:"美元",base:24,stress:20,baseRef:webSource.id,stressRef:null,basis:"假设降价。"},
          {key:"b",label:"销量",unit:"件",base:100,stress:100,baseRef:null,stressRef:null,basis:"假设不变。"},
        ]}};
  }
  return { approved:true, issues:[], checks:Object.fromEntries(facts.questions.map(q=>[q.id,"supported"])) };
}
let scheduled;
async function outbound(req) {
  if (req.url === issuer + "/cdn-cgi/access/certs") return Response.json({ keys:[{...publicKey.export({format:"jwk"}),kid:"fixture"}] });
  if (scheduled) return scheduled.outbound(req);
  if (req.url !== endpoint) return web.perform(req);
  if (req.method !== "POST" || calls.length >= (live ? 12 : 20)) return new Response("Unexpected outbound", {status:403});
  const body = await req.json();
  assert.equal(body.model, model);
  const system = body.messages[0].content;
  const step = system.includes("strict financial-domain") ? "guard" : system.includes("行业研究员") ? "plan"
    : system.includes("正在执行研究") ? "investigate" : system.includes("独立审阅") ? "review" : body.tools ? "chat" : "draft";
  const record = {step,at:Date.now()};
  if (live) writeFileSync(dir+"/request-"+(calls.length+1)+".json", JSON.stringify(body.messages));
  calls.push(record);
  console.log("request", step);
  if (direct && step === "chat") {
    const last = body.messages.at(-1);
    const chatRequest = JSON.stringify(body.messages);
    for (const style of styleEdits.filter(Boolean)) {
      assert.equal(chatRequest.split(style).length - 1, style === currentStyle ? 1 : 0,
        "Only the current investment style should reach each model call");
    }
    assert.ok(!system.includes(currentStyle || styleEdits[0]), "User preferences must stay out of system instructions");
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
  if (!live) {
    const content = JSON.stringify(mockResult(step,body));
    const chunk = {choices:[{index:0,delta:{content},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:10}};
    return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  }
  const result = await fetch(endpoint, {method:"POST",redirect:"error",headers:{"content-type":"application/json",
    authorization:"Bearer "+process.env.OPENROUTER_API_KEY, "X-Title":"Spontra isolated SEC inquiry"},
    body:JSON.stringify(body),signal:AbortSignal.timeout(110000)});
  record.status=result.status;
  const [observe, send] = result.body.tee();
  observers.push(new globalThis.Response(observe).text().then(raw=>{
    let content = "";
    for (const line of raw.split("\n")) {
      if (!line.startsWith("data: {")) continue;
      const chunk = JSON.parse(line.slice(6));
      if (chunk.usage) record.usage = chunk.usage;
      if (chunk.model) record.model = chunk.model;
      if (chunk.choices?.[0]?.finish_reason) record.finish=chunk.choices[0].finish_reason;
      content += chunk.choices?.[0]?.delta?.content ?? "";
    }
    console.log("response",step,result.status,content.slice(0,150));
    record.ms=Date.now()-record.at;
    records.push({step,content});
    if (live) writeFileSync(dir+"/response-"+calls.length+".json",JSON.stringify({record,content}));
  }));
  return new Response(send,{status:result.status,headers:{"content-type":result.headers.get("content-type") || "text/event-stream"}});
}
const mf = new Miniflare(convertV4MiniflareOptions({host:"127.0.0.1",workers:[{
  name:"profile-check",modules:true,script:built.outputFiles[0].text,compatibilityDate:"2026-12-08",compatibilityFlags:["nodejs_compat"],
  bindings:{ACCESS_TEAM_DOMAIN:issuer,PROFILE_ACCESS_AUD:"local",OPENROUTER_API_KEY:"local-only",DEEPSEEK_API_KEY:"local-provider-only",SEC_AI_ENABLED:"true"},
  durableObjects:{USER_AGENTS:{className:"UserAgent",useSQLite:true},RESEARCH_AGENTS:{className:"ResearchAgent",useSQLite:true}},
  d1Databases:["DB"],r2Buckets:["SEC_FILINGS"],workerLoaders:{LOADER:{}},outboundService:outbound,
}]}));
let db;
const started = Date.now();
const timing={};
try {
  db = await mf.getD1Database("DB");
  const bucket = await mf.getR2Bucket("SEC_FILINGS");
  const migration = name => readFileSync("migrations/"+name+".sql","utf8").replace(/^--.*$/gm,"");
  const statements = [
    migration("0089_research_agent_v2").split("DROP TABLE")[0],
    migration("0023_ai_usage"),migration("0081_user_agent_subscribers"),migration("0071_macro_telemetry"),
    migration("0068_app_profiles"),migration("0094_macro_push_devices"),migration("0100_user_companion_system"),
    `ALTER TABLE ai_usage ADD COLUMN user_hash TEXT;
     ALTER TABLE ai_usage ADD COLUMN conversation_id TEXT;
     CREATE TABLE ai_tool_settings(tool,provider_id,model,effort);
     CREATE TABLE ai_providers(provider_id,display_name,base_url,api_key,default_analysis_model,default_reasoning_model,supported_efforts,default_effort,effort_source,provider_routing,is_active,enabled,sort_order,updated_at);
     CREATE TABLE sec_cache(cache_key PRIMARY KEY,payload,fetched_at);
     CREATE TABLE company_transcripts(ticker,title,period_end,filed_at,fetched_at,source_url,content,status);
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
  const archive = live ? load("calls.json") : [
    {ticker:"DEMO",title:"Call",period_end:"2025-09-30",filed_at:"2025-11-01",fetched_at:"2025-11-02",source_url:"https://issuer.example.org/call",
      content:"Our contract is subject to delivery. Actual unit sales are not disclosed."},
  ];
  for (const row of archive) await db.prepare("INSERT INTO company_transcripts VALUES(?,?,?,?,?,?,?,'ready')")
    .bind(row.ticker,row.title,row.period_end,row.filed_at,row.fetched_at,row.source_url,row.content).run();
  const request = (path, who="demo", body, caps="macro_signal,private_research") => mf.dispatchFetch("https://account.invalid/api/profile/v1/agent/"+path,{
    headers:{"cf-access-jwt-assertion":who ? token(who):"", "x-spontra-agent-capabilities":caps,"content-type":"application/json"},
    method:body ? "POST":"GET", body:body ? JSON.stringify(body):undefined,
  });
  const payload = {clientMessageId:"isolated-inquiry",text:question};
  timing.sent=Date.now();
  const ack = await (await request("messages","demo",payload)).text();
  timing.acknowledged=Date.now();
  console.log(ack.slice(-600));
  assert.match(ack,/event: done/);
  assert.match(ack,/deep_research/);
  const guardCalls = calls.filter(c=>c.step==="guard").length;
  assert.ok(guardCalls===1 || guardCalls===2);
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
  timing.brief=Date.now();
  const card = item.cards.at(0);
  assert.equal(card?.target?.kind,"private_research");
  const path = "research/"+card.target.reportId;
  const result = await request(path);
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"private, no-store");
  const report = await result.json();
  timing.opened=Date.now();
  if (live) writeFileSync(dir+"/report.json",JSON.stringify(report,null,2));
  assert.equal(report.summary.trim().replace(/\s+/g," "),item.bubbles.map(b=>b.text).join(" ").replace(/\s+/g," "));
  assert.ok(report.impact && report.tests.length>=2);
  assert.ok(report.impact.stress !== report.impact.base);
  if (!live) assert.equal(report.impact.change,-400);
  assert.ok(new Set(report.sources.filter(s=>s.kind==="filing").map(s=>s.ticker)).size >= 2);
  function canonical(value) {
    const url = new URL(value);
    for (const k of [...url.searchParams.keys()]) if (/^(utm_.+|referring_guid|trk|\.tsrc)$/i.test(k)) url.searchParams.delete(k);
    return url.href;
  }
  for (const s of report.sources) {
    assert.ok(!JSON.stringify(state).includes(s.text));
    if (s.kind==="web" || s.kind==="transcript") {
      const text = s.kind==="web" ? [...web.documents].find(([url])=>canonical(url)===s.url)?.[1] : archive.find(r=>canonical(r.source_url)===s.url && r.ticker===s.ticker)?.content;
      assert.ok(text?.trim().includes(s.text),"Source span missing: "+s.id);
      continue;
    }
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
  assert.equal(calls.filter(c=>c.step==="guard").length,guardCalls);
  assert.ok(calls.some(c=>c.step==="investigate"));
  assert.ok(calls.some(c=>c.step==="review"));
  if (!live) {
    assert.deepEqual(web.observations.map(s=>s.action), ["search","fetch"]);
    assert.ok(report.sources.some(s=>s.kind==="transcript"));
    assert.ok(report.sources.some(s=>s.kind==="web"));
    direct = true;
    reportId = card.target.reportId;
    for (const [i,text] of ["查一条 SEC 原文", "上一份报告的第一条证据是什么？", "我上次的偏好是什么？"].entries()) {
      currentStyle = styleEdits[i];
      const saved = await mf.dispatchFetch("https://account.invalid/api/profile/v1/investment-profile", {
        method: "PATCH", headers: { "cf-access-jwt-assertion": token("demo"), "content-type": "application/json" },
        body: JSON.stringify({ decisionFramework: { styleText: currentStyle } }),
      });
      assert.equal(saved.status, 200);
      assert.equal((await saved.json()).investmentProfile.decisionFramework.styleText, currentStyle);
      const follow = await (await request("messages","demo",{clientMessageId:"next"+i,text})).text();
      assert.match(follow,/event: done/);
      assert.ok(!follow.includes("subject to delivery."));
    }
    assert.equal(turns,5);
    scheduled = scheduledTasksFixture(endpoint);
    await scheduled.verify(request, db, model, mf);
  }
  console.log("PASS: two agents, async delivery, exact source spans, isolation, legacy, replay and no public report");
} finally {
  await Promise.allSettled(observers);
  const ledger = await db?.prepare("SELECT stage,model,input_tokens,cached_tokens,output_tokens,duration_ms,outcome,search_calls FROM ai_usage ORDER BY id").all().catch(()=>null);
  const metrics = {question,ms:Date.now()-started,timing,calls,web:web.observations,ledger:ledger?.results};
  if (live) writeFileSync(dir+"/run.json",JSON.stringify({...metrics,records},null,2));
  console.log(JSON.stringify(metrics));
  await mf.dispose();
}
