import { sha256 } from "../../lib/sha256.ts";
import type { ComputerFsLike } from "./contract.ts";
import { readWorkspaceTextOptional, writeWorkspaceFile } from "./fs-helpers.ts";

export const WORKSPACE_OPERATOR_DIR = "/workspace/in/operator";
export const WORKSPACE_OPERATOR_SOURCES_PATH = "/workspace/in/operator/sources.json";

export type OperatorSourceRecord = {
  ref: string;
  kind: "operator" | "web";
  title: string;
  url: string | null;
  path: string;
  addedAt: string;
};

export type OperatorSupplementInput = {
  title: string;
  url?: string | null;
  content: string;
};

function normalizeHttpsUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}

/** Reads persisted operator and web sources mounted into `/workspace/in/operator/sources.json`. */
export async function readOperatorSources(fs: ComputerFsLike): Promise<OperatorSourceRecord[]> {
  const raw = await readWorkspaceTextOptional(fs, WORKSPACE_OPERATOR_SOURCES_PATH);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OperatorSourceRecord =>
        Boolean(item)
        && typeof item === "object"
        && typeof (item as OperatorSourceRecord).ref === "string"
        && ((item as OperatorSourceRecord).kind === "operator" || (item as OperatorSourceRecord).kind === "web")
        && typeof (item as OperatorSourceRecord).title === "string"
        && typeof (item as OperatorSourceRecord).path === "string"
        && typeof (item as OperatorSourceRecord).addedAt === "string",
    );
  } catch {
    return [];
  }
}

/** Merges new operator/web source records into `/workspace/in/operator/sources.json` and writes their files if provided. */
export async function appendOperatorSources(
  fs: ComputerFsLike,
  entries: ReadonlyArray<OperatorSourceRecord & { content?: string }>,
): Promise<OperatorSourceRecord[]> {
  const existing = await readOperatorSources(fs);
  const byRef = new Map<string, OperatorSourceRecord>();
  for (const item of existing) {
    byRef.set(item.ref, item);
  }
  for (const entry of entries) {
    if (typeof entry.content === "string") {
      await writeWorkspaceFile(fs, entry.path, entry.content);
    }
    const meta: OperatorSourceRecord = {
      ref: entry.ref,
      kind: entry.kind,
      title: entry.title,
      url: entry.url ?? null,
      path: entry.path,
      addedAt: entry.addedAt,
    };
    byRef.set(meta.ref, meta);
  }
  const merged = [...byRef.values()];
  await writeWorkspaceFile(fs, WORKSPACE_OPERATOR_SOURCES_PATH, `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
}

/** Formats user-supplied supplemental disclosures into deterministic `op_<12hex>` workspace markdown records. */
export async function prepareOperatorSupplements(
  supplements: ReadonlyArray<OperatorSupplementInput>,
  addedAt: string,
): Promise<Array<OperatorSourceRecord & { content: string }>> {
  const out: Array<OperatorSourceRecord & { content: string }> = [];
  for (const item of supplements) {
    const title = item.title.trim();
    const url = normalizeHttpsUrl(item.url);
    const body = item.content.trim();
    if (!title || !body) continue;
    const digest = await sha256(`${title}\n${url ?? ""}\n${body}`);
    const ref = `op_${digest.slice(0, 12)}`;
    const path = `${WORKSPACE_OPERATOR_DIR}/${ref}.md`;
    const content = [
      `# ${title}`,
      ...(url ? [`Source URL: ${url}`] : []),
      `Added At: ${addedAt}`,
      `Ref ID: ${ref}`,
      "",
      body,
      "",
    ].join("\n");
    out.push({
      ref,
      kind: "operator",
      title,
      url,
      path,
      addedAt,
      content,
    });
  }
  return out;
}
