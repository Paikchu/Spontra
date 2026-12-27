import { z } from "zod";
import type { MaterialIndexedBlock, MaterialState } from "../../../../foundation/filing-material/contract.ts";
import { materialStateKey, readMaterialSnapshot } from "../../../../foundation/filing-material/store.ts";
import { normalizeTicker } from "../../../../foundation/financials/runtime/policy.ts";
import { secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import { D1SecRepository } from "../../../../foundation/sec-filings/sec/d1.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../../operations.ts";

type Citation = { kind: "filing"; title: string; url: string; publishedAt: string; text: string };
const MAX_CHARS = 3500;
const MAX_INDEX_BYTES = 8 * 1024 * 1024;
const MAX_AGE = 180 * 86_400_000;
const acceptedTime = z.iso.datetime({ offset: true });
const GAP = "\n[…]\n";

function searchTerms(terms: string[]) {
  const words = terms.slice(0, 16).map(t => t.trim().replace(/\s+/g, " ").toLowerCase())
    .filter(t => t.length >= 2 && t.length <= 80 && /[\p{L}\p{N}]/u.test(t));
  return [...new Set(words)].sort((a, b) => b.length - a.length)
    .map(word => new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i"));
}

async function passages(blocks: MaterialIndexedBlock[], patterns: RegExp[]) {
  const candidates = blocks.flatMap((block, index) => {
    if (block.kind !== "paragraph" || block.locator?.page !== null || !block.range) return [];
    const raw = block.text ?? block.readingText;
    if (typeof raw !== "string") return [];
    const text = raw.replace(/\s+/g, " ").trim();
    const offsets = patterns.map(pattern => text.search(pattern)).filter(offset => offset >= 0);
    if (!offsets.length) return [];
    const start = Math.max(0, Math.min(text.length - MAX_CHARS, offsets[0] - 800));
    return [{ raw, hash: block.range.sha256, text: text.slice(start, start + MAX_CHARS), index, score: offsets.length }];
  }).sort((a, b) => b.score - a.score || a.index - b.index);

  const selected = [];
  let remaining = MAX_CHARS;
  for (const candidate of candidates.slice(0, 16)) {
    if (candidate.text.length > remaining || await sha256(candidate.raw) !== candidate.hash) continue;
    selected.push(candidate);
    remaining -= candidate.text.length + GAP.length;
  }
  const score = selected[0]?.score ?? 0;
  const text = selected.sort((a, b) => a.index - b.index).map(item => item.text).join(GAP);
  return { score, text };
}

export async function newsFilings(env: AnalysisEnv, ticker: string, terms: string[], now: number, limit = 6): Promise<Citation[]> {
  const symbol = normalizeTicker(ticker);
  const patterns = searchTerms(terms);
  if (!env.DB || !env.SEC_FILINGS || !symbol || !patterns.length || !Number.isFinite(now)) return [];
  const repo = new D1SecRepository(env.DB);
  const { filings } = await repo.listPublicFilings(symbol, null, 24);
  const recent = filings.filter(f => {
    if (f.ticker !== symbol || !/^\d{10}-\d{2}-\d{6}$/.test(f.accessionNumber)
      || !/^\d{1,10}$/.test(f.cik) || !f.cikNumber || !/^(?:10-[QK]|20-F|40-F|[68]-K)(?:\/A)?$/.test(f.form)
      || !f.acceptedAt || !acceptedTime.safeParse(f.acceptedAt).success) return false;
    const at = Date.parse(f.acceptedAt);
    return at <= now && at >= now - MAX_AGE;
  }).sort((a, b) => Date.parse(b.acceptedAt!) - Date.parse(a.acceptedAt!));
  // Reserve room for the latest periodic report even after a burst of current reports.
  const periodic = recent.find(f => !/^[68]-K/.test(f.form));
  const targets = [...new Set([...(periodic ? [periodic] : []), ...recent])].slice(0, Math.min(6, limit));
  const states = await repo.getCaches<MaterialState>(targets.map(f => materialStateKey(symbol, f.accessionNumber)));
  const matches: { score: number; citation: Citation }[] = [];
  const archive = {
    async get(key: string) {
      const obj = await env.SEC_FILINGS.get(key, { range: { offset: 0, length: MAX_INDEX_BYTES + 1 } });
      if (!obj) return null;
      const bytes = await obj.arrayBuffer();
      return bytes.byteLength > MAX_INDEX_BYTES ? null : { text: async () => new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    },
  };
  for (const f of targets) {
    const state = states.get(materialStateKey(symbol, f.accessionNumber))?.payload;
    if (state?.status !== "ready" || state.ref?.ticker !== symbol || state.ref.accession !== f.accessionNumber
      || !/^[a-f0-9]{64}$/.test(state.ref.version)) continue;
    const snapshot = await readMaterialSnapshot({ SEC_FILINGS: archive }, state.ref).catch(() => null);
    if (snapshot?.format !== "filing-material.index.v2" || !snapshot.filing
      || !Array.isArray(snapshot.documents) || !Array.isArray(snapshot.blocks)) continue;
    const filing = snapshot.filing;
    const root = secArchiveRoot(f.cikNumber, f.accessionNumber);
    const publishedAt = new Date(f.acceptedAt!).toISOString();
    if (filing.ticker !== symbol || filing.accession !== f.accessionNumber || Number(filing.cik) !== f.cikNumber
      || filing.form !== f.form || filing.documentUrl !== f.documentUrl || f.documentUrl !== `${root}/${f.primaryDocument}`
      || (filing.acceptedAt && Date.parse(filing.acceptedAt) !== Date.parse(publishedAt))) continue;
    for (const source of snapshot.documents.slice(0, 12)) {
      if (!source?.id) continue;
      const primary = source.url === f.documentUrl;
      if ((!primary && !/^EX-\d+(?:\.\d+)?$/i.test(source.type)) || source.container
        || !/^[\w.-]+\.(?:html?|txt)$/i.test(source.filename) || source.url !== `${root}/${source.filename}`) continue;
      const blocks = snapshot.blocks.filter(b => b?.documentId === source.id && b.filename === source.filename && b.sourceUrl === source.url);
      const { score, text } = await passages(blocks, patterns);
      if (!score) continue;
      const title = `${symbol} · SEC ${f.form}${primary ? "" : " " + source.type} · ${source.filename}`;
      matches.push({ score, citation: { kind: "filing", title, url: source.url, publishedAt, text } });
    }
  }
  return matches.sort((a, b) => b.score - a.score || b.citation.publishedAt.localeCompare(a.citation.publishedAt))
    .slice(0, 3).map(m => m.citation);
}
