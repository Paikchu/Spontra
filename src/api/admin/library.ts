import { withSourceReadings } from "../../foundation/filing-material/original.ts";
import { buildSourceSlices } from "../../foundation/filing-material/slices.ts";
import { getMaterialMarkdown } from "../../foundation/filing-material/markdown.ts";
import { preparePilotMaterial } from "./material-pilot.ts";
import type { MaterialState } from "../../foundation/filing-material/contract.ts";
import { TICKER_PATTERN } from "../../foundation/financials/runtime/policy.ts";
import { ASSEMBLE_STEP_FILENAME, leaseKey, listFilingMaterials, materialStateKey, readExtractionFiles, readFilingMaterialState, readMaterialSnapshot, requestFilingMaterial } from "../../foundation/filing-material/index.ts";
import { filingMaterialMeta, readFilingMarkdown } from "../../foundation/filing-material/read.ts";
import { readFilingReadable } from "../../foundation/filing-material/readable.ts";
import { withRuns } from "../../ai/durable-runs/binding.ts";
import { createAnalysisOperations, type AnalysisEnv } from "../../operations.ts";
import { D1SecRepository } from "../../agents/company/earnings/sec/d1.ts";
import type { SecFiling, SecFilingFeed } from "../../agents/company/earnings/sec/sec.ts";
import { selectLatestWorkflowFilings } from "../../lib/workflow-core.ts";
import { flushOutbox, outboxStatement } from "../../pipeline/outbox.ts";
import { materialRecoveryKey, materialPilotKey, isPilotMaterial } from "../../foundation/filing-material/store.ts";
import { authenticateAdmin } from "./auth.ts";
import { json } from "./http.ts";

const ACCESSION = /^\d{10}-\d{2}-\d{6}$/;

function stripStateFiles(state: MaterialState): MaterialState {
  if (state.status === "ready" || !("files" in state) || !state.files) return state;
  const copy = { ...state };
  delete copy.files;
  return copy;
}

