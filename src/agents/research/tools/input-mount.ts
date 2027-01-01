import type { PassthroughMount } from "@cloudflare/computer";
import { WORKSPACE_IN } from "../../../ai/computer/contract.ts";
import { sha256 } from "../../../lib/sha256.ts";

const FILE_MODE = 0o444;
const DIR_MODE = 0o555;
const PRIOR_DIR = "prior-filings";
const encoder = new TextEncoder();

export type PriorFilingManifestEntry = {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate?: string | null;
  acceptedAt?: string | null;
  documentUrl?: string | null;
  fileName: string;
};

export type StoredInputFileRow = {
  path: string;
  content: ArrayBuffer | string;
  sha256: string;
  size: number;
  updated_at: number;
};

function toBytes(value: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return encoder.encode(String(value));
}

function normalizeRelPath(raw: string): string | null {
  const cleaned = raw.replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return null;
  }
  return parts.join("/");
}

export function priorFilingFileName(entry: { filingDate: string; form: string; accessionNumber: string }): string {
  const safeDate = (entry.filingDate || "unknown").replace(/[^0-9-]/g, "");
  const safeForm = (entry.form || "filing").replace(/[^A-Za-z0-9.-]/g, "-");
  const safeAcc = entry.accessionNumber.replace(/[^A-Za-z0-9.-]/g, "-");
  return `${safeDate}_${safeForm}_${safeAcc}.txt`;
}

export function inputRelPathFromAbsolute(absPath: string): string | null {
  const normalized = absPath.replace(/\/+/g, "/").replace(/\/$/, "");
  if (normalized === WORKSPACE_IN) return "";
  if (!normalized.startsWith(`${WORKSPACE_IN}/`)) return null;
  return normalizeRelPath(normalized.slice(WORKSPACE_IN.length + 1));
}

