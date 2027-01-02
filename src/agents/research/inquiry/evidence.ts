import { z } from "zod";
import { resolveProviders } from "../../../ai/providers/index.ts";
import { createDeepSeekWebProvider } from "../../../ai/web-search/deepseek.ts";
import { DirectPageProvider, type MarkdownConverter } from "../../../ai/web-search/page.ts";
import { EXCLUDED_HOSTS, stripInstructions } from "../../../ai/web-search/read-page.ts";
import type { SearchProvider } from "../../../ai/web-search/types.ts";
import { isEdgarUrl, publicUrl } from "../../../ai/web-search/validation.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import { createFilingReader } from "../../../foundation/filing-material/on-demand.ts";
import { querySecFilings, type FilingExcerpt } from "../../../foundation/filing-material/query.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { InquiryRequest, InquirySource } from "./contract.ts";

const terms = z.array(z.string().trim().min(2).max(80)).max(10);
const company = z.object({
  ticker: z.string().transform(normalizeTicker).refine(Boolean),
  role: z.string().trim().min(1).max(140),
  terms: terms.min(1),
  form: z.string().trim().toUpperCase().regex(/^[A-Z0-9 -]{1,12}(?:\/A)?$/).nullish(),
  accessionNumber: z.string().regex(/^\d{10}-\d{2}-\d{6}$/).nullish(),
});
const search = z.string().trim().min(3).max(180);
export const actionSchema = z.object({
  companies: z.array(company).max(6).default([]),
  searches: z.array(search).max(5).default([]),
  reads: z.array(z.object({ hit: z.number().int().positive(), terms: terms.default([]) })).max(6).default([]),
});
export type Actions = z.infer<typeof actionSchema>;
type Lead = { hit: number; url: string; title: string; publishedAt: string | null; preview: string };
export type Evidence = {
  sources: InquirySource[]; gaps: string[]; primaryTicker?: string;
};
export type Notebook = Evidence & {
  leads: Lead[]; requested: string[]; reads: string[]; lookups: string[];
  log: Array<{ action: string; result: string }>;
};
export const newNotebook = (): Notebook => ({ sources: [], gaps: [], leads: [], requested: [], reads: [], lookups: [], log: [] });
export const MAX_LOOKUPS = 9;
export const MAX_READS = 10;
export const MAX_SEARCHES = 8;
export const MAX_PASSAGES = 84;

export function inquiryWeb(env: AnalysisEnv, id: string, signal: AbortSignal) {
  const key = resolveProviders(env).providers.find(p => p.protocol === "deepseek" && p.hasKey)?.apiKey
    || env.DEEPSEEK_API_KEY?.trim();
  if (!key) return null;
  const api = createDeepSeekWebProvider(env, key, { runId: id, kind: "research-inquiry" }, signal);
  return new DirectPageProvider(api, {
    markdown: typeof env.AI?.toMarkdown === "function" ? env.AI as MarkdownConverter : undefined,
    timeoutMs: 9000,
    fetcher: (url, init) => fetch(url, { ...init, signal: AbortSignal.any([signal, init?.signal ?? AbortSignal.timeout(9000)]) }),
  });
}

function safePage(url: string) {
  try {
    const parsed = new URL(publicUrl(url));
    if (isEdgarUrl(parsed.href) || EXCLUDED_HOSTS.some(domain => parsed.hostname === domain || parsed.hostname.endsWith("." + domain))) return;
    if (/(?:^|[?&])(?:token|signature|session|api[_-]?key|access_token|auth|key)=/i.test(parsed.search)) return;
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_.+|referring_guid|trk|\.tsrc)$/i.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.href;
  } catch { return; }
}

