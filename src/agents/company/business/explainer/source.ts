import { compactName, namedIn } from "../disclosures.ts";
import type { MaterialRef, MaterialSnapshot, MaterialState } from "../../../../foundation/filing-material/contract.ts";
/** A filing the published flow itself was read from. */
export type BusinessFiling = { url: string; title: string; publishedAt: string | null };
export type BusinessLibrary = {
  /** The newest annual report and the documents the flow was read from, as the library holds them. */
  documents(): Promise<Array<{ url: string; title: string; publishedAt: string | null }>>;
  /** Verbatim passages of one SEC document most about `terms`. */
  read(url: string, terms: string[], maxChars: number): Promise<string | null>;
  /** The issuer's own section on one disclosed business, verbatim. */
  businessSection(names: string[], maxChars: number): Promise<{ url: string; title: string; text: string } | null>;
};

import { getFilingMaterial, listFilingMaterials, readMaterialSnapshot, requestFilingMaterial } from "../../../../foundation/filing-material/index.ts";
import { filingMaterialMeta, readFilingMarkdown, searchFilingMarkdown } from "../../../../foundation/filing-material/read.ts";
import { D1CacheStore } from "../../../../foundation/storage/sec-cache.ts";
import { createAnalysisOperations, type AnalysisEnv } from "../../../../operations.ts";

/** An issuer can reorganise its segments between annual reports. Prefer an
 * explicit description of this business, using the latest filing to break ties.
 * Never use a table heading or a list of segment totals as proof of membership. */
export function selectBusinessSection(materials: MaterialSnapshot[], name: string, maxChars: number) {
  const key = compactName(name);
  if (key.length < 2) return null;
  const textOf = (b: MaterialSnapshot["blocks"][number]) => (b.readingText ?? b.text ?? "").trim();
  let best: { material: MaterialSnapshot; start: number; score: number } | undefined;
  for (const material of materials) {
    for (const [index, block] of material.blocks.entries()) {
      if (block.kind !== "paragraph") continue;
      const text = textOf(block);
      if (text.length < 40 || !namedIn(name, text)) continue;
      const sentence = text.split(/(?<=[.!?])\s+/).find(s => namedIn(name, s)) ?? text;
      const title = compactName(block.title);
      const exact = title === key;
      const intro = /\b(?:consists? of|comprises?|includes?|offers?|provides?|brings together|delivers?)\b/i.test(sentence.slice(0, 350));
      const early = namedIn(name, sentence.slice(0, Math.max(32, name.length + 20)));
      const score = (exact ? 8 : title.endsWith(key) ? 3 : 0) + (intro ? 6 : 0) + (early ? 4 : 0)
        + (/\b(?:segment|offerings|products|services)\b/i.test(sentence.slice(0, 100)) ? 2 : 0)
        + (/\b(?:primarily comprises|offerings include|products include|segment consists of)\b/i.test(sentence.slice(0, 300)) ? 5 : 0)
        - (/\b(?:risk|risk factors|litigation|compared with|changes in)\b/i.test(block.title) ? 7 : 0);
      if (score < 6 || (best && (score < best.score || (score === best.score && material.filing.filedAt <= best.material.filing.filedAt)))) continue;
      best = { material, start: index, score };
    }
  }
  if (!best) return null;
  const { material, start } = best;
  const first = material.blocks[start]!;
  const lines: string[] = [];
  let used = 0;
  for (let i = start; i < material.blocks.length; i++) {
    const b = material.blocks[i]!;
    if (b.kind !== "paragraph" || b.documentId !== first.documentId || b.title !== first.title) break;
    const line = textOf(b);
    if (!line) break;
    const remaining = maxChars - used;
    if (remaining <= 0) break;
    lines.push(line.slice(0, remaining));
    used += line.length + 1;
  }
  return { url: first.sourceUrl, title: `${material.filing.form} filed ${material.filing.filedAt} · ${first.title}`.slice(0, 300), text: lines.join("\n") };
}

