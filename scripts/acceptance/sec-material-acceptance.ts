import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { z } from "zod";
import { documentHtml } from "../../src/foundation/publishing/artifact/document.ts";
import { filingFullText } from "../../src/foundation/filing-material/fulltext.ts";
import type { MaterialSnapshot } from "../../src/foundation/filing-material/contract.ts";

const args = process.argv.slice(2);
const option = (name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const base = (option("--base-url") ?? "http://127.0.0.1:8799").replace(/\/$/, "");
const tickers = (option("--tickers") ?? "CRWV,ORCL").split(",").map(value => value.trim().toUpperCase());
const forms = (option("--forms") ?? "10-Q").split(",").map(value => value.trim().toUpperCase());
const output = resolve(option("--output") ?? ".audit/sec-material-acceptance");
const key = process.env[option("--key-env") ?? "SEC_ACCEPTANCE_KEY"];
const maxMinutes = Number(option("--timeout-minutes") ?? "240");
const deadline = Date.now() + maxMinutes * 60_000;
const materialRefSchema = z.object({ ticker: z.string(), accession: z.string(), version: z.string() });
const semanticAuditPointerSchema = z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), key: z.string().min(1), verdict: z.literal("pass"), complete: z.literal(true) });
const reportBlockSchema = z.object({ id: z.string(), title: z.string(), sources: z.array(z.string()), html: z.string(), state: z.enum(["draft", "passed", "conservative", "safe-layout"]) }).passthrough();
const documentSchema = z.object({ schema: z.literal("analysis-artifact.v1"), kind: z.literal("filing-report"), ticker: z.string(), subject: z.string(), version: z.number().int(),
  lang: z.string(), title: z.string(), blocks: z.array(reportBlockSchema),
  charts: z.array(z.object({ id: z.string(), title: z.string(), svg: z.string(), points: z.array(z.object({ series: z.string(), period: z.string(), text: z.string() })) }).passthrough()),
  sources: z.array(z.object({ id: z.string(), title: z.string(), url: z.string().nullable(), kind: z.enum(["sec", "web", "data"]) }).passthrough()) }).passthrough();
const modelCallSchema = z.object({ at: z.string(), runId: z.string().nullable(), stage: z.string(), provider: z.string(), model: z.string(), reasoning: z.string().nullable(),
  inputTokens: z.number().int().nonnegative(), cachedTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), reasoningTokens: z.number().int().nonnegative().nullable(), durationMs: z.number().int().nonnegative(), outcome: z.enum(["ok", "error", "timeout"]) }).strict();
const readingSchema = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/), completed: z.number().int().positive(), total: z.number().int().positive(),
  deliveredChars: z.number().int().positive(),
  inputs: z.array(z.object({id: z.string(), version: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), chars: z.number().int().positive(), files: z.array(z.string()), visual: z.boolean()})).nonempty(),
});
const semanticReceiptSchema = z.object({
  mode: z.literal("independent-review.v1"), independentSemanticReview: z.literal(true),
  review: z.object({ verdict: z.literal("approve"), runId: z.string(), rounds: z.array(z.object({ verdict:z.string() })).nonempty() }),
  runId: z.string(), version: z.number(), hash: z.string(), computations: z.array(z.string()),
  reading: readingSchema, materials: z.array(materialRefSchema),
});
const entrySchema = z.object({ role: z.enum(["subject", "comparison"]), filing: z.object({ ticker: z.string(), form: z.string(), filingDate: z.string(), accessionNumber: z.string() }).passthrough(), sessionId: z.string(), material: z.unknown() }).passthrough();
const runSchema = z.object({ id: z.string(), discoveredAt: z.string(), entries: z.array(entrySchema) }).passthrough();
const statusSchema = z.array(z.object({ filing: z.object({ accessionNumber: z.string(), form: z.string() }).passthrough(), sessionId: z.string(),
  material: z.object({ status: z.string() }).passthrough().nullable(), analysis: z.object({ status: z.string(), reason: z.string().nullable(), run_id: z.string().nullable() }).passthrough().nullable(),
  complete: z.boolean(), passed: z.boolean(), issues: z.array(z.string()), calls: z.number() }).passthrough());
