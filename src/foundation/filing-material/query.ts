import { z } from "zod";
import type { AnalysisEnv } from "../../operations.ts";
import { normalizeTicker } from "../financials/runtime/policy.ts";
import { secArchiveRoot } from "../sec-archive/sec-sources.ts";
import { createFilingReader } from "./on-demand.ts";
import { readMaterialSnapshot } from "./store.ts";
import type { MaterialSnapshot } from "./contract.ts";

export const filingQuery = z.object({
  ticker: z.string().trim().min(1).max(16),
  form: z.string().trim().toUpperCase().regex(/^[A-Z0-9 -]{1,12}(?:\/A)?$/).optional(),
  accessionNumber: z.string().regex(/^\d{10}-\d{2}-\d{6}$/).optional(),
  terms: z.array(z.string().trim().min(2).max(80)).max(10).optional(),
  blockId: z.string().trim().min(1).max(120).optional(),
  offset: z.number().int().min(0).optional(),
});
type Query = z.infer<typeof filingQuery>;
type FilingReader = ReturnType<typeof createFilingReader>;
type Filing = {
  ticker: string; cik: string; form: string; accessionNumber: string; filingDate: string;
  reportDate: string; documentUrl: string; acceptedAt: string | null; status: string | null; version: string | null;
};
export type FilingExcerpt = {
  ticker: string; form: string; accessionNumber: string; filingDate: string; reportDate: string;
  blockId: string; url: string; text: string; offset: number; nextOffset: number | null;
};
type Result = {
  ticker: string; asOf: string; filings: Omit<Filing, "version">[];
  excerpts: FilingExcerpt[]; gaps: string[]; nextBlockId?: string; untrusted: true;
};
const periodicForms = ["10-Q", "10-K", "20-F", "40-F"];
const validAccession = /^\d{10}-\d{2}-\d{6}$/;

async function filingIndex(db: D1Database, args: Query, asOf: string, periodicOnly: boolean) {
  const filters = ["f.ticker = ?", "f.filing_date <= ?"];
  const values = [normalizeTicker(args.ticker), asOf.slice(0, 10)];
  if (args.accessionNumber) { filters.push("f.accession_number = ?"); values.push(args.accessionNumber); }
  if (args.form) { filters.push("f.form = ?"); values.push(args.form); }
  if (periodicOnly) {
    filters.push("f.form IN (?,?,?,?)");
    values.push(...periodicForms);
  }
  const rows = await db.prepare(`SELECT f.ticker, f.cik, f.form, f.accession_number AS accessionNumber,
    f.filing_date AS filingDate, f.report_date AS reportDate, f.document_url AS documentUrl, f.accepted_at AS acceptedAt,
    json_extract(c.payload,'$.status') AS status, json_extract(c.payload,'$.ref.version') AS version
    FROM sec_filings f LEFT JOIN sec_cache c ON c.cache_key = 'filing-material:state:v1:'||f.ticker||':'||f.accession_number
    WHERE ${filters.join(" AND ")} ORDER BY f.filing_date DESC, f.accession_number DESC LIMIT 16`)
    .bind(...values).all<Filing>();
  return eligibleFilings(rows.results, values[0]!, asOf);
}

function eligibleFilings(rows: Filing[], ticker: string, asOf: string) {
  return rows.filter(f => f.ticker === ticker && validAccession.test(f.accessionNumber)
    && /^\d{4}-\d{2}-\d{2}$/.test(f.filingDate) && f.filingDate <= asOf.slice(0, 10)
    && /^\d{1,10}$/.test(f.cik) && Number(f.cik) > 0 && f.documentUrl.startsWith(secArchiveRoot(Number(f.cik), f.accessionNumber) + "/")
    && /^[\w.-]+$/.test(f.documentUrl.slice(secArchiveRoot(Number(f.cik), f.accessionNumber).length + 1))
    && (f.acceptedAt ? Date.parse(f.acceptedAt) <= Date.parse(asOf) : f.filingDate < asOf.slice(0, 10)));
}

type Reading = MaterialSnapshot | NonNullable<Awaited<ReturnType<FilingReader["primary"]>>>;
function termOffset(text: string, term: string) {
  // Short symbols should not match inside other words, e.g. AI in "claims".
  if (!/^[a-z0-9]{2,5}$/.test(term)) return text.indexOf(term);
  for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + 1)) {
    if (i && /[a-z0-9]/.test(text[i - 1]!)) continue;
    const end = i + term.length;
    if (!/[a-z0-9]/.test(text[end] ?? "") ||
      (text[end] === "s" && !/[a-z0-9]/.test(text[end + 1] ?? ""))) return i;
  }
  return -1;
}