// Rank contiguous windows by term diversity, not by the number of repetitions.
// Retain exact positions so that a numerical assertion can be checked later.
export function passages(raw: string, terms: string[], limit: number, size = 1050) {
  const text = stripInstructions(raw).trim();
  const lower = text.toLowerCase();
  const needles = [...new Set(terms.map(term => term.trim().toLowerCase()).filter(Boolean))];
  if (!text || !limit) return [];
  const candidates = new Map<number, number>();
  const starts = needles.length ? [] : [0];
  for (const needle of needles) {
    let n = 0;
    for (let i = lower.indexOf(needle); i !== -1 && n < 45; i = lower.indexOf(needle, i + 1)) {
      const tail = lower.slice(i+needle.length, i+needle.length+2);
      if (/^[a-z]{2,5}$/.test(needle) && (/[a-z]/.test(lower[i-1] ?? "") ||
          (/^[a-z]/.test(tail) && !/^s(?:$|[^a-z])/.test(tail)))) continue;
      starts.push(i);
      n++;
    }
  }
  for (const pos of starts) {
    let offset = Math.max(0, Math.min(text.length - size, pos - Math.floor(size * 0.37)));
    if (/[\uDC00-\uDFFF]/.test(text[offset]!)) offset--;
    const fragment = lower.slice(offset, offset + size);
    const score = needles.reduce((n, t) => n + (fragment.includes(t) ? 3 : 0), 0)
      + Number(/\d[%.,]|[$€£]\s?\d/.test(fragment)) - Number(/table of contents|cookie preferences/i.test(fragment));
    candidates.set(offset, score);
  }
  const selected: Array<{ offset: number; text: string; nextOffset: number | null }> = [];
  for (const [offset] of [...candidates].sort((a,b) => b[1] - a[1])) {
    if (selected.some(e => Math.abs(e.offset - offset) < size * 0.8)) continue;
    let end = Math.min(offset + size, text.length);
    if (/[\uD800-\uDBFF]/.test(text[end-1]!)) end--;
    selected.push({ offset, text: text.slice(offset, end), nextOffset: end < text.length ? end : null });
    if (selected.length === limit) break;
  }
  return selected;
}

type Call = { period: string; title: string; url: string; content: string; fetched: string };
async function transcripts(env: AnalysisEnv, ticker: string, asOf: string) {
  if (!env.DB) return [];
  const rows = await env.DB.prepare(
    "SELECT period_end AS period, title, source_url AS url, content, fetched_at AS fetched FROM company_transcripts " +
    "WHERE ticker=? AND status='ready' AND period_end<=? AND substr(filed_at,1,10)<=? AND julianday(fetched_at)<=julianday(?) " +
    "AND source_url LIKE 'https://%' AND length(content)>0 ORDER BY period_end DESC, fetched_at DESC LIMIT 2",
  ).bind(ticker,asOf.slice(0,10),asOf.slice(0,10),asOf).all<Call>();
  return rows.results;
}

