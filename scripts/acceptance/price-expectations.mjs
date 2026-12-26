// Local research experiment. Default use is offline. --generate <new-name> explicitly
// spends model tokens on public issuer data, never on the production ResearchAgent.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UTILS_MODULE_SOURCE } from "../../src/ai/computer/utils-source.ts";
import { buildFallbackPlan } from "../../src/agents/research/planner.ts";
import { SYSTEM_PROMPT_MD, EXPECTATIONS_SKILL_MD } from "../../src/agents/research/prompts-source.ts";
import { validateMarkdownReport } from "../../src/agents/research/reports/validate.ts";
import { expectationsSkill } from "../../src/agents/research/skills/expectations/index.ts";
import { DEFAULT_EXPECTATIONS_OBJECTIVE } from "../../src/agents/research/store/skills.ts";
import { renderObjectiveTemplate } from "../../src/agents/research/skills/registry.ts";
import { openMarketWorkspace } from "./market-workspace.mjs";

const dir = "benchmarks/price-expectations/v1";
const hash = s => createHash("sha256").update(s).digest("hex");
const stringify = obj => JSON.stringify(obj, null, 2);
const read = file => readFileSync(join(dir, file), "utf8");
for (const line of read("SHA256SUMS").trim().split("\n")) {
  const [sum,file] = line.split("  ");
  assert.equal(hash(read(file)), sum, file + " changed");
}
const facts = JSON.parse(read("issuer.json"));
const config = JSON.parse(read("experiment.json"));
const objective = renderObjectiveTemplate(DEFAULT_EXPECTATIONS_OBJECTIVE, {ticker:facts.ticker,companyName:facts.name});
const plan = buildFallbackPlan("expectations", facts.ticker, objective);
const system = SYSTEM_PROMPT_MD + "\n\n---\n\n" + EXPECTATIONS_SKILL_MD;
const doc = "/workspace/out/report.md";
const market = "/workspace/in/market.json";

async function inputFor(price, mode) {
  const stored = JSON.stringify({ ...facts, quote:null, closes:[] });
  const prepared = await expectationsSkill.prepareWorkspace({}, {
    ticker:facts.ticker, runId:"offline", objective, referenceInputs:[], restoring:true,
    journal:{ get:key=>key === "snapshot" ? stored : null },
  });
  // Do not synthesize an artificial daily jump. Keep a single quote leaf, with
  // no real chart, cached close, price label, other case or precomputed answer.
  const files = prepared.workspaceFiles.filter(f=>f.path!==market && !f.path.endsWith("research-context.md"));
  files.push(
    {path:market,content:stringify({ ticker:facts.ticker,asOf:facts.asOf,quote:{
      symbol:facts.ticker,day:facts.asOf.slice(0,10),currency:"USD",simulated:true,price,
    },closes:[] })},
    {path:"/workspace/in/research-context.md",content:facts.context},
    {path:"/workspace/in/issuer.md",content:read("issuer.md")},
    {path:"/workspace/plan.json",content:stringify(plan)},
  );
  const task = [
    "# 研究任务：市场预期（" + facts.ticker + "）", objective, config.research,
    mode === "controlled" ? config.comparison : "",
    "初始研究计划（可随发现调整）", ...plan.items.map(item=>item.id + " " + item.goal),
    "已挂载文件", ...files.map(f=>f.path),
    "使用 read 读取，exec 运行 JS，在结束前用 write 写入 " + doc + "。请用 1200 字左右直接回答，引用工作区中的原始资料链接。",
  ].filter(Boolean).join("\n");
  return {system, task, files};
}

function neutral({system,task,files}) {
  return hash(stringify({system,task,files:files.map(f=>{
    if (f.path!==market) return f;
    const data=JSON.parse(f.content);
    delete data.quote.price;
    return {path:f.path,content:stringify(data)};
  })}));
}