export function ensureInputFilesTable(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS research_input_files (
    path TEXT PRIMARY KEY,
    content BLOB NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
}

export async function replaceResearchInputFiles(
  sql: SqlStorage,
  files: ReadonlyArray<{ path: string; content: string | Uint8Array }>,
): Promise<void> {
  ensureInputFilesTable(sql);
  const now = Date.now();
  const prepared = await Promise.all(
    files
      .map((file) => {
        const rel = inputRelPathFromAbsolute(file.path);
        if (!rel) return null;
        return { rel, bytes: toBytes(file.content) };
      })
      .filter((entry): entry is { rel: string; bytes: Uint8Array } => entry !== null)
      .map(async ({ rel, bytes }) => ({
        rel,
        bytes,
        digest: await sha256(bytes),
      })),
  );
  sql.exec("DELETE FROM research_input_files");
  for (const item of prepared) {
    sql.exec(
      "INSERT OR REPLACE INTO research_input_files (path, content, sha256, size, updated_at) VALUES (?, ?, ?, ?, ?)",
      item.rel,
      item.bytes,
      item.digest,
      item.bytes.byteLength,
      now,
    );
  }
}

export async function cacheResearchInputFile(sql: SqlStorage, relPath: string, content: string | Uint8Array): Promise<Uint8Array> {
  ensureInputFilesTable(sql);
  const bytes = toBytes(content);
  const digest = await sha256(bytes);
  sql.exec(
    "INSERT OR REPLACE INTO research_input_files (path, content, sha256, size, updated_at) VALUES (?, ?, ?, ?, ?)",
    relPath,
    bytes,
    digest,
    bytes.byteLength,
    Date.now(),
  );
  return bytes;
}

function listStoredMeta(sql: SqlStorage): Array<{ path: string; size: number; updated_at: number }> {
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_input_files'").toArray().length > 0;
  if (!exists) return [];
  return sql
    .exec<{ path: string; size: number; updated_at: number }>("SELECT path, size, updated_at FROM research_input_files ORDER BY path ASC")
    .toArray();
}

function readStoredFile(sql: SqlStorage, relPath: string): { bytes: Uint8Array; size: number; mtime: number } | null {
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='research_input_files'").toArray().length > 0;
  if (!exists) return null;
  const row = sql
    .exec<StoredInputFileRow>("SELECT path, content, sha256, size, updated_at FROM research_input_files WHERE path = ?", relPath)
    .toArray()[0];
  if (!row) return null;
  const bytes = toBytes(row.content);
  return { bytes, size: bytes.byteLength, mtime: Number(row.updated_at) || Date.now() };
}

export function createReadOnlyInputMount(options: {
  sql: () => SqlStorage;
  listPriorFilings?: () => Promise<PriorFilingManifestEntry[]>;
  loadPriorFiling?: (accessionNumber: string) => Promise<string | null>;
}): PassthroughMount {
  async function allFilesAndDirs(): Promise<{
    files: Map<string, { size: number; mtime: number; lazyAccession?: string }>;
    dirs: Map<string, number>;
  }> {
    const sql = options.sql();
    const rows = listStoredMeta(sql);
    const files = new Map<string, { size: number; mtime: number; lazyAccession?: string }>();
    const dirs = new Map<string, number>([["", Date.now()]]);

    const registerParents = (relPath: string, mtime: number) => {
      const parts = relPath.split("/");
      for (let i = 1; i < parts.length; i += 1) {
        const dir = parts.slice(0, i).join("/");
        dirs.set(dir, Math.max(dirs.get(dir) ?? 0, mtime));
      }
    };

    for (const row of rows) {
      const rel = normalizeRelPath(row.path);
      if (!rel) continue;
      const mtime = Number(row.updated_at) || Date.now();
      files.set(rel, { size: Number(row.size) || 0, mtime });
      registerParents(rel, mtime);
    }

    const priors = options.listPriorFilings ? await options.listPriorFilings().catch(() => []) : [];
    if (priors.length > 0) {
      const now = Date.now();
      dirs.set(PRIOR_DIR, Math.max(dirs.get(PRIOR_DIR) ?? 0, now));
      for (const prior of priors) {
        const rel = `${PRIOR_DIR}/${prior.fileName}`;
        if (!files.has(rel)) {
          files.set(rel, { size: 0, mtime: now, lazyAccession: prior.accessionNumber });
        }
      }
    }
    return { files, dirs };
  }

  return {
    kind: "spontra-inputs",
    strategy: "passthrough",
    mode: "read-only",

    async stat(rawPath) {
      const rel = normalizeRelPath(rawPath);
      if (rel === null) return null;
      const { files, dirs } = await allFilesAndDirs();
      if (dirs.has(rel)) {
        return { type: "dir", size: 0, mtime: dirs.get(rel)!, mode: DIR_MODE };
      }
      const meta = files.get(rel);
      if (!meta) return null;
      if (meta.lazyAccession && meta.size === 0 && options.loadPriorFiling) {
        const text = await options.loadPriorFiling(meta.lazyAccession).catch(() => null);
        if (text === null) return null;
        const bytes = await cacheResearchInputFile(options.sql(), rel, text);
        return { type: "file", size: bytes.byteLength, mtime: Date.now(), mode: FILE_MODE };
      }
      return { type: "file", size: meta.size, mtime: meta.mtime, mode: FILE_MODE };
    },

    async readdir(rawPath, opts) {
      const rel = normalizeRelPath(rawPath);
      if (rel === null) return null;
      const { files, dirs } = await allFilesAndDirs();
      if (!dirs.has(rel)) return null;

      const prefix = rel ? `${rel}/` : "";
      const out: Array<{ name: string; type: "file" | "dir"; size: number; mtime: number; mode: number }> = [];
      const limit = opts?.limit ?? 10_000;

      if (opts?.recursive) {
        for (const [dirPath, mtime] of dirs) {
          if (!dirPath) continue;
          if (prefix && !dirPath.startsWith(prefix)) continue;
          const name = prefix ? dirPath.slice(prefix.length) : dirPath;
          if (!name) continue;
          out.push({ name, type: "dir", size: 0, mtime, mode: DIR_MODE });
        }
        for (const [filePath, meta] of files) {
          if (prefix && !filePath.startsWith(prefix)) continue;
          const name = prefix ? filePath.slice(prefix.length) : filePath;
          if (!name) continue;
          out.push({ name, type: "file", size: meta.size, mtime: meta.mtime, mode: FILE_MODE });
        }
        return out.slice(0, limit);
      }

      const seen = new Set<string>();
      for (const [dirPath, mtime] of dirs) {
        if (!dirPath) continue;
        if (prefix && !dirPath.startsWith(prefix)) continue;
        const rest = prefix ? dirPath.slice(prefix.length) : dirPath;
        if (!rest || rest.includes("/")) continue;
        if (seen.has(rest)) continue;
        seen.add(rest);
        out.push({ name: rest, type: "dir", size: 0, mtime, mode: DIR_MODE });
      }
      for (const [filePath, meta] of files) {
        if (prefix && !filePath.startsWith(prefix)) continue;
        const rest = prefix ? filePath.slice(prefix.length) : filePath;
        if (!rest || rest.includes("/")) continue;
        if (seen.has(rest)) continue;
        seen.add(rest);
        out.push({ name: rest, type: "file", size: meta.size, mtime: meta.mtime, mode: FILE_MODE });
      }
      return out.slice(0, limit);
    },

    async readFile(rawPath, opts) {
      const rel = normalizeRelPath(rawPath);
      if (!rel) return null;
      const sql = options.sql();
      let stored = readStoredFile(sql, rel);
      if (!stored && rel.startsWith(`${PRIOR_DIR}/`) && options.listPriorFilings && options.loadPriorFiling) {
        const fileName = rel.slice(PRIOR_DIR.length + 1);
        const priors = await options.listPriorFilings().catch(() => []);
        const match = priors.find((entry) => entry.fileName === fileName);
        if (!match) return null;
        const text = await options.loadPriorFiling(match.accessionNumber).catch(() => null);
        if (text === null) return null;
        const bytes = await cacheResearchInputFile(sql, rel, text);
        stored = { bytes, size: bytes.byteLength, mtime: Date.now() };
      }
      if (!stored) return null;

      const offset = Math.max(0, Math.min(opts?.range?.offset ?? 0, stored.size));
      const length = opts?.range?.length;
      const end = length === undefined ? stored.size : Math.min(stored.size, offset + Math.max(0, length));
      const slice = stored.bytes.subarray(offset, end);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (slice.byteLength > 0) controller.enqueue(slice);
          controller.close();
        },
      });
      return {
        stat: { type: "file", size: stored.size, mtime: stored.mtime, mode: FILE_MODE },
        body,
        offset,
      };
    },
  };
}