export function businessLibrary(env: AnalysisEnv, ticker: string, flowFilings: BusinessFiling[], options: { headings?: boolean; pinKey?: string } = {}): BusinessLibrary {
  const snapshots = new Map<string, MaterialSnapshot>();
  const load = async (state: MaterialState): Promise<MaterialSnapshot> => {
    if (state.status !== "ready") throw new Error(`FILING_MATERIAL_PENDING: ${state.filing.accession}`);
    const key = state.filing.documentUrl;
    const held = snapshots.get(key);
    if (held) return held;
    let ref = state.ref;
    if (options.pinKey) {
      const pinKey = `reader-pin:material:${ticker}:${options.pinKey}:${state.filing.accession}`;
      await env.DB!.prepare("INSERT INTO sec_cache (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO NOTHING")
        .bind(pinKey, JSON.stringify(ref), new Date().toISOString()).run();
      const saved = await new D1CacheStore(env.DB!).getCache<MaterialRef>(pinKey);
      if (!saved) throw new Error(`MATERIAL_PIN_MISSING: ${state.filing.accession}`);
      ref = saved.payload;
    }
    const material = await readMaterialSnapshot(env, ref);
    snapshots.set(key, material);
    return material;
  };
  const ready = async (url: string) => {
    const held = snapshots.get(url);
    if (held) return held;
    const compact = /\/(\d{18})\//.exec(url)?.[1];
    if (!compact) return null;
    const accession = `${compact.slice(0, 10)}-${compact.slice(10, 12)}-${compact.slice(12)}`;
    const state = await getFilingMaterial(env, ticker, accession);
    if (state) return load(state);
    const filing = await createAnalysisOperations(env, fetch).loadFiling?.(ticker, accession);
    if (!filing) return null;
    await requestFilingMaterial(env, filingMaterialMeta(filing));
    throw new Error(`FILING_MATERIAL_PENDING: ${accession}`);
  };
  const annual = async () => {
    // A later amendment often covers only executive compensation. It cannot replace
    // the full annual report as the source of the business description.
    const found = (await listFilingMaterials(env, ticker)).filter(m => /^(?:10-K|20-F|40-F)$/.test(m.filing.form))
      .sort((a, b) => b.filing.reportDate.localeCompare(a.filing.reportDate) || b.filing.filedAt.localeCompare(a.filing.filedAt))[0];
    if (found) return load(found);
    const discovered = await createAnalysisOperations(env, fetch).discover(ticker);
    const filing = discovered.filings.find(f => /^(?:10-K|20-F|40-F)$/.test(f.form));
    if (!filing) return null;
    await requestFilingMaterial(env, filingMaterialMeta(filing));
    throw new Error(`FILING_MATERIAL_PENDING: ${filing.accessionNumber}`);
  };
  const read = async (material: MaterialSnapshot, terms: string[], maxChars: number) => {
    const words = terms.map(word => word.toLowerCase());
    let anchor: string | undefined;
    for (const word of words) {
      const found = await searchFilingMarkdown(env, material, { query: word, limit: 1 });
      if (found.matches[0]) { anchor = found.matches[0].anchor; break; }
    }
    const page = await readFilingMarkdown(env, material, { ...(anchor ? { anchor } : {}), maxChars: Math.max(1000, maxChars) });
    return `${page.text}\n\nMaterial ${material.ref.accession} version ${material.ref.version}. ${page.nextCursor ? `More content remains at cursor ${page.nextCursor}; narrow the terms to read other parts.` : "End of material."}`;
  };
  return {
    async documents() {
      const latest = await annual();
      const materials = latest ? [latest] : [];
      for (const filing of flowFilings) { const material = await ready(filing.url); if (material && !materials.some(m => m.ref.accession === material.ref.accession)) materials.push(material); }
      return materials.map(material => ({ url: material.filing.documentUrl, title: `${material.filing.form} filed ${material.filing.filedAt}`, publishedAt: `${material.filing.filedAt.slice(0, 10)}T00:00:00.000Z` }));
    },
    async read(url, terms, maxChars) { const material = await ready(url); return material ? read(material, terms, maxChars) : null; },
    async businessSection(names, maxChars) {
      const material = await annual();
      const candidates = material ? [material] : [];
      for (const filing of flowFilings) {
        const current = await ready(filing.url);
        if (current && !candidates.includes(current)) candidates.push(current);
      }
      const section = selectBusinessSection(candidates, names[0] ?? "", maxChars);
      if (section) return section;
      if (!material) return null;
      const wanted = names.map(compactName).filter(name => name.length >= 3);
      const selected = material.blocks.find(b => wanted.some(name => compactName(b.path.join(" ")).includes(name)));
      return { url: material.filing.documentUrl, title: `${material.filing.form} annual report filed ${material.filing.filedAt}`,
        text: await read(material, selected ? [selected.title] : names, maxChars) };
    },
  };
}