const markdownSchema = z.object({ key: z.string(), bytes: z.number().int().nonnegative(), chars: z.number().int().nonnegative() });
const textRangeSchema = z.object({ anchorOffset: z.number().int().nonnegative(), offset: z.number().int().nonnegative(), length: z.number().int().nonnegative(), chars: z.number().int().nonnegative(), sha256: z.string() });
const tableCatalogSchema = z.array(z.object({ tableId: z.string(), documentId: z.string(), title: z.string(), description: z.string(), filename: z.string(),
  csvKey: z.string().optional(), sha256: z.string(), sourceUrl: z.string(), anchor: z.string(), form: z.string(), filedAt: z.string(), reportDate: z.string(),
  unit: z.string().nullable(), notes: z.array(z.string()), rowHeader: z.string(), columns: z.array(z.string()), rowCount: z.number().int().nonnegative(), columnCount: z.number().int().positive(),
  locator: z.object({ start: z.number().nullable(), end: z.number().nullable(), page: z.number().nullable() }), markdownRange: textRangeSchema.nullable() }).passthrough());
const exportSchema = z.object({ filing: entrySchema.shape.filing, fullText:z.string().min(1),
  snapshot: z.object({ format: z.literal("filing-material.index.v2"), ref: materialRefSchema, markdown: markdownSchema,
    blocks: z.array(z.object({ id: z.string(), range: textRangeSchema.nullable() }).passthrough()),
    coverage: z.unknown(), documents: z.array(z.unknown()), tables: z.array(z.object({ tableId: z.string(), filename: z.string(), description: z.string() }).passthrough()) }).passthrough(),
  csvFiles: z.array(z.object({ tableId: z.string(), filename: z.string(), csv: z.string(), sha256: z.string() })),
  tableCatalog: tableCatalogSchema,
  artifact: z.object({ title: z.string(), html: z.string(), css: z.string(), hash: z.string() }).passthrough(),
  document: documentSchema, work: z.object({ material: materialRefSchema, periodic: z.object({ materials: z.array(materialRefSchema), numericVersion:z.literal("bound-metric.v1"), computed:z.record(z.string(), z.unknown()), reading:readingSchema, semanticAuditReceipt: semanticAuditPointerSchema }).passthrough() }).passthrough(),
  semanticAuditReceipt: semanticAuditPointerSchema, modelCalls: z.array(modelCallSchema),
  formalRead: z.unknown(), turns: z.array(z.unknown()), checks: z.array(z.unknown()), recheck: z.unknown(),
  sourceCheck: z.object({ reading:readingSchema, tools: z.record(z.string(), z.number().int().nonnegative()), citations: z.array(z.unknown()), claims: z.array(z.unknown()) }).passthrough(),
  preprocessing: z.object({ currentMaterialRunId: z.string(), sourceLayout: z.unknown(), ledgerMeaning:z.string() }).passthrough(),
  status: z.object({ sessionId:z.string(), passed: z.boolean(), issues: z.array(z.string()) }).passthrough(),
}).passthrough();

async function request(path: string, body?: unknown): Promise<unknown> {
  const headers = new Headers({ "content-type": "application/json" });
  if (key) headers.set("x-acceptance-key", key);
  const response = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST", headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10 * 60_000) });
  const type = response.headers.get("content-type") ?? "unknown";
  const text = await response.text();
  if (!type.toLowerCase().includes("json")) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1] ?? text.replace(/<[^>]*>/g, " ");
    throw new Error(`Acceptance ${path} HTTP ${response.status}, expected JSON but received ${type}: ${title.replace(/\s+/g, " ").trim().slice(0, 300)}`);
  }
  let content: unknown;
  try { content = JSON.parse(text); }
  catch { throw new Error(`Acceptance ${path} HTTP ${response.status}, invalid JSON response (${type})`); }
  if (!response.ok) throw new Error(`Acceptance ${path} HTTP ${response.status}: ${JSON.stringify(content)}`);
  return content;
}

function assertTime(): void {
  if (Date.now() > deadline) throw new Error(`Acceptance did not finish within ${maxMinutes} minutes`);
}

