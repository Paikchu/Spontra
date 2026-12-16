import type { Evidence } from "./facts.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { BusinessFlowQuarter } from "../../../../foundation/financials/business-flow-contract.ts";
import { readStoredAudits, type StoredAudit } from "../../../../foundation/financials/data/disclosure-audit.ts";
import { edgarArchiveCik } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { MaterialFiling, MaterialSnapshot, MaterialSource, MaterialState } from "../../../../foundation/filing-material/contract.ts";
import { readSourceBytes } from "../../../../foundation/filing-material/archive.ts";
import { decodeSourceText } from "../../../../foundation/filing-material/codec.ts";
import { parseMaterialHtml, parseMaterialText } from "../../../../foundation/filing-material/runtime.ts";
import { verifyMaterialHtmlCoverage } from "../../../../foundation/filing-material/coverage.ts";
import { readMaterialSnapshot, isPilotMaterial } from "../../../../foundation/filing-material/store.ts";
import { withSourceReadings } from "../../../../foundation/filing-material/original.ts";

export type GuideFiling = Pick<MaterialSnapshot, "ref" | "filing" | "blocks" | "tables" | "facts">;
const periodic = /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/i;
const annual = /^(?:10-K|20-F|40-F)(?:\/A)?$/i;
const current = /^(?:8-K|6-K)(?:\/A)?$/i;

/** A financial statement may already be available before the report writer
 * has prepared its separate index. Parse the same immutable SEC original. */
export async function readGuideDisclosure(env: Pick<AnalysisEnv, "SEC_FILINGS">, record: StoredAudit, company: string): Promise<GuideFiling> {
  const { ticker, source, contentSha256, rawKey, documentId } = record;
  const { accessionNumber: accession, documentUrl, filedAt, form, reportDate } = source;
  const cik = edgarArchiveCik(documentUrl);
  if (!cik || source.ticker !== ticker || !rawKey.startsWith("financial-disclosures/") ||
      !documentUrl.includes("/" + accession.replaceAll("-", "") + "/") || await sha256(documentUrl) !== documentId) {
    throw Error("Invalid SEC archive identity for " + accession);
  }
  const filename = new URL(documentUrl).pathname.split("/").at(-1)!;
  const filing: MaterialFiling = {
    ticker, accession, form, filedAt, reportDate, cik: String(cik), companyName: company,
    primaryDocument: filename, documentUrl, indexUrl: new URL(accession + "-index.htm", documentUrl).href,
  };
  const doc: MaterialSource = {
    id: "d" + documentId.slice(0, 24), filename, type: form, url: documentUrl, contentType: "text/html",
    rawKey, bytes: record.sourceBytes, sha256: contentSha256, container: null,
  };
  const original = decodeSourceText(await readSourceBytes(env, doc));
  const html = /<html\b|<body\b|<table\b/i.test(original);
  const parsed = html ? parseMaterialHtml(filing, doc, original) : parseMaterialText(filing, doc, original);
  if (html) verifyMaterialHtmlCoverage(original, parsed);
  if (parsed.coverage.issues.length || !parsed.blocks.some(b => b.kind !== "code"))
    throw Error("Incomplete SEC disclosure: " + accession);
  const blocks = parsed.blocks.filter(b => b.kind !== "code").map(b => ({ ...b, storage: "inline" as const, range: null }));
  return { ref: { ticker, accession, version: contentSha256 }, filing, blocks, tables: parsed.tables, facts: parsed.facts };
}

export async function guideFilings(env: AnalysisEnv, ticker: string, company: string, quarter: BusinessFlowQuarter,
  materials: MaterialState[], now: Date): Promise<GuideFiling[]> {
  const day = now.toISOString().slice(0, 10);
  const issuer = quarter.sources.map(s => edgarArchiveCik(s.url)).find(Boolean);
  if (!issuer) return [];
  const since = new Date(Date.parse(quarter.periodEnd) - 740 * 86400000).toISOString().slice(0, 10);
  const audits = await readStoredAudits(env.DB!, ticker, since);
  type Input = { accession: string; form: string; period: string; filed: string; url: string; load: () => Promise<GuideFiling> };
  const available = new Map<string, Input>();
  for (const a of audits) {
    const { accessionNumber: accession, form, reportDate: period, filedAt: filed, documentUrl: url } = a.source;
    if (filed.slice(0,10) > day || edgarArchiveCik(url) !== issuer || !/\.(html?|txt)$/i.test(url)) continue;
    if (periodic.test(form) && /ex[-_]?\d+/i.test(url.split("/").at(-1)!)) continue;
    if (!periodic.test(form) && !(current.test(form) && /ex[-_]?99/i.test(url))) continue;
    available.set(url, { accession, form, period, filed, url, load: () => readGuideDisclosure(env, a, company) });
  }
  for (const m of materials) {
    if (m.status !== "ready" || m.ref.ticker !== ticker || m.filing.ticker !== ticker || m.ref.accession !== m.filing.accession ||
        Number(m.filing.cik) !== issuer || m.filing.filedAt.slice(0,10) > day) continue;
    const { accession, form, reportDate: period, filedAt: filed, documentUrl: url } = m.filing;
    if (!periodic.test(form) && !current.test(form)) continue;
    available.set(url, { accession, form, period, filed, url, load: async () => withSourceReadings(env, await readMaterialSnapshot(env, m.ref)) });
  }
  const byDate = [...available.values()].sort((a,b) => b.filed.localeCompare(a.filed));
  const reports = byDate.filter(x => periodic.test(x.form));
  const matching = reports.find(x => x.period === quarter.periodEnd && quarter.sources.some(s => s.url === x.url)) ??
    reports.find(x => x.period === quarter.periodEnd) ??
    byDate.find(x => quarter.sources.some(s => s.url === x.url)) ??
    byDate.find(x => current.test(x.form) && quarter.sources.some(s => s.id === x.accession));
  if (!matching) return [];
  const earnings = byDate.find(x => current.test(x.form) && x.filed >= quarter.periodEnd &&
    x.filed <= matching.filed && /ex[-_]?99[_.-]?1\b/i.test(x.url));
  const selected = [matching, reports.find(x=>annual.test(x.form)), earnings, ...reports.slice(0,4)];
  const result: GuideFiling[] = [];
  const seen = new Set<string>();
  for (const item of selected) {
    if (!item || seen.has(item.accession) || result.length >= 5) continue;
    if (await isPilotMaterial(env, ticker, item.accession)) continue;
    const filing = await item.load();
    if (filing.filing.accession !== item.accession || filing.filing.ticker !== ticker || Number(filing.filing.cik) !== issuer)
      throw Error("SEC source identity changed: " + item.accession);
    result.push(filing);
    seen.add(item.accession);
  }
  return result[0]?.ref.accession === matching.accession ? result : [];
}

