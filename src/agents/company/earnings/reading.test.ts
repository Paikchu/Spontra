import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import type { MaterialAttachmentEntry, MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import { completeExhibit, graphicInputs, isResultsExhibit, resultsGraphics } from "./reading.ts";
import { createReadingPass } from "../../../ai/pi/reading.ts";

const entry: MaterialAttachmentEntry = {
  id: "attachment", type: "EX-99.1", filename: "release.pdf", contentType: "application/pdf",
  description: "", tier: "lazy-pdf", url: "https://example.test/release.pdf",
  bytes: 12, start: null, end: null, container: null,
};
test("read all exhibit pages in order, filling scanned pages through OCR without silent truncation", async () => {
  assert.equal(isResultsExhibit(entry), true);
  assert.equal(isResultsExhibit({...entry,type:"EX-31",filename:"cert.pdf"}),false);
  const text = await completeExhibit(entry,async request => ({
    mode: request.useVision?"vision":"pdf-text", totalPages:6,
    sources:request.useVision ? [{ref:"scan",text:"scanned: "+request.pages}] :
      [0,1,2].map(i=>Number(request.cursor??0)+1+i).map(n=>({ref:"p"+n,text:"[Page "+n+"/6]\n"+(n===5?"":"line "+n)})),
    nextCursor:request.cursor||request.useVision ? null : "3",
  }));
  assert.match(text,/line 1[\s\S]*line 4[\s\S]*scanned: 5[\s\S]*line 6/);
  await assert.rejects(completeExhibit(entry,async()=>({
    mode:"pdf-text",totalPages:1,sources:[{ref:"p1",text:"first only"}],nextCursor:"0",
  })),/INCOMPLETE_EARNINGS_EXHIBIT/);
  await assert.rejects(completeExhibit(entry,async()=>({
    mode:"pdf-text",totalPages:5,sources:[{ref:"p1",text:"first only"}],nextCursor:null,
  })),/INCOMPLETE_EARNINGS_EXHIBIT/);
});

test("embedded earnings images are pinned, ordered and fetched only on their delivery turn",async()=>{
  const image={...entry, filename:"graph.jpg", url:"https://example.test/graph.jpg",type:"GRAPHIC",tier:"lazy-image",start:1,end:3};
  const snapshot={
    ref:{version:"pin"},filing:{form:"8-K",primaryDocument:"main.htm"},
    documents:[{id:"d",filename:"release.htm",type:"EX-99.1"},{id:"s",type:"SUBMISSION",bytes:5,rawKey:"sub"}],
    blocks:[image.url,image.url,"https://untrusted.invalid/not-in-filing.jpg"].map((url,i)=>({
      documentId:"d",kind:"image",id:"b"+i,text:"![chart]("+url+")",
    })),
    attachments:[image,{...image,id:"unrelated",url:"https://example.test/other.jpg"}],
  } as unknown as MaterialSnapshot;
  const items=resultsGraphics(snapshot);
  assert.deepEqual(items.map(i=>i.ref),["b0"]);
  let reads=0;
  const env={SEC_FILINGS:{get:async (key:string,opts:unknown)=>{
    reads++;
    assert.equal(key,"sub");
    assert.deepEqual(opts,{range:{offset:1,length:2}});
    return new Response(new Uint8Array([1,2]));
  }}} as unknown as AnalysisEnv;
  const pass=await createReadingPass(graphicInputs(env,snapshot,"8-K",items));
  assert.equal(reads,0);
  assert.deepEqual(pass.inputs[0]!.files,["graph.jpg"]);
  assert.deepEqual(await pass.pages[0]!.images!(),[{type:"image",mimeType:"image/jpeg",data:"AQI="}]);
  items[0]!.entry.end=42;
  await assert.rejects(pass.pages[0]!.images!(),/INVALID_ATTACHMENT_RANGE/);
  assert.equal(reads,1);
});
