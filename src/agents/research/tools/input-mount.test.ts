import assert from "node:assert/strict";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import type { DurableObjectStorageLike } from "@cloudflare/computer";
import { WORKSPACE_IN, WORKSPACE_OUT } from "../../../ai/computer/contract.ts";
import { mountWorkspaceFiles, resetWorkspacePaths } from "../../../ai/computer/fs-helpers.ts";
import {
  createReadOnlyInputMount,
  priorFilingFileName,
  replaceResearchInputFiles,
  type PriorFilingManifestEntry,
} from "./input-mount.ts";

const cfStub = "data:text/javascript,export class WorkerEntrypoint{};export class RpcTarget{};export class DurableObject{}";
const hooks = modules.registerHooks?.({
  resolve: (id, ctx, next) => (id === "cloudflare:workers" ? { shortCircuit: true, url: cfStub } : next(id, ctx)),
});
if (!hooks) {
  modules.register(
    "data:text/javascript,"
      + encodeURIComponent(
        `export function resolve(id, ctx, next) { return id === "cloudflare:workers" ? { shortCircuit: true, url: ${JSON.stringify(cfStub)} } : next(id, ctx); }`,
      ),
  );
}
const { Workspace } = await import("@cloudflare/computer");
const { createResearchPiTools } = await import("./registry.ts");
hooks?.deregister();

function makeNodeSqliteStorage(db: DatabaseSync): { sql: SqlStorage; storage: DurableObjectStorageLike } {
  const exec = (query: string, ...bindings: unknown[]) => {
    const stmt = db.prepare(query);
    const rows = stmt.columns().length > 0
      ? stmt.all(...(bindings as SQLInputValue[]))
      : (stmt.run(...(bindings as SQLInputValue[])), []);
    return {
      toArray: () => rows,
      one: () => rows[0],
      [Symbol.iterator]: () => rows[Symbol.iterator](),
    };
  };
  const sql = { exec } as unknown as SqlStorage;
  const storage: DurableObjectStorageLike = {
    sql: { exec } as DurableObjectStorageLike["sql"],
    transactionSync<T>(closure: () => T): T {
      return closure();
    },
  };
  return { sql, storage };
}

