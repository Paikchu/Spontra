import type { AnalysisEnv } from "../../../operations.ts";
import { edgarListings, materialEdgarReader, type EdgarListings, type MaterialEdgarReader } from "../../../foundation/sec-archive/index.ts";
import { edgarArchiveCik, secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { parseSecSubmissions, type SecFiling } from "../../../foundation/sec-filings/sec/sec.ts";
import { parseExhibitIndex } from "../../../foundation/sec-filings/sec-events/workflow.ts";
import { discoverDataIssuer } from "../../../foundation/financials/data/provider.ts";
import { normalizeCompanyFacts } from "../../../foundation/financials/fundamentals/sec-history.ts";
import { hiddenInDocument, nodeText, parseMarkup } from "../../../foundation/financials/runtime/disclosure-extraction.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import { filingFacts, type MacroCompanyEvidence, type MacroFilingEvidence } from "./macro-evidence.ts";

const periodic = /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/;
const release = (f: SecFiling) => f.form.startsWith("8-K") && /(?:^|,)\s*2\.02\b/.test(f.items)
  || f.form.startsWith("6-K") && /earnings|financial results|quarterly results/i.test(f.description);
const time = (f: SecFiling) => Date.parse(f.acceptedAt || f.filingDate);
const day = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s))
  && new Date(s).toISOString().slice(0, 10) === s;
const record = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v)) ? v as Record<string, unknown> : {};
const sameIssuer = (value: unknown, cik: string) => /^\d{1,10}$/.test(String(value)) && Number(value) === Number(cik);

function unverified(local: MacroCompanyEvidence): MacroCompanyEvidence {
  return {
    ...local, status: local.status === "current" ? "partial" : local.status,
    gaps: [...local.gaps, "未能从 SEC 在线核实触发时的最新披露，仅保留站内已知资料。"],
  };
}

// Bound the decoded stream as well as Content-Length. Only one large filing is read at a time per batch.
function boundedFetcher(fetcher: typeof fetch): typeof fetch {
  let paused = false;
  let deadline = 0;
  let next = 0;
  return async (url, init) => {
    if (paused) throw new Error("SEC batch paused");
    deadline ||= Date.now() + 35_000;
    const wait = next - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("SEC batch timed out");
    next = Date.now() + 250;
    const response = await fetcher(url, {
      ...init, redirect: "manual", signal: AbortSignal.timeout(Math.min(7_000, remaining)),
    });
    if (response.status === 429 || response.status === 403) paused = true;
    const path = new URL(String(url)).pathname;
    const limit = path.includes("/companyfacts/") ? 12 * 1024 * 1024 : 2 * 1024 * 1024;
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      throw new Error("SEC response unavailable");
    }
    let size = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) throw new Error("SEC payload too large");
        controller.enqueue(chunk);
      },
    }));
    return new Response(body);
  };
}

// Filter before revision selection so a later filing cannot replace data available at the trigger.
function exactFacts(payload: unknown, filing: SecFiling): string | null {
  const root = record(payload);
  if (!sameIssuer(root.cik, filing.cik) || !day(filing.reportDate) || filing.reportDate > filing.filingDate) return null;
  const facts: Record<string, Record<string, unknown>> = {};
  for (const [taxonomy, values] of Object.entries(record(root.facts))) {
    if (taxonomy !== "us-gaap" && taxonomy !== "ifrs-full") continue;
    const matched: Record<string, unknown> = {};
    for (const [concept, block] of Object.entries(record(values))) {
      const units: Record<string, unknown[]> = {};
      for (const [unit, entries] of Object.entries(record(record(block).units))) {
        if (!Array.isArray(entries) || !/^[A-Z]{3}(?:\/shares)?$/.test(unit)) continue;
        const points = entries.filter((entry) => {
          const p = record(entry);
          if (p.accn !== filing.accessionNumber || p.form !== filing.form || p.filed !== filing.filingDate
            || p.end !== filing.reportDate || !Number.isFinite(p.val)) return false;
          if (p.start === undefined) return /^(?:CashAndCashEquivalents|CashCashEquivalents|LongTermDebt|AccountsReceivable|Receivables|Inventory)/.test(concept);
          if (typeof p.start !== "string" || !day(p.start)) return false;
          const duration = (Date.parse(filing.reportDate) - Date.parse(p.start)) / 86400000 + 1;
          return filing.form.startsWith("10-Q") ? duration >= 75 && duration <= 105 : duration >= 330 && duration <= 380;
        });
        if (points.length && new Set(points.map((p) => p.val)).size === 1) units[unit] = points;
      }
      if (Object.keys(units).length) matched[concept] = { units };
    }
    facts[taxonomy] = matched;
  }
  return filingFacts(normalizeCompanyFacts(filing.ticker, { facts }), filing);
}

