import { readFilingMaterialState, readMaterialSnapshot } from "../../filing-material/store.ts";
import { edgarArchiveCik, secArchiveRoot } from "../../sec-archive/sec-sources.ts";
import type { BusinessFlowQuarter } from "../business-flow-contract.ts";
import type { PublicCapitalStructure } from "../capital-structure-contract.ts";
import type { DisclosureArchiveEnv } from "../data/disclosure-audit.ts";
import { extractReleaseFacts, type ReleaseSnapshot } from "../data/release-facts.ts";
import { SEC_DOCUMENT_MAX_BYTES } from "../runtime/limits.ts";

export type { ReleaseSnapshot } from "../data/release-facts.ts";

export function isReleaseQuarter(q: BusinessFlowQuarter): boolean {
  return /^(?:Earnings release\b|SEC (?:filing )?[68]-K\b)/i.test(q.sources[0]?.title ?? "") ||
    /^SEC [68]-K\b/i.test(q.basisLabel);
}

/** Pin the exhibit to the same issuer, accession and quarter as the verified income statement. */
export async function readReleaseSnapshot(env: DisclosureArchiveEnv, ticker: string, q: BusinessFlowQuarter,
  capital: PublicCapitalStructure | null): Promise<ReleaseSnapshot | undefined> {
  if (!isReleaseQuarter(q) || !q.periodStart) return;
  const source = q.sources[0];
  if (!source) return;
  const accession = source.id;
  const cik = edgarArchiveCik(source.url);
  if (!cik || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) return;
  const root = secArchiveRoot(cik, accession) + "/";
  if (!source.url.startsWith(root)) return;
  const state = await readFilingMaterialState(env, ticker, accession);
  if (state?.status !== "ready" || state.ref.accession !== accession || state.ref.ticker !== ticker) return;
  const { documents, filing } = await readMaterialSnapshot(env, state.ref);
  if (filing.accession !== accession || filing.ticker !== ticker || Number(filing.cik) !== cik || !/^[68]-K(?:\/A)?$/.test(filing.form)) return;
  const incomeUrl = q.figures.revenue?.lineage?.find(line => line.accession === accession)?.url;
  const html = documents.filter(d => d.url.startsWith(root) && d.bytes <= SEC_DOCUMENT_MAX_BYTES && /html/i.test(d.contentType));
  const exhibit = html.find(d => d.url === incomeUrl && /^EX-99/i.test(d.type))
    ?? html.find(d => /^EX-99(?:\.0?1)?$/i.test(d.type))
    ?? html.find(d => d.url === incomeUrl || d.url === source.url);
  if (!exhibit) return;
  const raw = await env.SEC_FILINGS.get(exhibit.rawKey);
  if (!raw) throw new Error("RELEASE_EXHIBIT_MISSING");
  const start = Date.parse(q.periodStart);
  const prior = capital?.quarters.find(p => p.cashFlow?.periodEnd === p.periodEnd && Date.parse(p.periodEnd) + 86_400_000 === start)?.cashFlow;
  const capex = prior?.investing.lines?.filter(line => line.group === "capex");
  const facts = extractReleaseFacts(await raw.text(), q.periodEnd, prior && prior.currency === q.currency ? {
    periodStart: prior.periodStart, periodEnd: prior.periodEnd, currency: prior.currency,
    operating_cash_flow: Number(prior.operating.total),
    capex: capex?.length ? -capex.reduce((sum, line) => sum + Number(line.value), 0) : undefined,
  } : undefined, q.currency);
  if (!Object.keys(facts).length || Object.values(facts).some(f => f.currency !== q.currency || f.periodEnd !== q.periodEnd)) return;
  for (const [key, metric] of [["revenue","revenue"],["operating_income","operating"],["net_income","net"]] as const) {
    const amount = q.figures[metric]?.value;
    if (facts[key] && amount != null && Number(amount) * q.scale !== facts[key]!.value) {
      console.warn("Release does not reconcile with published quarter", { ticker, accession, metric });
      return;
    }
  }
  return {
    ticker, periodStart: q.periodStart, periodEnd: q.periodEnd, currency: q.currency, accession,
    form: filing.form, filedAt: filing.filedAt, url: exhibit.url, facts,
    ...(prior && (facts.capex?.derivationFormula || facts.operating_cash_flow?.derivationFormula)
      ? { priorAccessions: prior.sources.map(s => s.accession) } : {}),
  };
}