async function saveJson(path: string, data: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
}

const entryDirectory = (entry: z.infer<typeof entrySchema>) => join(output, `${entry.filing.ticker}_${entry.filing.filingDate}_${entry.filing.form}_${entry.filing.accessionNumber}`);
const materialPackageSchema = exportSchema.pick({ snapshot: true, fullText: true, csvFiles: true, tableCatalog: true }).extend({ originals: z.array(z.unknown()) });
async function saveMaterialPackage(runId: string, entry: z.infer<typeof entrySchema>): Promise<void> {
  const payload = materialPackageSchema.parse(await request(`/acceptance/material?runId=${encodeURIComponent(runId)}&accession=${encodeURIComponent(entry.filing.accessionNumber)}`));
  const directory = entryDirectory(entry);
  await mkdir(directory, { recursive: true });
  const reconstructed = filingFullText(payload.snapshot as unknown as MaterialSnapshot);
  if (reconstructed.content !== payload.fullText) throw Error("Full text differs from pinned passages");
  await writeFile(join(directory,"fulltext.txt"),payload.fullText);
  await saveJson(join(directory, "snapshot.json"), payload.snapshot);
  await saveJson(join(directory, "manifest.json"), payload.snapshot.documents);
  await saveJson(join(directory, "coverage.json"), payload.snapshot.coverage);
  await saveJson(join(directory, "tables.json"), payload.tableCatalog);
  await saveJson(join(directory, "originals-check.json"), payload.originals);
  for (const table of payload.csvFiles) {
    if (digest(table.csv) !== table.sha256) throw new Error(`Downloaded CSV hash differs from the source table: ${table.tableId}`);
    const folder = join(directory, "tables", table.tableId);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, table.filename.replace(/[\\/]/g, "_")), table.csv);
  }
  await saveJson(join(directory, "material-verdict.json"), { passed: true, role: entry.role, ref: payload.snapshot.ref, tables: payload.csvFiles.length,
    checks: ["original-source-hashes", "coverage", "table-catalog", "csv-cell-equality", "csv-hashes", "full-text-identity"] });
  console.log(JSON.stringify({ event: "material-verified", ticker: entry.filing.ticker, accession: entry.filing.accessionNumber, role: entry.role,
    bytes: new TextEncoder().encode(payload.fullText).length, tables: payload.csvFiles.length, directory }));
}

const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const stable = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

