import assert from "node:assert/strict";
import test from "node:test";
import { createReadingPass, finishReadingRequest, nextReading, readingPages, readingReceipt, restoreReading } from "./reading.ts";

const body = "\uFEFFFirst line\n" + "原文🙂".repeat(50_000) + "END";
const sources = [{ id:"current", version:"v1", files:["current.htm"], text:body },
  { id:"companion", version:"v2", files:["cover.htm","ex99.htm"], text:"Earnings\nLast qualification." }];

test("the delivery preserves every byte, including mid-line Unicode and enormous rows", async () => {
  for (const limit of [4, 13, 256, 80_000]) {
    const pages = readingPages(body, limit);
    assert.equal(pages.join(""), body);
    assert.ok(pages.every(page => new TextEncoder().encode(page).length <= limit));
  }
  assert.throws(() => readingPages("🌱", 3));
  await assert.rejects(createReadingPass([]), /empty/);
  await assert.rejects(createReadingPass([{ ...sources[0]!, text:" " }]), /empty/);
});

test("only successful deliveries advance the pinned reading pass, a retry cannot count twice", async () => {
  const pass = await createReadingPass(sources);
  assert.equal(pass.pages.filter(p=>p.id==="current").map(p=>p.body).join(""), body);
  assert.equal(pass.pages.at(-1)!.body, sources[1]!.text);
  const first = nextReading(pass);
  for (const reason of ["error", "aborted", "length"]) {
    finishReadingRequest(pass, reason);
    assert.equal(pass.completed, 0);
    assert.equal(nextReading(pass), first);
  }
  finishReadingRequest(pass, "toolUse");
  finishReadingRequest(pass, "stop");
  assert.equal(pass.completed, 1);
  const second = nextReading(pass);
  const resumed = await createReadingPass(sources);
  restoreReading(resumed,{...readingReceipt(pass),pending:pass.pending});
  assert.equal(nextReading(resumed),second);
  finishReadingRequest(resumed, "stop");
  assert.equal(resumed.completed,2);
  for (const changed of [{text:"new"}, {version:"new"}]) {
    const replaced = await createReadingPass([{...sources[0]!, ...changed}, sources[1]!]);
    restoreReading(replaced, readingReceipt(pass));
    assert.equal(replaced.completed, 0);
  }
  let last = "";
  while (resumed.completed < resumed.pages.length) {
    last = nextReading(resumed)!;
    finishReadingRequest(resumed,"toolUse");
  }
  assert.match(last, /Last qualification/);
  assert.equal(nextReading(resumed), undefined);
  assert.equal(readingReceipt(resumed).completed, readingReceipt(resumed).total);
  assert.doesNotMatch(JSON.stringify(readingReceipt(resumed)), /Last qualification/);
});
