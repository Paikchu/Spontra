import type { AnalysisEnv } from "../../../operations.ts";
import type { MaterialState } from "../../../foundation/filing-material/contract.ts";
import { materialStateKey, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import type { SecHistorySnapshot } from "../../../foundation/financials/fundamentals/sec-history-types.ts";
import { normalizeTicker } from "../../../foundation/financials/runtime/policy.ts";
import { readHistory } from "../../../foundation/financials/runtime/history.ts";
import { discoveryStateKey, type DiscoveryState } from "../../../foundation/sec-archive/discovery-state.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { D1CacheStore } from "../../../foundation/storage/sec-cache.ts";
import { sha256 } from "../../../lib/sha256.ts";

export type MacroFilingEvidence = {
  form: string;
  accessionNumber: string;
  filingDate: string;
  reportDate: string;
  acceptedAt: string | null;
  documentUrl: string;
  items: string;
  excerpt: string | null;
};

export type MacroResearchEvidence = {
  publicationId: string;
  publishedAt: string;
  dataAsOf: string;
  title: string;
  accessionNumber: string | null;
  excerpt: string;
};

export type MacroCompanyEvidence = {
  ticker: string;
  asOf: string;
  status: "current" | "partial" | "missing" | "unavailable";
  latestFiling: MacroFilingEvidence | null;
  latestUpdate: MacroFilingEvidence | null;
  /** A newer earnings release may precede a subsequent unrelated disclosure. */
  earningsRelease?: MacroFilingEvidence;
  earnings: MacroResearchEvidence | null;
  /** Published company research, never a statement of the account owner's investment thesis. */
  business: MacroResearchEvidence | null;
  gaps: string[];
};

type Filing = Omit<MacroFilingEvidence, "excerpt"> & { cik: string };
const periodic = /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/;
const currentReport = /^[68]-K(?:\/A)?$/;
const isRelease = (f: Filing) => f.form.startsWith("8-K") && /(?:^|,)\s*2\.02\b/.test(f.items);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s));
const compact = (s: string, limit: number) => s.replace(/\s+/g, " ").trim().slice(0, limit);
const disclosedAt = (f: Filing) => Date.parse(f.acceptedAt || f.filingDate);

function knownFilings(index: Filing[], discovery: DiscoveryState | null, cutoff: number) {
  const byAccession = new Map(index.map((f) => [f.accessionNumber, f]));
  for (const f of Array.isArray(discovery?.current) ? discovery.current : []) {
    if (!f?.accession || !discovery?.cik) continue;
    const previous = byAccession.get(f.accession);
    const cik = discovery.cik;
    byAccession.set(f.accession, {
      cik, form: f.form, accessionNumber: f.accession, filingDate: f.filingDate,
      reportDate: f.reportDate || previous?.reportDate || "",
      acceptedAt: f.acceptedAt || previous?.acceptedAt || null,
      documentUrl: f.document ? secArchiveDocumentUrl(secArchiveRoot(Number(cik), f.accession), f.document) : previous?.documentUrl ?? "",
      items: f.items || previous?.items || "",
    });
  }
  const day = new Date(cutoff).toISOString().slice(0, 10);
  const candidates = [...byAccession.values()]
    .filter((f) => (periodic.test(f.form) || currentReport.test(f.form))
      && /^\d{10}-\d{2}-\d{6}$/.test(f.accessionNumber) && isDate(f.filingDate) && Number(f.cik) > 0
      && (!discovery?.cik || Number(f.cik) === Number(discovery.cik)));
  // A filing date alone cannot prove that an intraday release was public at the trigger.
  const timed = (f: Filing) => Boolean(f.acceptedAt && /(?:Z|[+-]\d{2}:\d{2})$/i.test(f.acceptedAt) && Number.isFinite(disclosedAt(f)));
  const unconfirmed = candidates.some((f) => f.filingDate === day && !timed(f));
  const filings = candidates
    .filter((f) => f.acceptedAt ? timed(f) && disclosedAt(f) <= cutoff : f.filingDate < day)
    .sort((a, b) => disclosedAt(b) - disclosedAt(a) || b.accessionNumber.localeCompare(a.accessionNumber));
  return { filings, unconfirmed };
}

function filingEvidence(f: Filing, excerpt: string | null): MacroFilingEvidence {
  const root = secArchiveRoot(Number(f.cik), f.accessionNumber);
  return {
    form: f.form, accessionNumber: f.accessionNumber, filingDate: f.filingDate,
    reportDate: f.reportDate, acceptedAt: f.acceptedAt, items: f.items.slice(0, 100),
    documentUrl: f.documentUrl.startsWith(root + "/") && f.documentUrl.length <= 380
      ? f.documentUrl : secArchiveDocumentUrl(root, f.accessionNumber + "-index.htm"),
    excerpt,
  };
}

