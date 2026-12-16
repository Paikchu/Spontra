import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { handleAdminGatewayRequest } from "./gateway.ts";
import type { ReportAdminPage } from "./types/admin.ts";
import { handleReportAdminRequest } from "./reports.ts";
import { handleBusinessMapAdminRequest } from "./business-map.ts";
import { manualWorkflowId, runManualFiling } from "../../pipeline/manual-filing.ts";
import type { EventMessage, ManualFilingMessage, TaskMessage } from "../../pipeline/messages.ts";
import { routeEvents } from "../../pipeline/router.ts";
import type { AnalysisEnv } from "../../operations.ts";

test("Admin sees and runs only the requested cold 8-K while automatic analysis and old tasks stay paused", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY,payload TEXT,fetched_at TEXT);
    CREATE TABLE sec_filings(filing_id TEXT PRIMARY KEY,ticker TEXT,accession_number TEXT,cik TEXT,form TEXT,filing_date TEXT,
     report_date TEXT,document_url TEXT,index_url TEXT,accepted_at TEXT,items TEXT,parser_version TEXT,ingest_status TEXT);
    CREATE TABLE filing_analyses(ticker TEXT,accession_number TEXT,status TEXT,reason TEXT,run_id TEXT,updated_at TEXT);
    CREATE TABLE sec_filing_summaries(ticker TEXT,accession_number TEXT,generated_at TEXT,payload TEXT);
    CREATE TABLE sec_analysis_jobs(job_id TEXT PRIMARY KEY,ticker TEXT,accession_number TEXT,analysis_version TEXT,status TEXT,
     current_stage TEXT,requested_by TEXT,workflow_instance_id TEXT,updated_at TEXT,completed_at TEXT,error_code TEXT);
    CREATE TABLE scheduled_analysis_setting(id TEXT PRIMARY KEY,enabled INTEGER,updated_at TEXT);
    CREATE TABLE scheduled_analysis_company(ticker TEXT PRIMARY KEY,enabled INTEGER,updated_at TEXT);
    CREATE TABLE scheduled_translation_company(ticker TEXT PRIMARY KEY,enabled INTEGER,updated_at TEXT);
    CREATE TABLE pipeline_outbox(id TEXT PRIMARY KEY,type TEXT,ticker TEXT,cik TEXT,task TEXT,detail TEXT,cause_id TEXT,created_at TEXT);
    CREATE TABLE publication_revisions(ticker TEXT,resource TEXT,revision TEXT,PRIMARY KEY(ticker,resource));
    CREATE TABLE admin_messages(id TEXT PRIMARY KEY,ticker TEXT,feature TEXT,outcome TEXT,detail TEXT,count INTEGER,created_at TEXT,updated_at TEXT,read_at TEXT);
    CREATE TABLE pipeline_due(ticker TEXT,task TEXT,due_at TEXT,first_requested_at TEXT,cause_id TEXT,held_at TEXT,PRIMARY KEY(ticker,task));
    INSERT INTO scheduled_analysis_setting VALUES('global',0,'2026-11-08T00:00:00.000Z');
    INSERT INTO scheduled_translation_company VALUES('ORCL',0,'2026-11-08T00:00:00.000Z');
    INSERT INTO pipeline_due VALUES('ORCL','filing-material','old','old','prior-filing','2026-12-10T00:00:00.000Z');
    INSERT INTO pipeline_due VALUES('ORCL','translate','old','old','prior-translation','2026-12-11T00:00:00.000Z');
  `);
  const db = {
    prepare(query: string) {
      let binds: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { binds = values; return this; },
        async all() { return { results: sql.prepare(query).all(...binds) }; },
        async first() { return sql.prepare(query).get(...binds) ?? null; },
        async run() { return this.execute(); },
        execute() { return { meta: { changes: Number(sql.prepare(query).run(...binds).changes) } }; },
      };
    },
    async batch(statements: { execute(): unknown }[]) {
      sql.exec("BEGIN");
      try {
        const result = statements.map(statement => statement.execute());
        sql.exec("COMMIT"); return result;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
  const accession="0001193125-26-495937", other="0001193125-26-495936";
  sql.prepare("INSERT INTO sec_cache VALUES (?,?,?)").run("sec:discovery:v1:ORCL", JSON.stringify({
    cik: "0001341439", name:"Oracle", accessions:[other], checkedAt:"2026-12-15T00:00:00.000Z",
    current: [accession, other].map((id,i)=>({accession:id, form:"8-K",items:"2.02",filingDate:i?"2026-12-12":"2026-12-14",reportDate:"",document:"orcl.htm"})),
  }),"today");
  const queued: ManualFilingMessage[] = [], released: TaskMessage[] = [], events: EventMessage[] = [];
  const runtime = { DB:db, REPORT_ADMIN_PASSWORD:"test-admin-password", SEC_AI_TICKERS:"ORCL", SEC_AI_ENABLED:"true",
    TASK_RUNS:{}, PIPELINE_EVENTS:{sendBatch:async(items:{body:EventMessage}[])=>{events.push(...items.map(x=>x.body));}},
    PIPELINE_TASKS:{ sendBatch:async(items:{body:TaskMessage|ManualFilingMessage}[])=>{
      for(const {body} of items) if(body.kind==="manual-filing") queued.push(body); else released.push(body);
    } } } as unknown as AnalysisEnv;
  const call = (route: string, requestId?: string) => handleAdminGatewayRequest(new Request(`https://spontra.test/api/admin/reports${route}`, {
    method: requestId ? "POST":"GET", headers:{origin:"https://spontra.test",...(requestId ? {"idempotency-key":requestId}: {})},
  }),runtime,handleReportAdminRequest);
  const list = await call("?ticker=ORCL&status=pending");
  assert.equal(list.status,200,await list.clone().text());
  const row = ((await list.json()) as ReportAdminPage).reports[0];
  assert.equal(row.accessionNumber,accession);
  assert.equal(row.indexed,0);
  assert.equal(row.automaticAnalysisPaused,true);

  const runRoute=`/ORCL/${accession}/analyze-only`;
  // Either request may reach the atomic insert first. Every retry of the winner
  // must see the same receipt, and both calls with the other key must conflict.
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const results=await Promise.all([...keys,...keys].map(key=>call(runRoute,key)));
  assert.equal(events.length,1);
  const winner=events[0]!.detail?.requestId;
  assert.ok(keys.some(key=>key===winner));
  for (const [i,response] of results.entries()) {
    assert.equal(response.status,keys[i%2]===winner?202:409,await response.clone().text());
  }
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sec_analysis_jobs").get()?.n,1);
  await routeEvents(runtime, events.splice(0));
  assert.equal(queued.length,1);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sec_filings").get()?.n,0);
  const afterQueue=((await (await call("?ticker=ORCL")).json()) as ReportAdminPage).reports[0];
  assert.equal(afterQueue.stage,"manual-material");
  assert.equal(afterQueue.status,"processing");

  const m=queued[0]!;
  let prepared=0, started=0;
  const deps: NonNullable<Parameters<typeof runManualFiling>[2]> = {
    prepare:async(_env,filing,opts)=>{
      ++prepared; assert.equal(filing.accession,accession); assert.equal(opts?.accessionOnly,true);
      return {status:"ready",filing,ref:{ticker:"ORCL",accession,version:"fixture"},snapshotKey:"fixture",markdownKey:"fixture",preparedAt:"2026-12-15",preparationVersion:"fixture"};
    },
    start:async(_env,ticker,opts)=>{
      ++started; assert.equal(ticker,"ORCL"); assert.equal(opts.accession,accession); assert.equal(opts.accessionOnly,true);
      sql.prepare("UPDATE sec_analysis_jobs SET status='running',current_stage='analysis' WHERE workflow_instance_id=?").run(manualWorkflowId(m));
      return {started:[accession],waiting:[]};
    },
  };
  assert.equal(await runManualFiling(runtime,m,deps),"done");
  assert.equal(await runManualFiling(runtime,m,deps),"done");
  assert.equal(prepared,1); assert.equal(started,1);
  assert.deepEqual(sql.prepare("SELECT filing_id FROM sec_filings").all().map(x=>x.filing_id),[accession]);
  assert.equal(sql.prepare("SELECT enabled FROM scheduled_analysis_setting").get()?.enabled,0);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM scheduled_analysis_company").get()?.n,0);
  assert.equal(sql.prepare("SELECT held_at FROM pipeline_due WHERE task='filing-material'").get()?.held_at,"2026-12-10T00:00:00.000Z");

  const published = await routeEvents(runtime,["report.published","content.published"].map(type=>({
    v:1,kind:"event",id:crypto.randomUUID(),causeId:null,type:type as "report.published" | "content.published",
    ticker:"ORCL",cik:null,task:null,at:new Date().toISOString(),detail:{mode:"accession-only",accession,form:"8-K"},
  })));
  assert.equal(published.runs,0);
  assert.equal(released.length,0);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM publication_revisions WHERE ticker='ORCL'").get()?.n,4);

  // A different accession can fail independently without starting a model or touching the first run.
  assert.equal((await call(`/ORCL/${other}/analyze-only`,crypto.randomUUID())).status,202);
  await routeEvents(runtime,events.splice(0));
  assert.equal(await runManualFiling(runtime,queued[1]!, {
    prepare:async(_env,filing)=>({status:"blocked",filing,issues:["missing mandatory exhibit"]}),
    start:async()=>{throw new Error("a blocked material must not run");},
  }),"done");
  assert.equal(sql.prepare("SELECT error_code FROM sec_analysis_jobs WHERE accession_number=?").get(other)?.error_code,"MANUAL_MATERIAL_BLOCKED");
  assert.equal(sql.prepare("SELECT status FROM sec_analysis_jobs WHERE accession_number=?").get(accession)?.status,"running");

  const bm = (route:string, body?:object)=>handleAdminGatewayRequest(new Request(`https://spontra.test/api/admin/business-map/scheduled-analysis${route}`,{
    method:body?"POST":"GET", headers:{origin:"https://spontra.test","Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})
  }), runtime, handleBusinessMapAdminRequest);
  const preview = await bm("/preview?ticker=ORCL");
  assert.equal(preview.status,200,await preview.clone().text());
  const approval=(await preview.json()) as {held:unknown; token:string};
  assert.deepEqual(approval.held,[{ticker:"ORCL",task:"filing-material",heldAt:"2026-12-10T00:00:00.000Z"}]);
  assert.equal((await bm("",{on:true,ticker:"ORCL"})).status,409);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM scheduled_analysis_company").get()?.n,0);
  assert.equal((await bm("",{on:true,ticker:"ORCL",resumeToken:approval.token})).status,200);
  assert.equal(sql.prepare("SELECT enabled FROM scheduled_analysis_company WHERE ticker='ORCL'").get()?.enabled,1);
  assert.equal(sql.prepare("SELECT enabled FROM scheduled_analysis_setting").get()?.enabled,0);
  assert.deepEqual(released.map(x=>x.task),["filing-material"]);
  assert.equal(sql.prepare("SELECT held_at FROM pipeline_due WHERE task='translate'").get()?.held_at,"2026-12-11T00:00:00.000Z");
  sql.close();
});