async function excerpt(reader: MaterialEdgarReader, url: string): Promise<string | null> {
  const html = await (await reader.document(url)).text();
  if (!/<(?:html|div|p|li)\b/i.test(html) || (html.match(/</g)?.length ?? 0) > 35_000) return null;
  const { root, nodes } = parseMarkup(html);
  // The shared parser captures attributes with values. HTML also permits a bare hidden attribute.
  for (const node of nodes) {
    if (/\shidden(?=[\s/>])/i.test(html.slice(node.start, node.openingEnd))) node.attributes.hidden = "";
  }
  const pending = [root];
  const lines = new Set<string>();
  while (pending.length && lines.size < 2) {
    const node = pending.pop()!;
    if (hiddenInDocument(node) || node.local === "table") continue;
    const children = node.children.filter((c) => typeof c !== "string");
    if (/^(p|li|div)$/.test(node.local) && !children.some((c) => /^(p|li|div|table)$/.test(c.local))) {
      const text = nodeText(node, { documentTextMode: true, blocks: true }).replace(/\s+/g, " ").trim();
      if (text.length >= 40 && text.length <= 680 && /\d/.test(text)
        && /revenues?|net sales|gross margin|operating income|net income|diluted earnings|cash flow|interest expense|borrowings|liquidity|backlog/i.test(text)
        && !/forward.looking statements|table of contents|pursuant to|incorporated by reference/i.test(text)) lines.add(text);
    } else {
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
    }
  }
  return lines.size ? "SEC 原文摘录 " + [...lines].join("\n") : null;
}

function evidence(f: SecFiling, local: MacroCompanyEvidence): MacroFilingEvidence {
  const prior = [local.latestFiling, local.latestUpdate, local.earningsRelease].find((item) =>
    item?.accessionNumber === f.accessionNumber && item.form === f.form && item.filingDate === f.filingDate
    && item.reportDate === f.reportDate && edgarArchiveCik(item.documentUrl) === f.cikNumber);
  return {
    form: f.form, filingDate: f.filingDate, reportDate: f.reportDate, accessionNumber: f.accessionNumber,
    acceptedAt: f.acceptedAt || null, documentUrl: f.documentUrl, items: f.items.slice(0, 100), excerpt: prior?.excerpt ?? null,
  };
}

async function readUpdate(
  f: SecFiling, local: MacroCompanyEvidence, listings: EdgarListings, documents: MaterialEdgarReader,
): Promise<MacroFilingEvidence> {
  const update = evidence(f, local);
  if (update.excerpt || (!release(f) && !f.form.startsWith("6-K"))) return update;
  const root = secArchiveRoot(f.cikNumber, f.accessionNumber);
  const index = await listings.filingIndex(f.cikNumber, f.accessionNumber).catch(() => "");
  const exhibits = parseExhibitIndex(index, root).filter((e) => /^EX-99(?:\.\d+)?$/.test(e.type)
    && e.url.startsWith(root + "/") && /^[\w.-]+\.html?$/i.test(e.url.slice(root.length + 1)));
  const exhibit = exhibits.find((e) => /earnings|financial results|press release/i.test(e.title))
    ?? exhibits.find((e) => /^EX-99(?:\.0?1)?$/.test(e.type));
  const source = exhibit?.url ?? f.documentUrl;
  const text = await excerpt(documents, source).catch(() => null);
  return text ? { ...update, documentUrl: source, excerpt: text } : update;
}