function windows(snapshot: Reading, f: Filing, args: Query, count: number, size: number) {
  const filing = snapshot.filing;
  if (filing.ticker !== f.ticker || filing.form !== f.form || filing.accession !== f.accessionNumber ||
      filing.documentUrl !== f.documentUrl || Number(filing.cik) !== Number(f.cik) ||
      filing.filedAt !== f.filingDate || filing.reportDate !== f.reportDate || snapshot.coverage?.issues?.length) {
    throw new Error("Material mismatch");
  }
  const root = secArchiveRoot(Number(f.cik), f.accessionNumber) + "/";
  const urls = new Map(snapshot.documents.filter(d => d.url.startsWith(root)
    && /^[a-zA-Z0-9_.-]+$/.test(d.url.slice(root.length))).map(d => [d.id, d.url]));
  const blocks = snapshot.blocks.filter(b => b.kind !== "code" && b.kind !== "image"
    && b.sourceUrl && urls.get(b.documentId) === b.sourceUrl && (b.readingText ?? b.text)?.trim());
  const terms = [...new Set((args.terms ?? []).map(t => t.toLowerCase()))];
  const start = args.blockId ? blocks.findIndex(b => b.id === args.blockId) : 0;
  if (start < 0) return { excerpts: [] };
  const ranked = blocks.slice(start).flatMap((block, index) => {
    const raw = (block.readingText ?? block.text)!;
    const lower = raw.toLowerCase();
    const hits = terms.filter(t => termOffset(lower, t) >= 0);
    if (terms.length && !hits.length && !args.blockId) return [];
    const score = hits.length * 4 + Number(/\d[%.,]|\$\d/.test(raw)) + Number(raw.length > 120)
      - 2 * Number(/forward.looking statements|table of contents/i.test(raw));
    return [{ block, raw, hits, score, index }];
  });
  if (terms.length && !args.blockId) ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  // Give distinct search terms a chance before filling remaining slots with repeated hits.
  const selected = new Set<typeof ranked[number]>();
  if (!args.blockId) for (const term of terms) {
    const first = ranked.find(row => row.hits.includes(term));
    if (first) selected.add(first);
  }
  for (const row of ranked) {
    if (selected.size >= count) break;
    selected.add(row);
  }
  const from = args.blockId ? args.offset ?? 0 : 0;
  const excerpts: FilingExcerpt[] = [];
  for (const { block, raw, hits, index } of [...selected].slice(0, count)) {
    if (args.blockId && (index || from >= raw.length)) break;
    const match = hits.length ? termOffset(raw.toLowerCase(), hits[0]!) : 0;
    let offset = args.blockId ? from : Math.max(0, Math.min(raw.length - size, match - Math.floor(size / 3)));
    if (offset && /[\uDC00-\uDFFF]/.test(raw[offset]!)) offset--;
    let end = Math.min(raw.length, offset + size);
    if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1]!)) end--;
    excerpts.push({
      ticker: f.ticker, form: f.form, filingDate: f.filingDate, reportDate: f.reportDate,
      accessionNumber: f.accessionNumber, url: block.sourceUrl, blockId: block.id, text: raw.slice(offset, end),
      offset, nextOffset: end < raw.length ? end : null,
    });
  }
  return { excerpts, nextBlockId: args.blockId || !terms.length ? blocks[start + excerpts.length]?.id : undefined };
}

// Read only. An indexed filing is not necessarily a prepared, readable filing.
export async function querySecFilings(
  env: AnalysisEnv, args: Query, asOf: string, research = false, reader = createFilingReader(env),
): Promise<Result> {
  const ticker = normalizeTicker(args.ticker);
  const result: Result = { ticker, asOf, filings: [], excerpts: [], gaps: [], untrusted: true };
  if (!env.DB || !ticker) throw new Error("公司代码无效或 SEC 索引暂不可用。");
  if ((args.blockId && !args.accessionNumber) || (args.offset && !args.blockId)) throw new Error("续读需要申报编号和段落编号。");
  const onlyPeriodic = !args.accessionNumber && !args.form && (research || Boolean(args.terms?.length));
  let filings = await filingIndex(env.DB, args, asOf, onlyPeriodic);
  if (!filings.length) {
    try {
      const online = await reader.discover(ticker);
      const selected = online.filter(f => (!args.accessionNumber || args.accessionNumber === f.accessionNumber)
        && (!args.form || args.form === f.form) && (!onlyPeriodic || periodicForms.includes(f.form)));
      filings = eligibleFilings(selected.map(f => ({
        ...f, status: "edgar", acceptedAt: f.acceptedAt ?? null, version: null,
      })), ticker, asOf).slice(0, 16);
    } catch {
      result.gaps.push("SEC 在线目录查询未完成，无法确认该公司的最新披露。");
      return result;
    }
  }
  result.filings = filings.map(f => ({
    ticker: f.ticker, cik: f.cik, form: f.form, accessionNumber: f.accessionNumber, reportDate: f.reportDate,
    filingDate: f.filingDate, documentUrl: f.documentUrl, acceptedAt: f.acceptedAt, status: f.status ?? "indexed",
  }));
  if (!filings.length) result.gaps.push("截至查询时点未找到相符的申报记录。");
  if (!args.accessionNumber && !args.terms?.length) return result;
  const first = filings[0];
  const candidates = filings.filter(f => f === first || (f.status === "ready" && f.version)).slice(0, 3);
  let read = 0;
  for (const f of candidates) {
    if (read >= (research ? 2 : 1)) break;
    try {
      let snapshot: Reading;
      if (f.status === "ready" && f.version) {
        snapshot = await readMaterialSnapshot({
          SEC_FILINGS: { get: key => env.SEC_FILINGS.get(key, { range: { offset: 0, length: 12 * 1024 * 1024 } }) },
        }, { ticker, accession: f.accessionNumber, version: f.version });
      } else {
        const primary = await reader.primary(f);
        if (!primary) {
          result.gaps.push(f.form + " " + f.filingDate + " 原文尚未就绪，不能用旧报告代表本期。");
          continue;
        }
        snapshot = primary;
        result.gaps.push(f.form + " " + f.filingDate + " 仅检索了主文件，未检查附件。");
      }
      const { excerpts, nextBlockId } = windows(snapshot, f, args, research ? 5 : 4, args.blockId ? 3500 : 1060);
      read++;
      result.excerpts.push(...excerpts);
      if (nextBlockId) result.nextBlockId = nextBlockId;
      if (!excerpts.length) result.gaps.push(`${f.form} ${f.filingDate} 未命中该段落或关键词，不能据此认定未披露。`);
    } catch {
      result.gaps.push(`${f.form} ${f.filingDate} 原文读取或身份校验失败。`);
    }
  }
  return result;
}