const metrics = [
  "revenue", "gross_profit", "operating_income", "net_income", "diluted_eps",
  "operating_cash_flow", "capex", "cash", "long_term_debt", "interest_expense", "inventory", "receivables",
] as const;

export function filingFacts(history: SecHistorySnapshot | null, filing: Pick<Filing, "form" | "accessionNumber" | "filingDate" | "reportDate">): string | null {
  if (!Array.isArray(history?.series) || !isDate(filing.reportDate) || filing.reportDate > filing.filingDate) return null;
  const quarter = filing.form.startsWith("10-Q");
  const facts: string[] = [];
  for (const name of metrics) {
    const series = history.series.find((s) => s?.seriesId === name);
    const points = quarter ? series?.quarters : series?.annual;
    if (!Array.isArray(points)) continue;
    const point = points.find((p) => p?.qualityStatus === "validated_xbrl" && p.basis === "gaap"
      && p.sourceAccession === filing.accessionNumber && p.sourceFiledAt === filing.filingDate
      && p.endDate === filing.reportDate && p.periodScope === (quarter ? "quarter" : "annual")
      && p.currency && /^[A-Z]{3}$/.test(p.currency)
      && p.unit === (name === "diluted_eps" ? p.currency + "/shares" : p.currency)
      && p.value != null && String(p.value).trim() && Number.isFinite(Number(p.value)) && String(p.value).length <= 28);
    if (point) facts.push(`${name} ${point.value} ${point.unit}`);
  }
  return facts.length ? `SEC XBRL ${quarter ? "单季" : "全年"}及期末数据（${filing.reportDate}） · ${facts.join(" / ")}` : null;
}