describe("createReadOnlyInputMount", () => {
  it("serves nested /workspace/in files read-only through @cloudflare/computer and enforces EROFS on writes", async (t) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const { sql, storage } = makeNodeSqliteStorage(db);

    const prior: PriorFilingManifestEntry = {
      accessionNumber: "0001-25-000010",
      form: "10-Q",
      filingDate: "2025-11-01",
      reportDate: "2025-09-30",
      documentUrl: "https://example.test/10q",
      fileName: priorFilingFileName({ filingDate: "2025-11-01", form: "10-Q", accessionNumber: "0001-25-000010" }),
    };
    let priorLoadCount = 0;

    const inputMount = createReadOnlyInputMount({
      sql: () => sql,
      listPriorFilings: async () => [prior],
      loadPriorFiling: async (acc) => {
        priorLoadCount += 1;
        return acc === prior.accessionNumber
          ? "# Prior 10-Q\nPrior quarter revenue was $84.2 billion.\n"
          : null;
      },
    });

    await replaceResearchInputFiles(sql, [
      { path: `${WORKSPACE_IN}/filing-meta.json`, content: JSON.stringify({ ticker: "TEST", form: "10-K" }) },
      { path: `${WORKSPACE_IN}/filing/fulltext.txt`, content: "Item 7 MD&A\nRevenue reached $95.4 billion.\n" },
      { path: `${WORKSPACE_IN}/financials-history.csv`, content: "period,revenue\n2025Q3,84200\n2025Q4,95400\n" },
    ]);

    const workspace = new Workspace({
      storage,
      sessionId: "test-input-mount",
      mounts: { [WORKSPACE_IN]: inputMount },
      backends: [],
    });

    // Listing root and nested directories works without triggering lazy prior loading.
    const rootEntries = await workspace.fs.readdir(WORKSPACE_IN);
    assert.deepEqual(
      rootEntries.map((e) => e.name).sort(),
      ["filing", "filing-meta.json", "financials-history.csv", "prior-filings"],
    );
    assert.equal(priorLoadCount, 0);

    // Direct reads and grep on /workspace/in work natively.
    const fulltext = await workspace.fs.readFile(`${WORKSPACE_IN}/filing/fulltext.txt`, "utf8");
    assert.match(fulltext, /95\.4 billion/);

    const found = await workspace.fs.find(WORKSPACE_IN);
    assert.ok(found.some((entry) => entry.path === `${WORKSPACE_IN}/filing/fulltext.txt`));
    assert.ok(found.some((entry) => entry.path === `${WORKSPACE_IN}/prior-filings/${prior.fileName}`));

    // Lazy prior filing loads once on read, then serves from SQLite cache.
    const priorPath = `${WORKSPACE_IN}/prior-filings/${prior.fileName}`;
    const firstPriorRead = await workspace.fs.readFile(priorPath, "utf8");
    assert.match(firstPriorRead, /84\.2 billion/);
    assert.equal(priorLoadCount, 1);
    const secondPriorRead = await workspace.fs.readFile(priorPath, "utf8");
    assert.equal(secondPriorRead, firstPriorRead);
    assert.equal(priorLoadCount, 1);

    // VFS enforces EROFS on mutating calls targeting /workspace/in.
    await assert.rejects(
      () => workspace.fs.writeFile(`${WORKSPACE_IN}/filing-meta.json`, '{"tampered":true}'),
      /EROFS|read-only/i,
    );
    await assert.rejects(
      () => workspace.fs.rm(`${WORKSPACE_IN}/filing-meta.json`),
      /EROFS|read-only/i,
    );

    // Output directory and sibling /workspace files remain writable even with read-only /workspace/in mounted.
    await resetWorkspacePaths(workspace.fs, [WORKSPACE_OUT]);
    await mountWorkspaceFiles(workspace.fs, [{ path: "/workspace/plan.json", content: '{"ok":true}' }]);
    assert.equal(await workspace.fs.readFile("/workspace/plan.json", "utf8"), '{"ok":true}');
    await workspace.fs.writeFile(`${WORKSPACE_OUT}/report.md`, "# Report\nOK");
    assert.equal(await workspace.fs.readFile(`${WORKSPACE_OUT}/report.md`, "utf8"), "# Report\nOK");

    // Pi tool wrapper blocks mutating calls and path traversal targeting /workspace/in, while allowing /workspace/notes.md.
    const tools = createResearchPiTools(workspace);
    const writeTool = tools.find((tool) => tool.name === "write")!;
    const deleteTool = tools.find((tool) => tool.name === "delete")!;
    const siblingWrite = await writeTool.execute(
      { path: "/workspace/notes.md", content: "working note" },
      { callId: "c0", conversationId: 1 } as never,
      {} as never,
    );
    assert.equal(siblingWrite.isError, false);
    assert.equal(await workspace.fs.readFile("/workspace/notes.md", "utf8"), "working note");
    const directWrite = await writeTool.execute(
      { path: `${WORKSPACE_IN}/filing-meta.json`, content: "hacked" },
      { callId: "c1", conversationId: 1 } as never,
      {} as never,
    );
    assert.equal(directWrite.isError, true);

    const traversalDelete = await deleteTool.execute(
      { path: `${WORKSPACE_OUT}/../in/filing-meta.json` },
      { callId: "c2", conversationId: 1 } as never,
      {} as never,
    );
    assert.equal(traversalDelete.isError, true);

    // Original content untouched.
    assert.equal(
      JSON.parse(await workspace.fs.readFile(`${WORKSPACE_IN}/filing-meta.json`, "utf8")).ticker,
      "TEST",
    );
  });
});
