// A test-only search transport. In production the Worker uses its own provider.
// A local research runner may answer numbered requests with actual public web
// responses. It never sees model keys, accounts, financial records or prompts.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Response } from "miniflare";

export function webTransport({ live, bridge, dir }) {
  const observations = [];
  const documents = new Map();
  const candidates = new Set();
  if (bridge && live) mkdirSync(dir + "/web", { recursive: true });
  async function send(id, action, payload) {
    if (!live) {
      if (action === "search") return { results: [{ title:"Quarterly industry activity", url:"https://data.example.org/industry",
        snippet:"Search-only claim: 999999",date:"2025-09-30",rerank_score:1 }] };
      return { content:"Market activity report. The median transaction price per unit was 24 dollars for the period. " +
        "The survey sampled independent retailers over three months. This is not a forecast." };
    }
    if (bridge) {
      const path = dir+"/web/"+id;
      writeFileSync(path+".tmp", JSON.stringify({action,payload}));
      renameSync(path+".tmp",path+".request.json");
      const deadline = Date.now()+45000;
      while (!existsSync(path+".response.json") && Date.now()<deadline) await sleep(150);
      return JSON.parse(readFileSync(path+".response.json","utf8"));
    }
    if (!process.env.DEEPSEEK_API_KEY) throw Error("No web provider configured");
    const r = await fetch("https://api.deepseek.com/v1/tools/"+action, {
      method:"POST",redirect:"error",signal:AbortSignal.timeout(40000),
      headers:{"content-type":"application/json",authorization:"Bearer "+process.env.DEEPSEEK_API_KEY},
      body:JSON.stringify(payload),
    });
    if (!r.ok) throw Error("Search HTTP "+r.status);
    return r.json();
  }
  async function perform(req) {
    // No unrestricted browsing from the local Worker. The ordinary page reader
    // falls back to the provider for selected public URLs.
    if (req.method==="GET" && candidates.has(req.url)) return new Response(null,{status:503});
    const action = req.url.endsWith("/search") ? "search":"fetch";
    if (req.method!=="POST" || !["https://api.deepseek.com/v1/tools/search","https://api.deepseek.com/v1/tools/fetch"].includes(req.url)) {
      return new Response("Blocked",{status:403});
    }
    const payload = await req.json();
    if (action==="fetch" && !candidates.has(payload.url)) throw Error("URL was not returned by search");
    const id = observations.length+1;
    const row = { id, action, requested:payload.query??payload.url, at:Date.now() };
    observations.push(row);
    console.log("evidence",id,action,row.requested);
    try {
      const data = await send(id,action,payload);
      if (action==="search") {
        for (const item of data.results) candidates.add(new URL(item.url).href.split("#")[0]);
        row.count = data.results.length;
      } else {
        if (!data.content) throw Error("No readable source");
        documents.set(payload.url,data.content);
        row.chars = data.content.length;
      }
      if (live && !bridge) writeFileSync(dir+"/source-"+id+".json", JSON.stringify(data));
      return Response.json(data);
    } catch (error) {
      row.error = error.name;
      return new Response(null,{status:503});
    } finally {
      row.ms = Date.now()-row.at;
    }
  }
  return { observations, documents, perform };
}