/** Select original issuer paragraphs across the business description, pricing,
 * competition, investment cycle and adverse evidence. No generated summary
 * or prior analyst opinion belongs in this evidence set. */
export function filingEvidence(snapshots: readonly GuideFiling[]) {
  const subjects = [
    /we (?:serve|offer|provide|earn|generate|derive|sell|operate)|our (?:primary |principal |main )?(?:customers|business|operations|products|services)|revenue (?:is|from|consists)/i,
    /(?:sell|provid|deliver|offer)\w* (?:their|our|a variety|a range|customers)|our stores|membership|license agreements|contractual arrangements/i,
    /customers|merchants|sellers|subscriptions|products and services|license fees|business model|revenue streams|sales consist/i,
    /competition|compete|switching|substitute|barriers|intellectual property|price pressure|market share/i,
    /pricing|prices|commissions|monetiz|fee[s ]|retention|renewal|discounts|unit costs/i,
    /technology|artificial intelligence|\bAI\b|automation|machine learning|innovation|obsolescence|disrupt/i,
    /seasonal|cyclic|demand|capacity|capital (?:expenditures|investments)|infrastructure|utilization|backlog|orders/i,
    /regulation|litigation|antitrust|concentration|uncertaint|adverse|competition law/i,
    /growth|increased|decreased|due to|primarily driven|expansion|adoption/i,
  ];
  const result: Evidence[] = [];
  const seen = new Set<string>();
  for (const [index, snapshot] of snapshots.entries()) {
    const { filing, blocks } = snapshot;
    const candidates = blocks.flatMap(b => {
      if (b.kind !== "paragraph" || !b.sourceUrl.startsWith("https://") || edgarArchiveCik(b.sourceUrl) !== Number(filing.cik)) return [];
      const text = (b.readingText ?? b.text ?? "").trim().replace(/\s+/g, " ");
      if (text.length < 65 || /(?:forward.looking statements|safe harbor|incorporated by reference|indicate by check mark|address and telephone number|pursuant to section|we have filed|^please carefully consider)/i.test(text)) return [];
      const isBusiness = /^(?:item 1[. ]+business|(?:our )?(?:business|products|services|customers|consumers|sellers|advertisers|competition|overview|retail|strategy))|revenue recognition|results of operations|how we generate/i.test(b.title);
      const isCommercial = /we (?:serve|offer|provide|earn|generate|derive|sell|operate)|fees? (?:we |for |from )|revenue (?:is|from|consists)|subscription|commercial (?:model|agreement)|we (?:receive|charge)|sales (?:increased|decreased)/i.test(text);
      const score = 5 * Number(isBusiness) + 4 * Number(isCommercial)
        + Number(/customers?|consumers?|products?|competition|competitors|investment|pricing/i.test(text))
        - 6 * Number(/tax provision|taxation|deferred tax|lawsuits?|settlement agreement|balances? of (?:our )?cash|interest rate swaps/i.test(text))
        + Math.min(text.length, 330) / 330;
      return [{ b, text: text.slice(0, 1850), score }];
    });
    const limit = annual.test(filing.form) ? 25 : index === 0 ? 17 : current.test(filing.form) ? 10 : 3;
    candidates.sort((a, b) => b.score - a.score);
    const groups = subjects.map(re => candidates.filter(x => re.test(x.text)));
    groups.push(candidates);
    let added = 0;
    for (let pass = 0; pass < limit && added < limit; pass++) {
      for (const list of groups) {
        const next = list.find(x => !seen.has(x.text));
        if (!next) continue;
        const { b, text } = next;
        seen.add(text);
        result.push({ id: "S" + (result.length + 1), title: filing.form + " · " + filing.reportDate,
          url: b.sourceUrl, date: filing.filedAt.slice(0,10), category: "sec", text,
          locator: (b.title || b.filename).slice(0, 110) + " · " + b.id });
        if (++added >= limit) break;
      }
    }
    if (index === 0 && !added) throw Error("No readable business evidence in " + filing.accession);
  }
  return result;
}