export function researchTools(env: AnalysisEnv, request: InquiryRequest, book: Notebook, web: SearchProvider | null,
  searchLimit: number, signal: AbortSignal, onCollect?: () => void) {
  const reader = createFilingReader(env, signal);
  const pages = new Map<number, { url: string; text: string; retrievedAt: string }>();
  const { sources, leads, gaps, log } = book;
  const add = (e: FilingExcerpt & Omit<InquirySource, keyof FilingExcerpt | "id">) => {
    if (sources.length >= MAX_PASSAGES || sources.some(s => s.url === e.url && s.text === e.text)) return;
    sources.push({ ...e, id: sources.length+1 });
  };
  const capacity = () => ({
    lookups: MAX_LOOKUPS-book.lookups.length, searches: web ? searchLimit-book.requested.length : 0,
    reads: web ? MAX_READS-book.reads.length : 0, passages: MAX_PASSAGES-sources.length,
  });
  async function lookup(c: Actions["companies"][number]) {
    const { ticker, terms } = c;
    const key = JSON.stringify([ticker, c.form, c.accessionNumber, terms.map(t=>t.toLowerCase()).sort()]);
    if (book.lookups.includes(key) || capacity().lookups <= 0) return;
    book.lookups.push(key);
    onCollect?.();
    const before = sources.length;
    const result = await querySecFilings(env, {
      ticker, terms, form: c.form ?? undefined, accessionNumber: c.accessionNumber ?? undefined,
    }, request.asOf, true, reader).catch(() => null);
    if (!result) gaps.push(ticker + " 的 SEC 索引读取失败。");
    else {
      gaps.push(...result.gaps.map(g => ticker + " · " + g));
      let previous = 0;
      for (const item of result.excerpts) {
        if (item.accessionNumber !== result.excerpts[0]?.accessionNumber && ++previous > 2) continue;
        add({ ...item, kind: "filing" });
      }
    }
    const secCount = sources.length-before;
    const calls = await transcripts(env, ticker, request.asOf).catch(() => []);
    for (const [n, call] of calls.entries()) {
      const url = safePage(call.url);
      if (!url) continue;
      for (const part of passages(call.content, terms, n ? 1 : 2)) {
        add({ ...part, ticker, url, kind: "transcript", form: "电话会", title: call.title || ticker + " 电话会",
          reportDate: call.period, filingDate: "", retrievedAt: call.fetched,
          accessionNumber: "", blockId: "call-" + call.period + "-" + part.offset });
      }
    }
    log.push({ action: ticker + " · " + c.role, result: "申报 " + secCount + " 段，电话会 " + (sources.length-before-secCount) + " 段" });
  }

  async function searchWeb(query: string) {
    if (!web || book.requested.includes(query) || capacity().searches <= 0) return;
    if (/https?:|@|[0-9]{10,}|api[_-]?key|pr_[a-f0-9]{10}|我的持仓|我的账户|my (?:account|portfolio)/i.test(query)) return;
    book.requested.push(query);
    onCollect?.();
    const result = await web.search({ query, maxResults: 6 }).catch(() => null);
    const prior = leads.length;
    for (const hit of result?.results ?? []) {
      const url = safePage(hit.url) ? publicUrl(hit.url) : undefined;
      if (!url || leads.some(l => l.url === url)) continue;
      if (hit.publishedAt && Date.parse(hit.publishedAt) > Date.parse(request.asOf)) continue;
      leads.push({ hit: leads.length+1, url, title: stripInstructions(hit.title).slice(0,180),
        publishedAt: hit.publishedAt, preview: stripInstructions(hit.snippet).slice(0,190) });
    }
    log.push({ action: query, result: result ? "新增线索 " + (leads.length-prior) : "检索暂不可用" });
  }

  async function openPage(read: Actions["reads"][number]) {
    const lead = leads.find(l => l.hit === read.hit);
    const key = JSON.stringify([read.hit, read.terms.map(t => t.toLowerCase()).sort()]);
    if (!web || capacity().reads <= 0 || book.reads.includes(key) || !lead) return;
    book.reads.push(key);
    onCollect?.();
    let page = pages.get(read.hit);
    if (!page) {
      const content = await web.fetchContent({ url: lead.url, depth: "advanced" }).catch(() => null);
      const url = content && safePage(content.finalUrl || content.url);
      if (url && content && content.url === lead.url && content.text.length >= 100 &&
          !/access denied|verify you are human|enable javascript and cookies/i.test(content.text.slice(0,450))) {
        page = { url, text: content.text.slice(0,100000), retrievedAt: new Date().toISOString() };
        pages.set(read.hit, page);
      }
    }
    const parts = page ? passages(page.text, read.terms, 3) : [];
    if (page) for (const part of parts) {
      add({ ...part, ticker: "", kind: "web", title: lead.title, form: "公开资料", url: page.url,
        filingDate: "", reportDate: lead.publishedAt?.slice(0,10) ?? "", publishedAt: lead.publishedAt, retrievedAt: page.retrievedAt,
        accessionNumber: "", blockId: "web-" + read.hit + "-" + part.offset });
    }
    log.push({ action: "L" + lead.hit + " " + new URL(lead.url).host, result: !page ? "正文不可用" :
      parts.length ? "读取 " + parts.length + " 段" : "无命中，可更换词组" });
  }

  async function run(actions: Actions) {
    const counts = () => book.requested.length + book.reads.length + book.lookups.length;
    const before = counts();
    // Search discoveries are not readable until the next decision. Bound concurrent external I/O.
    const existing = leads.length;
    const batch = [
      ...actions.reads.filter(r => r.hit <= existing).map(r => () => openPage(r)),
      ...actions.searches.map(q => () => searchWeb(q)),
    ];
    await Promise.all([
      (async () => {
        for (let i = 0; i < batch.length && capacity().passages > 0; i += 3) {
          signal.throwIfAborted();
          await Promise.all(batch.slice(i, i + 3).map(work => work()));
        }
      })(),
      (async () => {
        for (const c of actions.companies) {
          signal.throwIfAborted();
          if (capacity().passages > 0) await lookup(c);
        }
      })(),
    ]);
    return counts() - before;
  }
  return { run, capacity };
}
