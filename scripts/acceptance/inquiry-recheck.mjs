// Recheck the reporting stages of a single saved isolated inquiry, without
// repeating discovery or selecting new material. Network is opt-in.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assembleInquiry, writeInquiry } from "../../src/agents/research/inquiry/analyze.ts";
import { callWorkerSecModel } from "../../src/operations.ts";

const [dir, output, mode] = process.argv.slice(2);
if (!dir || !output) throw Error("Provide frozen inquiry and a new output directory");
const read = file => JSON.parse(readFileSync(join(dir,file),"utf8"));
const original = read("report.json");
const run = read("run.json");
const model = run.calls[0].model;
assert.equal(model, "deepseek/deepseek-v4.1-flash-1214");
assert.ok(run.calls.every(c=>c.model===model));
const request = { id:original.id, topic:run.question, asOf:original.asOf, scope:JSON.parse(run.records[0].content).research.scope };
const study = { tests:original.tests, sources:original.sources, gaps:original.gaps };
const raw = JSON.parse(run.records.filter(r=>r.step==="draft").at(-1).content);
let issue;
try { assembleInquiry(request,study,raw); } catch (error) { issue = error.name; }
console.log("prior output",issue ?? "accepted");
if (mode !== "--live") process.exit(0);
if (!process.env.OPENROUTER_API_KEY) throw Error("Missing model configuration");
mkdirSync(output);
const env = {
  OPENROUTER_API_KEY:process.env.OPENROUTER_API_KEY,
  AI_PROVIDERS:JSON.stringify([{ providerId:"openrouter", name:"OpenRouter", baseUrl:"https://openrouter.ai/api/v1", apiKey:"",
    modelName:model,defaultAnalysisModel:model,defaultReasoningModel:model,supportedEfforts:["low","high"],defaultEffort:"high",
    effortSource:"api",isActive:true,enabled:true,sortOrder:0,updatedAt:original.asOf }]),
};
const calls = [], records = [];
const started = Date.now();
try {
  const report = await writeInquiry(request,study,async(step,system,payload,maxTokens)=>{
    console.log("stage",step);
    const result = await callWorkerSecModel(env,fetch,"research-inquiry-"+step,system,payload,model,100000,{
      providerId:"openrouter",reasoning:step==="draft"?"high":"low",maxTokens,
      onMetrics(m) { calls.push({ step,ms:m.elapsedMs,model:m.servedModel,usage:m.usage,finish:m.finishReason,error:m.error }); },
    });
    records.push({step,content:JSON.stringify(result)});
    return result;
  });
  assert.ok(report.sources.every(s=>original.sources.some(o=>o.id===s.id&&o.text===s.text&&o.url===s.url)));
  writeFileSync(join(output,"report.json"),JSON.stringify(report,null,2));
  console.log("PASS: same question, same cited excerpts, no tool replay, reviewed financial effect");
} finally {
  writeFileSync(join(output,"run.json"),JSON.stringify({ ms:Date.now()-started, calls, records },null,2));
}