const [action="--dry-run",name,only] = process.argv.slice(2);
if (!["--dry-run","--generate"].includes(action) || (only && !["controlled","open"].includes(only))) {
  throw Error("Expected --dry-run or --generate <new-name> [controlled|open]");
}
const jobs = [];
for (const mode of ["controlled","open"]) {
  if (only && mode!==only) continue;
  const prices=mode==="controlled"?config.prices:[config.prices.at(0),config.prices.at(-1)];
  const batch = await Promise.all(prices.map(async price=>({id:mode+"-"+price,price,mode,input:await inputFor(price,mode)})));
  assert.equal(new Set(batch.map(job=>neutral(job.input))).size,1,"non-price inputs changed");
  for(const job of batch)assert.equal(JSON.parse(job.input.files.find(f=>f.path===market).content).quote.price,job.price);
  console.log(mode,prices,neutral(batch[0].input));
  jobs.push(...batch);
}
if (action==="--dry-run") {
  const ws=await openMarketWorkspace(jobs[0].input.files);
  try {
    assert.equal(JSON.parse(await ws.readText(market)).quote.price,jobs[0].price);
    const x=JSON.parse(await ws.call("exec",{command:'import {safeDiv} from "codemode:utils"; export default async function(){return safeDiv(13,2)}'}));
    assert.equal(x.exitCode,0);
    assert.equal(x.result,6.5);
    const demo = JSON.parse(await ws.call("exec", {
      command: 'import {reverseMultiple} from "codemode:utils"; export default async function(){return reverseMultiple({price:30,basis:"perShare",multiples:[10,15,20],metric:"下期盈利",unit:"美元",reference:2,referenceName:"原假设"})}',
    }));
    assert.equal(demo.result.breakEven,15);
    assert.match(demo.result.markdown,/15 倍/);
    console.log("Offline sandbox OK");
  } finally { await ws.close(); }
} else {
  if (!process.env.OPENROUTER_API_KEY || !name || !/^[a-z0-9_-]+$/i.test(name)) throw Error("Missing key or invalid run name");
  const base="outputs/crwv-price-study";
  mkdirSync(base,{recursive:true});
  const out=join(base,name);
  mkdirSync(out);
  const write=(file,text)=>writeFileSync(join(out,file),text,{flag:"wx"});
  write("manifest.json",stringify({scenario:hash(read("SHA256SUMS")),model:config.model,utils:hash(UTILS_MODULE_SOURCE),
    trials:jobs.map(j=>({id:j.id,price:j.price,input:hash(stringify(j.input)),withoutPrice:neutral(j.input)}))}));
  const queue=[...jobs];
  async function trial({id,input}) {
    const ws=await openMarketWorkspace(input.files);
    const log=[], start=Date.now();
    let answer;
    try {
      write(id+".input.json",stringify(input));
      const messages=[{role:"system",content:input.system},{role:"user",content:input.task}];
      for(let turn=1;turn<=14;turn++){
        const t0=Date.now();
        const response=await fetch("https://openrouter.ai/api/v1/chat/completions",{
          method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+process.env.OPENROUTER_API_KEY},
          body:JSON.stringify({model:config.model,temperature:config.temperature,max_tokens:4200,reasoning:{enabled:false},
            messages,tools:ws.tools,tool_choice:"auto"}),signal:AbortSignal.timeout(110000),
        });
        const json=await response.json(), choice=json.choices?.[0], msg=choice?.message;
        const step={turn,status:response.status,ms:Date.now()-t0,model:json.model,usage:json.usage,stop:choice?.finish_reason,calls:[]};
        log.push(step);
        if (!msg) throw Error("Model response failed: "+response.status+" "+String(json.error?.message??"").slice(0,180));
        const calls=msg.tool_calls??[];
        console.log(id,turn,json.usage?.total_tokens,step.ms,calls.map(c=>c.function.name).join(",")||"end");
        if (!calls.length) {
          answer=await ws.readText(doc);
          if (answer?.trim()) break;
          messages.push({role:"assistant",content:msg.content??""},{role:"user",content:"请立即用 write 写入完整报告 /workspace/out/report.md。"});
          continue;
        }
        messages.push({role:"assistant",content:msg.content||null,tool_calls:calls});
        for (const call of calls) {
          const fn=call.function;
          let result, args;
          try {
            args=JSON.parse(fn.arguments);
            result=await ws.call(fn.name,args);
          } catch(e) { result="工具错误："+e.message; }
          step.calls.push({tool:fn.name,path:args?.path,command:fn.name==="exec"?args?.command:undefined,
            result:fn.name==="exec"||result.startsWith("工具错误")?result.slice(0,20000):undefined});
          messages.push({role:"tool",tool_call_id:call.id,content:result.slice(0,16000)});
        }
        if (turn===10) messages.push({role:"user",content:"请尽快用 write 完成 Markdown 并收束。"});
      }
      answer=answer??await ws.readText(doc);
      const checked=validateMarkdownReport(answer??"");
      if (!checked.ok) throw Error(checked.reason);
      write(id+".md",answer);
      write(id+".plan.json",await ws.readText("/workspace/plan.json"));
    } catch (e) {
      console.error("FAILED",id,e.message);
      write(id+".error.txt",e.message);
      process.exitCode=1;
    } finally {
      write(id+".log.json",stringify({ms:Date.now()-start,log,markdown:answer?hash(answer):null}));
      await ws.close();
    }
  }
  await Promise.all(Array.from({length:3},async()=>{while(queue.length)await trial(queue.shift())}));
}