// A ready snapshot already contains the extracted SEC paragraphs. Never request material
// preparation or fetch a live filing from a notification handler.
async function archivedExcerpt(env: AnalysisEnv, ticker: string, f: Filing, cutoff: number): Promise<string | null> {
  const entry = await new D1CacheStore(env.DB!).getCache<MaterialState>(materialStateKey(ticker, f.accessionNumber));
  const state = entry?.payload;
  if (!entry || !(Date.parse(entry.fetchedAt) <= cutoff) || state?.status !== "ready"
    || state.ref.ticker !== ticker || state.ref.accession !== f.accessionNumber
    || !(Date.parse(state.preparedAt) <= cutoff)) return null;

  const snapshot = await readMaterialSnapshot({
    SEC_FILINGS: { get: (key) => env.SEC_FILINGS.get(key, { range: { offset: 0, length: 4 * 1024 * 1024 } }) },
  }, state.ref);
  const { filing } = snapshot;
  if (filing.ticker !== ticker || filing.accession !== f.accessionNumber || filing.form !== f.form
    || Number(filing.cik) !== Number(f.cik) || filing.filedAt !== f.filingDate
    || (f.reportDate && filing.reportDate !== f.reportDate) || !(Date.parse(snapshot.createdAt) <= cutoff)
    || snapshot.coverage?.issues?.length) return null;

  const root = secArchiveRoot(Number(f.cik), f.accessionNumber) + "/";
  const primary = periodic.test(f.form);
  const sources = new Set(snapshot.documents.filter((d) =>
    d.url.startsWith(root) && (d.url === filing.documentUrl || (!primary && /^EX-99\b/i.test(d.type))),
  ).map((d) => d.url));
  const sections = /management['’]s discussion|results of operations|liquidity and capital resources|operating and financial review|market risk|financial results|outlook/i;
  const topics = /interest rates?|financing|borrowings?|debt|cash flows?|liquidity|demand|orders?|backlog|gross margin|inflation|pricing|foreign exchange|revenues?|net sales|operating income|guidance/i;
  const candidates = snapshot.blocks.flatMap((b, index) => {
    if (b.kind !== "paragraph" || !sources.has(b.sourceUrl)) return [];
    const text = (b.text ?? b.readingText ?? "").trim();
    if (text.length < 55 || !topics.test(text) || /forward.looking statements|table of contents/i.test(text)) return [];
    const score = (sections.test(b.title) ? 4 : 0) + (/\d/.test(text) ? 2 : 0)
      + (/increased|decreased|attributable|due to|as a result|expect/i.test(text) ? 1 : 0);
    return [{ b, text, score, index }];
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  const passages: string[] = [];
  for (const { b, text } of candidates.slice(0, 6)) {
    if (b.range?.sha256 && await sha256(b.text ?? text) !== b.range.sha256) continue;
    const excerpt = compact(text, 320);
    const ref = b.sourceUrl === f.documentUrl ? b.id : b.filename + " " + b.id;
    passages.push(`[${compact(ref, 100)}] ${excerpt}${text.length > 320 ? "…" : ""}`);
    if (passages.length === 2) break;
  }
  return passages.length ? "SEC 原文摘录 " + passages.join("\n") : null;
}

type ResearchRow = Omit<MacroResearchEvidence, "excerpt"> & { summary: string; bodyKey: string; digest: string };

async function published(
  env: AnalysisEnv, ticker: string, asOf: string, filing: Filing | null,
): Promise<MacroResearchEvidence | null> {
  // Resolve the published version visible at the trigger, even if a newer version has since replaced it.
  const row = await env.DB!.prepare(`
    SELECT p.publication_id AS publicationId, p.accession_number AS accessionNumber,
           p.data_as_of AS dataAsOf, p.published_at AS publishedAt,
           substr(p.title, 1, 140) AS title, substr(p.summary, 1, 320) AS summary,
           p.body_r2_key AS bodyKey, p.content_sha256 AS digest
    FROM research_publications p
    JOIN research_current_publications c ON c.subject_key = p.subject_key AND c.version_number >= p.version_number
    WHERE p.ticker = ? AND p.skill_id = ?
      AND (? IS NULL OR p.accession_number = ?)
      AND julianday(p.published_at) <= julianday(?) AND julianday(p.data_as_of) <= julianday(?)
    ORDER BY julianday(p.published_at) DESC, p.version_number DESC LIMIT 1`)
    .bind(ticker, filing ? "earnings" : "business", filing?.accessionNumber ?? null, filing?.accessionNumber ?? null, asOf, asOf)
    .first<ResearchRow>();
  if (!row || (filing && Date.parse(row.publishedAt) < disclosedAt(filing))) return null;
  const { summary, bodyKey, digest, ...meta } = row;
  let excerpt = compact(summary, 300);
  if (env.SEC_FILINGS && bodyKey?.startsWith("research-v2/publications/") && bodyKey.endsWith("/" + row.publicationId + ".md")) {
    const body = await env.SEC_FILINGS.get(bodyKey, { range: { offset: 0, length: 65_536 } })
      .then((object) => object?.text()).catch(() => null);
    if (body && await sha256(body) === digest) {
      const lines = body.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^(?:#|[|]|!\[)/.test(s));
      const keyLines = lines.filter((s) => /利率|融资|负债|现金流|毛利率|指引|订单|定价|需求|风险|假设|验证/.test(s));
      excerpt = [...new Set([lines[0], ...keyLines, ...lines])]
        .filter((s): s is string => Boolean(s)).slice(0, 5).map((s) => compact(s, 260)).join("\n").slice(0, filing ? 920 : 640) || excerpt;
    }
  }
  return excerpt && excerpt !== row.title ? { ...meta, excerpt } : null;
}

async function readReleaseRevenue(env: AnalysisEnv, ticker: string, f: Filing, cutoff: number): Promise<string | null> {
  const cached = await new D1CacheStore(env.DB!).getCache<unknown>("sec:revenue-history:v1:" + f.cik);
  if (!cached || !(Date.parse(cached.fetchedAt) <= cutoff)) return null;
  const history = readHistory(cached.payload, ticker);
  const q = history?.quarters.find((q) => q.source.accession === f.accessionNumber && q.source.filedAt === f.filingDate
    && q.basis === "reported" && q.periodEnd <= f.filingDate
    && q.source.url.startsWith(secArchiveRoot(Number(f.cik), f.accessionNumber) + "/"));
  if (!q || !Number.isFinite(Number(q.revenue) * q.scale)) return null;
  return `披露的单季收入（${q.periodStart} 至 ${q.periodEnd}）${Number(q.revenue) * q.scale} ${q.currency}，来源 ${q.source.url.slice(0, 380)}`;
}

async function readUpdate(env: AnalysisEnv, ticker: string, f: Filing, asOf: string): Promise<MacroFilingEvidence> {
  const cutoff = Date.parse(asOf);
  const [revenue, report] = await Promise.all([
    currentReport.test(f.form) ? readReleaseRevenue(env, ticker, f, cutoff).catch(() => null) : null,
    published(env, ticker, asOf, f).catch(() => null),
  ]);
  const original = !revenue && !report ? await archivedExcerpt(env, ticker, f, cutoff).catch(() => null) : null;
  const excerpt = [revenue, original, report && `已发布研究 ${report.publicationId}（${report.publishedAt}）摘录 · ${report.excerpt.slice(0, 380)}`].filter(Boolean).join("\n");
  return filingEvidence(f, excerpt || null);
}

async function readIndex(db: D1Database, ticker: string, asOf: string) {
  return db.prepare(`SELECT cik, form, accession_number AS accessionNumber, filing_date AS filingDate,
      COALESCE(report_date, '') AS reportDate, COALESCE(document_url, '') AS documentUrl,
      accepted_at AS acceptedAt, COALESCE(items, '') AS items
      FROM sec_filings WHERE ticker = ? AND (created_at IS NULL OR julianday(created_at) <= julianday(?))
        AND form IN ('10-Q','10-K','20-F','40-F','8-K','6-K','10-Q/A','10-K/A','20-F/A','40-F/A','8-K/A','6-K/A')
      ORDER BY filing_date DESC, accession_number DESC LIMIT 160`)
      .bind(ticker, asOf).all<Filing>();
}

export async function readMacroCompanyEvidence(
  env: AnalysisEnv, rawTicker: string, asOf: string,
): Promise<MacroCompanyEvidence> {
  const ticker = normalizeTicker(rawTicker);
  const cutoff = Date.parse(asOf);
  const out: MacroCompanyEvidence = {
    ticker: ticker ? rawTicker.trim().toUpperCase() : "", asOf, status: "unavailable", latestFiling: null, latestUpdate: null,
    earnings: null, business: null, gaps: [],
  };
  if (!env.DB || !ticker || !Number.isFinite(cutoff)) {
    out.gaps.push("缺少可用的公司代码、触发时间或资料库。");
    return out;
  }
  const db = env.DB;
  const cache = new D1CacheStore(db);
  const [index, discovery, history, business] = await Promise.all([
    readIndex(db, ticker, asOf).catch(() => null),
    cache.getCache<DiscoveryState>(discoveryStateKey(ticker)).catch(() => null),
    cache.getCache<SecHistorySnapshot>("sec:fundamentals:" + ticker).catch(() => null),
    published(env, ticker, asOf, null).catch(() => null),
  ]);
  out.business = business;
  if (!business) out.gaps.push("无已发布的公司业务分析可作研究基线，不能据持仓推断个人买入理由。");
  if (!index) {
    out.gaps.push("SEC 索引读取失败，无法确认最新财报。");
    return out;
  }
  const discoveryAtTrigger = discovery && Date.parse(discovery.fetchedAt) <= cutoff
    && (!discovery.payload?.checkedAt || Date.parse(discovery.payload.checkedAt) <= cutoff) ? discovery.payload : null;
  const { filings, unconfirmed } = knownFilings(index.results, discoveryAtTrigger, cutoff);
  if (unconfirmed) out.gaps.push("同日存在无法确认披露时刻的申报，未纳入分析，最新一期仍需核对。");
  // A later amendment to an older period must not displace the latest reporting period.
  const periodicFilings = filings.filter((f) => periodic.test(f.form));
  const latest = periodicFilings.sort((a, b) => b.reportDate.localeCompare(a.reportDate))[0];
  const updates = filings.filter((f) => f !== latest && (!latest || disclosedAt(f) >= disclosedAt(latest)));
  const update = updates[0];
  const release = updates.find(isRelease);
  if (latest) {
    const facts = filingFacts(history && Date.parse(history.fetchedAt) <= cutoff ? history.payload : null, latest);
    const [earnings, original] = await Promise.all([
      published(env, ticker, asOf, latest).catch(() => null),
      archivedExcerpt(env, ticker, latest, cutoff).catch(() => null),
    ]);
    out.latestFiling = filingEvidence(latest, [facts, original].filter(Boolean).join("\n") || null);
    out.earnings = earnings;
    if (!out.earnings) out.gaps.push("未取得与本期申报编号匹配的已发布财报分析。");
    if (!out.latestFiling.excerpt && !out.earnings) out.gaps.push("本期只有申报索引，未取得可核实的财务数据或研报摘录。");
  } else {
    out.gaps.push("未查到触发时已披露的定期财报。");
  }
  if (update) {
    out.latestUpdate = await readUpdate(env, ticker, update, asOf);
    if (release && update !== release) out.earningsRelease = await readUpdate(env, ticker, release, asOf);
    if (release) out.gaps.push(`另有 ${release.filingDate} ${release.form} 业绩披露（Item 2.02，${release.accessionNumber}），需和定期财报分开核对。`);
    if (update !== release) out.gaps.push(`另有 ${update.form} 更新，不能仅凭申报类型判断业绩变化。`);
  }
  out.status = !latest && !update ? "missing"
    : latest && (out.earnings || out.latestFiling?.excerpt) && !update && !unconfirmed ? "current" : "partial";
  return out;
}