async function downloadSemanticAudit(runId: string, payload: z.infer<typeof exportSchema>, directory: string): Promise<void> {
  const accession = payload.filing.accessionNumber;
  const path = `/acceptance/file?runId=${encodeURIComponent(runId)}&accession=${encodeURIComponent(accession)}&kind=semantic-audit`;
  const headers = new Headers();
  if (key) headers.set("x-acceptance-key", key);
  const response = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(10 * 60_000) });
  const type = response.headers.get("content-type") ?? "unknown";
  if (!response.ok || !type.toLowerCase().includes("json")) throw new Error(`Acceptance ${path} HTTP ${response.status}, expected JSON but received ${type}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await writeFile(join(directory, "semantic-audit.json"), bytes);
  const receipt = semanticReceiptSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const pointer = payload.work.periodic.semanticAuditReceipt;
  const material = payload.work.material;
  const document = payload.document;
  const session = payload.status.sessionId;
  if (receipt.runId !== session || receipt.review.runId !== session || receipt.review.rounds.at(-1)?.verdict !== "approve" ||
      stable(pointer) !== stable(payload.semanticAuditReceipt) || digest(bytes) !== pointer.digest ||
      pointer.key !== `filing-impacts/receipts/${material.ticker}/${session}/v${document.version}-${pointer.digest.slice(0,12)}.json`)
    throw new Error("Independent review receipt mismatch");
  if (stable(material) !== stable(payload.snapshot.ref) || material.accession !== accession || material.ticker !== payload.filing.ticker ||
      stable(receipt.materials) !== stable(payload.work.periodic.materials) || stable(receipt.materials[0]) !== stable(material))
    throw new Error("Material version mismatch");
  if (document.ticker !== material.ticker || document.subject !== accession || documentHtml(document) !== payload.artifact.html ||
      digest(`${payload.artifact.html}\n${payload.artifact.css}`) !== payload.artifact.hash ||
      receipt.hash !== payload.artifact.hash || receipt.version !== document.version)
    throw new Error("Report differs from the reviewed version");
  const reading = receipt.reading;
  if (reading.completed !== reading.total || reading.deliveredChars !== reading.inputs.reduce((n,r)=>n+r.chars,0) ||
      reading.inputs[0]!.sha256 !== digest(payload.fullText) || reading.inputs[0]!.version !== material.version ||
      reading.inputs.some(i=>!receipt.materials.some(m=>m.version === i.version)) ||
      stable(reading) !== stable(payload.work.periodic.reading) || stable(reading) !== stable(payload.sourceCheck.reading))
    throw new Error("Full-text reading proof mismatch");
  if (stable(receipt.computations) !== stable(Object.keys(payload.work.periodic.computed).sort()))
    throw new Error("Calculation list differs from the verified plan");
  await saveJson(join(directory,"semantic-audit-check.json"), { passed:true, pointer, reading, version:document.version,
    computations:receipt.computations.length, rounds:receipt.review.rounds.length, hash:receipt.hash });
}

await mkdir(output, { recursive: true });
const health = z.object({ modelConfigured: z.boolean(), judgeConfigured: z.boolean(), browserConfigured: z.boolean(), aiConfigured: z.boolean() }).passthrough().parse(await request("/acceptance/health"));
await saveJson(join(output, "health.json"), health);
if (!health.modelConfigured || !health.judgeConfigured || !health.browserConfigured || !health.aiConfigured) throw new Error("Real model, judge, Browser Rendering and Workers AI bindings are required");

const resumed = option("--run-id");
const run = resumed ? runSchema.parse(JSON.parse(await readFile(join(output, "run.json"), "utf8"))) : runSchema.parse(await request("/acceptance/discover", { tickers, forms }));
if (resumed && run.id !== resumed) throw new Error("--run-id does not match output/run.json");
const subjects = run.entries.filter(entry => entry.role === "subject");
if (!subjects.length) throw new Error("SEC acceptance requires at least one subject filing");
const sessions = new Set(subjects.map(entry => entry.sessionId));
if (sessions.size !== subjects.length) throw new Error("Duplicate SEC acceptance session");
await saveJson(join(output, "run.json"), run);
console.log(JSON.stringify({ event: "acceptance-start", runId: run.id, filings: run.entries.map(entry => entry.filing), output }));

for (const entry of run.entries) {
  let ready = false;
  while (!ready) {
    assertTime();
    const result = z.array(z.object({ accession: z.string(), state: z.object({ status: z.string() }).passthrough() })).parse(await request("/acceptance/prepare", { runId: run.id, accession: entry.filing.accessionNumber, maxDocuments: 8 }));
    const state = result.find(item => item.accession === entry.filing.accessionNumber)!.state;
    console.log(JSON.stringify({ event: "material-progress", accession: entry.filing.accessionNumber, status: state.status, progress: state.progress, material: state.ref }));
    await appendFile(join(output, "material-progress.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), runId: run.id, accession: entry.filing.accessionNumber, ...state })}\n`);
    await saveJson(join(output, `${entry.filing.ticker}-${entry.filing.form}-${entry.filing.accessionNumber}-material-status.json`), state);
    if (state.status === "blocked") throw new Error(`Material blocked for ${entry.filing.accessionNumber}: ${JSON.stringify(state)}`);
    ready = state.status === "ready";
    if (ready) { entry.material = state.ref; await saveJson(join(output, "run.json"), run); }
    else await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

await Promise.all(run.entries.map(entry => saveMaterialPackage(run.id, entry)));

const before = statusSchema.parse(await request(`/acceptance/status?runId=${encodeURIComponent(run.id)}`));
for (const entry of subjects) {
  const status = before.find(item => item.sessionId === entry.sessionId);
  if (status?.analysis?.run_id === entry.sessionId) continue;
  await request("/acceptance/start", { runId: run.id, accession: entry.filing.accessionNumber });
}