export async function handleLibraryAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD)) return json({ error: "请登录财报管理后台。" }, 401);
  if (!env.DB) return json({ error: "数据服务暂时不可用。" }, 503);
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean).slice(2).map(decodeURIComponent);
  if (request.method === "GET" && parts[0] === "companies" && parts.length === 2 && TICKER_PATTERN.test(parts[1]!)) {
    return json({ materials: (await listFilingMaterials(env, parts[1]!)).map(stripStateFiles) });
  }
  if (request.method === "POST" && parts[0] === "companies" && parts.length === 3 && TICKER_PATTERN.test(parts[1]!) && parts[2] === "sync") {
    const ticker = parts[1]!;
    const cached = (await new D1SecRepository(env.DB).getCache<SecFilingFeed>(`sec:filings:${ticker}`))?.payload;
    let filings: SecFiling[] = cached?.filings ?? [];
    if (!filings.length) {
      const ops = createAnalysisOperations(env, fetch);
      const found = await ops.discover(ticker);
      await ops.publishFeed(found.feed);
      filings = found.filings;
    }
    const latest = selectLatestWorkflowFilings(filings);
    const selected = latest.length
      ? latest
      : filings.filter(f => /^(?:10-K|10-Q|20-F|40-F|8-K|6-K)(?:\/A)?$/.test(f.form)).slice(0, 4);
    for (const filing of selected) {
      await requestFilingMaterial(env, filingMaterialMeta(filing));
    }
    await flushOutbox(env);
    const prepareRunner = withRuns(env).MATERIAL_PREPARE_WORKFLOW;
    if (prepareRunner && selected.length) {
      await prepareRunner.create({
        id: `material-prepare-${ticker}-${Date.now()}`,
        params: { ticker, filings: selected.map(filingMaterialMeta) },
      }).catch(() => undefined);
    }
    return json({
      status: "synced",
      ticker,
      requested: selected.map(f => ({ accession: f.accessionNumber, form: f.form, filedAt: f.filingDate })),
    }, 202);
  }
  if (parts[0] === "materials" && TICKER_PATTERN.test(parts[1] ?? "") && ACCESSION.test(parts[2] ?? "")) {
    const ticker = parts[1]!, accession = parts[2]!;
    if (request.method === "POST" && parts.length === 4 && parts[3] === "prepare-pilot") return preparePilotMaterial(request, env, ticker, accession);
    const state = await readFilingMaterialState(env, ticker, accession);
    if (!state) return json({ error: "未找到该申报材料。" }, 404);
    if (request.method === "POST" && parts.length === 4 && parts[3] === "prepare") {
      if (await isPilotMaterial(env, ticker, accession)) return json({ error: "This accession is reserved for explicit shadow preparation; use prepare-pilot" }, 409);
      const body = await request.text();
      let options: { retryFailedSources?: boolean; requestId?: string };
      try {
        options = body ? JSON.parse(body) : {};
        if (!options || typeof options !== "object" || Array.isArray(options) || (options.retryFailedSources !== undefined && typeof options.retryFailedSources !== "boolean")) throw new Error("invalid options");
      } catch { return json({ error: "Invalid material preparation options" }, 400); }
      if (options.retryFailedSources === true) {
        if (typeof options.requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(options.requestId)) return json({error:"Failed-source retry requires a UUID requestId"},400);
        const receiptKey = `${materialRecoveryKey(ticker, accession)}:${options.requestId}`;
        const receipt = await env.DB.prepare("SELECT payload FROM sec_cache WHERE cache_key=?").bind(receiptKey).first();
        if (receipt) return json({ ...state, recoveryRequestId: options.requestId, reused: true }, 200);
        if (state.status !== "blocked") return json({error:"Explicit failed-source recovery requires a blocked material"},409);
        const pending: MaterialState = { status: "preparing", filing: state.filing, progress: "one explicit retry of failed sources; successful receipts retained" };
        const at = new Date().toISOString(), payload = JSON.stringify({ requestId: options.requestId, requestedAt: at });
        const first = "EXISTS (SELECT 1 FROM sec_cache WHERE cache_key=? AND json_extract(payload,'$.pending')=1)";
        await env.DB.batch([
          env.DB.prepare("INSERT INTO sec_cache(cache_key,payload,fetched_at) VALUES(?,?,?) ON CONFLICT(cache_key) DO NOTHING").bind(receiptKey,JSON.stringify({...JSON.parse(payload),pending:true}),at),
          env.DB.prepare(`INSERT INTO sec_cache(cache_key,payload,fetched_at) SELECT ?,?,? WHERE ${first} ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at`).bind(materialRecoveryKey(ticker,accession),payload,at,receiptKey),
          env.DB.prepare(`UPDATE sec_cache SET payload=?,fetched_at=? WHERE cache_key=? AND ${first}`).bind(JSON.stringify(pending),at,materialStateKey(ticker,accession),receiptKey),
          outboxStatement(env.DB,{type:"filing.material.requested",ticker,cik:state.filing.cik,detail:{accession,form:state.filing.form}},at,{sql:first,binds:[receiptKey]}),
          env.DB.prepare(`UPDATE sec_cache SET payload=json_remove(payload,'$.pending') WHERE cache_key=? AND ${first}`).bind(receiptKey,receiptKey),
        ]);
        await flushOutbox(env);
        const prepareRunner = withRuns(env).MATERIAL_PREPARE_WORKFLOW;
        if (prepareRunner) {
          await prepareRunner.create({
            id: `material-prepare-${ticker}-${accession}-${Date.now()}`,
            params: { ticker, filings: [state.filing], recoveryRequestId: options.requestId },
          }).catch(() => undefined);
        }
        return json({...pending,recoveryRequestId:options.requestId,reused:false},202);
      }
      const pending: MaterialState = { status: "preparing", filing: state.filing, progress: "awaiting accession archive" };
      await env.DB.batch([
        env.DB.prepare("UPDATE sec_cache SET payload = ?, fetched_at = ? WHERE cache_key = ?")
          .bind(JSON.stringify(pending), new Date().toISOString(), materialStateKey(ticker, accession)),
        outboxStatement(env.DB, { type: "filing.material.requested", ticker, cik: state.filing.cik, detail: { accession, form: state.filing.form } }),
      ]);
      await flushOutbox(env);
      const prepareRunner = withRuns(env).MATERIAL_PREPARE_WORKFLOW;
      if (prepareRunner) {
        await prepareRunner.create({
          id: `material-prepare-${ticker}-${accession}-${Date.now()}`,
          params: { ticker, filings: [state.filing] },
        }).catch(() => undefined);
      }
      return json(pending, 202);
    }
    if (request.method === "GET") {
      if (parts.length === 3) {
        const [pilot, stateRow, leaseRow] = await Promise.all([
          env.DB.prepare("SELECT payload FROM sec_cache WHERE cache_key=?").bind(materialPilotKey(ticker,accession)).first<{payload:string}>(),
          env.DB.prepare("SELECT fetched_at FROM sec_cache WHERE cache_key=?").bind(materialStateKey(ticker,accession)).first<{fetched_at:string}>(),
          state.status === "preparing"
            ? env.DB.prepare("SELECT payload FROM sec_cache WHERE cache_key=?").bind(leaseKey(state.filing)).first<{payload:string}>()
            : Promise.resolve(null),
        ]);
        const updatedAt = state.status === "preparing" ? (state.updatedAt ?? stateRow?.fetched_at) : undefined;
        let stalled = false;
        if (state.status === "preparing" && state.progress !== "awaiting accession archive" && updatedAt) {
          const lastMs = Date.parse(updatedAt);
          let leaseExpired = true;
          if (leaseRow?.payload) {
            try {
              const lease = JSON.parse(leaseRow.payload) as { expiresAt?: number };
              leaseExpired = !lease.expiresAt || lease.expiresAt <= Date.now();
            } catch { leaseExpired = true; }
          }
          stalled = Number.isFinite(lastMs) && (Date.now() - lastMs > 3 * 60_000) && leaseExpired;
        }
        let resolvedFiles = state.status !== "ready" ? state.files : undefined;
        if ((state.status === "preparing" || state.status === "blocked") && (!resolvedFiles || resolvedFiles.length === 0)) {
          resolvedFiles = await readExtractionFiles(env, state.filing, { stalled }).catch(() => []);
        } else if (state.status === "preparing" && resolvedFiles && resolvedFiles.length > 0) {
          const copy = resolvedFiles.map(f => ({ ...f }));
          const hasAssemble = copy.some(f => f.type === "ASSEMBLE" || f.filename === ASSEMBLE_STEP_FILENAME);
          if (!hasAssemble) {
            const allDone = copy.every(f => f.status === "done");
            copy.push({
              filename: ASSEMBLE_STEP_FILENAME,
              type: "ASSEMBLE",
              status: stalled && allDone ? "failed" : allDone ? "extracting" : "pending",
            });
          }
          if (stalled) {
            const active = copy.find(f => f.status === "extracting") ?? copy.find(f => f.status === "pending");
            if (active) active.status = "failed";
          }
          resolvedFiles = copy;
        }
        return json({
          ...state,
          ...(updatedAt ? { updatedAt } : {}),
          ...(stalled ? { stalled: true } : {}),
          ...(resolvedFiles && resolvedFiles.length ? { files: resolvedFiles } : {}),
          ...(pilot ? { pilot:JSON.parse(pilot.payload), resumeRequired:JSON.parse(pilot.payload).chunkStatus === "preparing" } : {}),
        });
      }
      if (state.status !== "ready") return json(state, 409);
      if (parts.length===4 && parts[3]==="slices") {
        if (url.searchParams.get("version") !== state.ref.version) return json({error:"材料版本已更新，请刷新。"},409);
        const snapshot = await withSourceReadings(env,await readMaterialSnapshot(env,state.ref));
        return json({ref:state.ref, slices:buildSourceSlices(snapshot)});
      }
      const markdown = parts.length === 4 && parts[3] === "markdown";
      const view = url.searchParams.get("view");
      if (markdown && view === "file") {
        if (url.searchParams.get("version") !== state.ref.version) return json({ error: "材料版本已更新，请刷新。" }, 409);
        const file = await getMaterialMarkdown(env, await readMaterialSnapshot(env, state.ref));
        if (!file) return json({ error: "未找到归档 Markdown。" }, 404);
        return new Response(file.body ?? await file.text(), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" } });
      }
      const snapshot = await readMaterialSnapshot(env, { ...state.ref, version: url.searchParams.get("version") ?? state.ref.version });
      if (parts.length === 4 && parts[3] === "index") {
        if (view !== "inputs") return json(snapshot);
        const {ref, tables, facts, documents} = snapshot;
        const codeSources = new Map(snapshot.blocks.filter(b => b.kind === "code").map(b => [b.id, b.sourceUrl]));
        return json({ref, tables, documents, facts: facts.map(f => {
          const originalUrl = codeSources.get(f.passageId);
          return originalUrl ? {...f, originalUrl} : f;
        })});
      }
      if (markdown) {
        const options = { anchor: url.searchParams.get("anchor") ?? undefined, cursor: url.searchParams.get("cursor") ?? undefined };
        return json(view === "readable" ? await readFilingReadable(env, snapshot, options) : await readFilingMarkdown(env, snapshot, options));
      }
    }
  }
  return json({ error: "Not found" }, 404);
}