export function createMacroEdgarReader(env: AnalysisEnv, fetcher: typeof fetch = fetch) {
  const options = { fetcher: boundedFetcher(fetcher), delayMs: 0 };
  const listings = env.SEC_USER_AGENT?.trim() ? edgarListings(env, options) : null;
  const documents = listings ? materialEdgarReader(env.SEC_USER_AGENT, options) : null;
  let directory: Promise<unknown> | undefined;
  async function read(rawTicker: string, asOf: string, local: MacroCompanyEvidence): Promise<MacroCompanyEvidence> {
    const ticker = normalizeTicker(rawTicker);
    const cutoff = Date.parse(asOf);
    if (!listings || !documents || !ticker || ticker !== normalizeTicker(local.ticker)
      || !Number.isFinite(cutoff) || cutoff !== Date.parse(local.asOf)) return unverified(local);
    const issuer = await discoverDataIssuer(ticker, { issuerDirectory: () => directory ??= listings.issuerDirectory() });
    const cikNumber = Number(issuer.cik);
    if (!cikNumber) return unverified(local);
    const submissions = record(await listings.submissions(issuer.cik));
    if (!sameIssuer(submissions.cik, issuer.cik) || (Array.isArray(submissions.tickers) && submissions.tickers.length
      && !submissions.tickers.some((t) => typeof t === "string" && normalizeTicker(t) === ticker))) return unverified(local);
    const triggerDay = new Date(cutoff).toISOString().slice(0, 10);
    let uncertain = false;
    const filings = parseSecSubmissions(submissions, { ...issuer, ticker, cikNumber }, 1000).filter((f) => {
      if (!/^\d{10}-\d{2}-\d{6}$/.test(f.accessionNumber) || !day(f.filingDate)
        || !/^[\w.-]+\.[a-z0-9]+$/i.test(f.primaryDocument)) return false;
      if (!f.acceptedAt || !/(Z|[+-]\d\d:\d\d)$/i.test(f.acceptedAt) || !Number.isFinite(time(f))) {
        if (f.filingDate === triggerDay) uncertain = true;
        return !f.acceptedAt && f.filingDate < triggerDay;
      }
      return time(f) <= cutoff;
    }).sort((a, b) => time(b) - time(a) || b.accessionNumber.localeCompare(a.accessionNumber));
    const latest = filings.filter((f) => periodic.test(f.form) && day(f.reportDate) && f.reportDate <= f.filingDate)
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate))[0];
    const updates = filings.filter((f) => f !== latest && (!latest || time(f) >= time(latest)));
    const update = updates[0], earnings = updates.find(release);
    if (!latest && !update) return unverified(local);
    if (local.latestFiling && latest && local.latestFiling.reportDate > latest.reportDate) return unverified(local);

    const sameCompany = !local.latestFiling || edgarArchiveCik(local.latestFiling.documentUrl) === cikNumber;
    const out: MacroCompanyEvidence = {
      ticker: local.ticker, asOf, status: "partial", latestFiling: latest ? evidence(latest, local) : null,
      latestUpdate: null, earnings: sameCompany && latest && local.earnings?.accessionNumber === latest.accessionNumber
        ? local.earnings : null,
      business: sameCompany ? local.business : null, gaps: [],
    };
    if (!out.business) out.gaps.push("无已发布的公司业务分析可作研究基线。");
    if (uncertain) out.gaps.push("有同日申报缺少可核实的披露时间，未纳入分析。");
    if (latest && out.latestFiling) {
      if (!out.latestFiling.excerpt && !out.earnings) {
        const facts = await listings.companyFacts(issuer.cik).then((data) => exactFacts(data, latest)).catch(() => null);
        out.latestFiling.excerpt = facts ?? await excerpt(documents, latest.documentUrl).catch(() => null);
      }
      if (!out.latestFiling.excerpt && !out.earnings) out.gaps.push("最新定期申报只有索引，未取得本期可核实数据或摘录。");
      else if (!uncertain && !update) out.status = "current";
    } else {
      out.gaps.push("未取得触发时已披露的定期财报。");
    }
    if (update) {
      out.latestUpdate = await readUpdate(update, local, listings, documents);
      if (earnings && earnings !== update) out.earningsRelease = await readUpdate(earnings, local, listings, documents);
      if (earnings) out.gaps.push(`另有 ${earnings.filingDate} 业绩公告（${earnings.form.startsWith("8-K") ? "Item 2.02" : "6-K"}），与定期申报分开核对。`);
      if (update !== earnings) out.gaps.push(`另有 ${update.form} 更新，不能仅凭表单判断业绩变化。`);
    }
    return out;
  }

  let pending = Promise.resolve();
  return (ticker: string, asOf: string, local: MacroCompanyEvidence): Promise<MacroCompanyEvidence> => {
    const task = pending.then(() => read(ticker, asOf, local)).catch(() => unverified(local));
    pending = task.then(() => undefined);
    return task;
  };
}