let finalStatus: z.infer<typeof statusSchema> = [];
let last = "";
while (true) {
  assertTime();
  finalStatus = statusSchema.parse(await request(`/acceptance/status?runId=${encodeURIComponent(run.id)}`));
  const returned = new Set(finalStatus.map(item => item.sessionId));
  if (finalStatus.length !== sessions.size || ![...sessions].every(id => returned.has(id))) {
    throw new Error("SEC status did not cover the discovered subject sessions");
  }
  await saveJson(join(output, "status.json"), finalStatus);
  const progress = finalStatus.map(item => ({ form: item.filing.form, sessionId: item.sessionId, calls: item.calls, complete: item.complete, passed: item.passed, analysis: item.analysis, issues: item.issues }));
  const line = JSON.stringify(progress);
  if (line !== last) { console.log(JSON.stringify({ event: "report-progress", entries: progress })); last = line; }
  if (finalStatus.some(item => item.analysis?.status === "failed")) {
    await saveJson(join(output, "failed-run-records.json"), await request(`/acceptance/records?runId=${encodeURIComponent(run.id)}`));
    throw new Error("A real report session failed; inspect status.json and failed-run-records.json");
  }
  if (finalStatus.every(item => item.complete)) break;
  await new Promise(resolve => setTimeout(resolve, 5000));
}

const verdicts: Array<{ ticker: string; form: string; accession: string; passed: boolean; issues: string[]; directory: string }> = [];
for (const entry of subjects) {
  const payload = exportSchema.parse(await request(`/acceptance/export?runId=${encodeURIComponent(run.id)}&accession=${encodeURIComponent(entry.filing.accessionNumber)}`));
  const directory = entryDirectory(entry);
  await mkdir(directory, { recursive: true });
  if (payload.status.sessionId !== entry.sessionId || await readFile(join(directory, "fulltext.txt"), "utf8") !== payload.fullText)
    throw Error("The run or its full text changed after preparation");
  await downloadSemanticAudit(run.id, payload, directory);
  await saveJson(join(directory, "manifest.json"), payload.snapshot.documents);
  await saveJson(join(directory, "coverage.json"), payload.snapshot.coverage);
  await saveJson(join(directory, "snapshot.json"), payload.snapshot);
  await saveJson(join(directory, "tables.json"), payload.tableCatalog);
  for (const table of payload.csvFiles) {
    if (createHash("sha256").update(table.csv, "utf8").digest("hex") !== table.sha256) throw new Error(`Downloaded CSV hash differs from the source table: ${table.tableId}`);
    const folder = join(directory, "tables", table.tableId);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, table.filename.replace(/[\\/]/g, "_")), table.csv);
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${payload.artifact.title.replace(/[<>&]/g, "")}</title><style>${payload.artifact.css}</style></head><body>${payload.artifact.html}</body></html>`;
  await writeFile(join(directory, "report.html"), html);
  await saveJson(join(directory, "report.json"), payload.document);
  await saveJson(join(directory, "formal-read.json"), payload.formalRead);
  await saveJson(join(directory, "work.json"), payload.work);
  await saveJson(join(directory, "turns.json"), payload.turns);
  await saveJson(join(directory, "checks.json"), payload.checks);
  await saveJson(join(directory, "model-calls.json"), payload.modelCalls);
  await saveJson(join(directory, "recheck.json"), payload.recheck);
  await saveJson(join(directory, "source-check.json"), payload.sourceCheck);
  await saveJson(join(directory, "preprocessing.json"), payload.preprocessing);
  await saveJson(join(directory, "verdict.json"), payload.status);
  verdicts.push({ ticker: entry.filing.ticker, form: entry.filing.form, accession: entry.filing.accessionNumber, passed: payload.status.passed, issues: payload.status.issues, directory });
}
await saveJson(join(output, "verdict.json"), { runId: run.id, finishedAt: new Date().toISOString(), passed: verdicts.every(item => item.passed), entries: verdicts });
console.log(JSON.stringify({ event: "acceptance-finished", runId: run.id, entries: verdicts }));
if (verdicts.some(item => !item.passed)) process.exitCode = 1;
