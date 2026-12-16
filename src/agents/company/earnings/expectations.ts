import type { MaterialRef, MaterialSnapshot, MaterialState } from "../../../foundation/filing-material/contract.ts";
import type { IndustryCategory } from "../business/classification-contract.ts";
import { INDUSTRY_CATEGORIES } from "../business/classification-contract.ts";
import { nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { blockText } from "../../../foundation/publishing/artifact/document.ts";
import { readArtifactVersion } from "../../../foundation/publishing/artifact/store.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { releasePeriodEnd } from "../../../foundation/financials/runtime/earnings-release.ts";
import { readFilingMarkdown, searchFilingMarkdown, sourceText } from "../../../foundation/filing-material/read.ts";
import { loadReportContinuity } from "./sec/continuity.ts";
import type { SecFiling } from "./sec/sec.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { ValuationStore } from "../valuation/index.ts";
const playbooks: Partial<Record<IndustryCategory, string>> = {
    cloud_infrastructure: "Separate contracted power from operating IT load, period-average utilization from period-end capacity, and investment outlays from commitments. Trace delivery, depreciation and financing covenants.",
    ai_compute: "Connect unit mix, utilization, inventory, capacity commitments and realized margins. Distinguish contracted volumes from delivered units.",
    semiconductors: "Check inventory days, utilization, mix, purchase commitments and the effect of under-absorption on gross profit.",
    enterprise_software: "Compare recurring revenue, retention, current RPO, duration, billings, SBC and net dilution when disclosed.",
    developer_tools: "Check usage versus contracted demand, retention, current RPO, hosting costs and dilution where disclosed.",
    productivity_software: "Check recurring growth, seat or price effects, current RPO and stock-based dilution.",
    networking_edge: "Compare traffic, paid adoption and contract conversion with infrastructure and network costs, cash investment and gross margin.",
    security: "Check customer retention, contract duration, RPO conversion and delivery costs when disclosed.",
    consumer_banking: "Check deposit costs, net interest margin, delinquency, loss provisions and regulatory capital.",
    commercial_banking: "Check credit quality, deposit mix, funding costs and capital adequacy.",
    retail_distribution: "Compare same-store growth, unit versus price effects, inventory turnover and promotional margins.",
};
export const disclosureCutoff = (filing: SecFiling) => filing.acceptedAt || filing.filingDate.slice(0, 10) + "T00:00:00.000Z";
type Ready = Extract<MaterialState, {
    status: "ready";
}>;
export function earlierMaterial(state: MaterialState, filing: SecFiling): state is Ready {
    return state.status === "ready" && state.filing.ticker === filing.ticker && state.ref.accession !== filing.accessionNumber && state.filing.filedAt.slice(0, 10) < filing.filingDate.slice(0, 10);
}
async function lastWatch(env: AnalysisEnv, filing: SecFiling, cutoff: string) {
    const currentPeriod = (filing.reportDate || filing.filingDate).slice(0, 10);
    const currentTopicSubject = `earnings:${currentPeriod}`;
    const row = await env.DB!.prepare(`SELECT v.artifact_id, v.version, v.hash, COALESCE(f.accession_number, a.subject) AS accession FROM analysis_artifacts a
    JOIN analysis_artifact_versions v ON v.artifact_id=a.artifact_id
    LEFT JOIN sec_filings f ON f.ticker=a.ticker AND f.form IN ('10-Q','10-K','20-F','40-F')
      AND (a.subject=f.accession_number OR a.subject='earnings:'||substr(f.report_date,1,10))
    WHERE a.kind='filing-report' AND a.ticker=? AND a.subject<>? AND a.subject<>?
      AND ((f.accession_number IS NOT NULL AND f.filing_date<? AND substr(f.report_date,1,10)<?)
        OR (a.subject LIKE 'earnings:%' AND length(a.subject)=19 AND substr(a.subject,10,10)<?))
      AND ((a.published_version=v.version AND a.published_hash=v.hash AND a.published_at<?) OR EXISTS
        (SELECT 1 FROM analysis_artifact_checks c WHERE c.artifact_id=v.artifact_id AND c.version=v.version
         AND c.stage='publication' AND c.created_at<? AND json_extract(c.result,'$.hash')=v.hash))
    ORDER BY COALESCE(substr(f.report_date,1,10), substr(a.subject,10,10)) DESC, v.version DESC LIMIT 1`)
        .bind(filing.ticker, filing.accessionNumber, currentTopicSubject, filing.filingDate, currentPeriod, currentPeriod, cutoff, cutoff)
        .first<{
        artifact_id: string;
        accession: string;
        version: number;
        hash: string;
    }>();
    if (!row)
        return null;
    const stored = await readArtifactVersion(env, row.artifact_id, row.version);
    const watch = stored?.document.blocks.find(b => b.id === "what-to-watch");
    if (!watch || stored?.hash !== row.hash)
        return null;
    const items: string[] = [];
    const collect = (nodes: HtmlNode[]) => {
        for (const node of nodes)
            if (node.type === "element") {
                if (["li", "p", "tr"].includes(node.tag)) {
                    const statement = nodeText(node.children).trim();
                    if (statement)
                        items.push(statement);
                }
                else
                    collect(node.children);
            }
    };
    collect(parseHtml(watch.html).nodes);
    if (!items.length)
        items.push(blockText(watch.html));
    return { ref: "prior-watch-" + row.hash, accession: row.accession, version: row.version, hash: row.hash, items: items.map((text, i) => ({ id: "watch-" + (i + 1), text })) };
}
async function priorModel(env: AnalysisEnv, filing: SecFiling, cutoff: string) {
    const ref = await env.DB!.prepare("SELECT version_id FROM valuation_versions WHERE ticker=? AND report_status='ready' AND generated_at<? AND research_as_of<? ORDER BY generated_at DESC LIMIT 1").bind(filing.ticker, cutoff, cutoff).first<{
        version_id: string;
    }>();
    if (!ref)
        return null;
    const pub = await new ValuationStore(env.DB!).version(filing.ticker, ref.version_id);
    const base = pub?.model?.scenarios.base;
    if (!pub?.model || !base)
        return null;
    const accession = filing.accessionNumber.replaceAll("-", "");
    if (pub.evidence.some(e => e.documentId?.includes(filing.accessionNumber) || e.url?.includes("/" + accession + "/")))
        return null;
    return { ref: "prior-model-" + pub.versionId, source: "Spontra internal base case", version: pub.versionId, asOf: pub.researchAsOf, anchorPeriod: pub.financialPeriodEnd, modelType: pub.model.modelType,
        forecast: "Annual forecast periods in the published base scenario; compare quarterly results only when the basis permits.", drivers: { ...base.drivers, discountRate: pub.model.discountRate.components }, sourceIds: base.evidenceIds };
}
/** Date of the earnings period in the release itself. Its cover date is the disclosure event. */
export function earningsPeriod(snapshot: MaterialSnapshot) {
    const earningsDocs = new Set(snapshot.documents.filter(d => /^EX-99/i.test(d.type) || d.filename === snapshot.filing.primaryDocument).map(d => d.id));
    const text = snapshot.blocks.filter(b => earningsDocs.has(b.documentId) && b.kind === "paragraph" && b.text).map(b => b.text).join("\n");
    return releasePeriodEnd(text, snapshot.filing.filedAt);
}

/** Markdown-aware period detector: falls back to reading stored Markdown blocks when large exhibits store text out-of-line. */
export async function resolveEarningsPeriod(env: AnalysisEnv, snapshot: MaterialSnapshot): Promise<string | null> {
    const direct = earningsPeriod(snapshot);
    if (direct) return direct;
    const earningsDocs = new Set(snapshot.documents.filter(d => /^EX-99/i.test(d.type) || d.filename === snapshot.filing.primaryDocument).map(d => d.id));
    const chunks: string[] = [];
    for (const block of snapshot.blocks.filter(b => earningsDocs.has(b.documentId) && b.kind === "paragraph").slice(0, 6)) {
        if (block.storage === "inline" && block.text) chunks.push(block.text);
        else if (block.range) {
            const page = await readFilingMarkdown(env, snapshot, { anchor: block.id, maxChars: 6000 }).catch(() => null);
            if (page?.text) chunks.push(page.text);
        }
    }
    return chunks.length ? (releasePeriodEnd(chunks.join("\n"), snapshot.filing.filedAt) ?? null) : null;
}

const GUIDANCE_HEADING = /business outlook|financial outlook|guidance|we expect.*(?:revenue|income)|full.year outlook/i;
const GUIDANCE_QUERIES = ["business outlook", "financial outlook", "guidance", "full-year outlook", "we expect"];

async function collectGuidanceBlocks(env: AnalysisEnv, snap: MaterialSnapshot, requireCurrentDoc: boolean): Promise<Array<{ material: MaterialRef; anchor: string; url: string; text: string }>> {
    const allowedDoc = (docId: string) => {
        if (!requireCurrentDoc) return true;
        return /^(?:EX-99|8-K|6-K)/i.test(snap.documents.find(d => d.id === docId)?.type ?? "");
    };
    const seen = new Set<string>();
    const candidateIds: string[] = [];
    for (const b of snap.blocks) {
        if (!allowedDoc(b.documentId)) continue;
        if (GUIDANCE_HEADING.test(b.title + " " + (b.text ?? "")) && !seen.has(b.id)) {
            seen.add(b.id);
            candidateIds.push(b.id);
        }
    }
    for (const query of GUIDANCE_QUERIES) {
        if (candidateIds.length >= 14) break;
        const found = await searchFilingMarkdown(env, snap, { query, limit: 6 }).catch(() => ({ matches: [] }));
        for (const match of found.matches) {
            const block = snap.blocks.find(b => b.id === match.anchor);
            if (!block || !allowedDoc(block.documentId) || seen.has(match.anchor)) continue;
            seen.add(match.anchor);
            candidateIds.push(match.anchor);
        }
    }
    const out: Array<{ material: MaterialRef; anchor: string; url: string; text: string }> = [];
    for (const blockId of candidateIds.slice(0, 14)) {
        const direct = await sourceText(env, snap, blockId).catch(() => null);
        if (direct) {
            out.push({ material: snap.ref, anchor: blockId, url: direct.url, text: direct.text.slice(0, 1600) });
            continue;
        }
        const page = await readFilingMarkdown(env, snap, { anchor: blockId, maxChars: 1600 }).catch(() => null);
        const block = snap.blocks.find(b => b.id === blockId);
        if (page?.text) {
            out.push({ material: snap.ref, anchor: blockId, url: block?.sourceUrl ?? snap.filing.documentUrl, text: page.text.slice(0, 1600) });
        }
    }
    return out;
}

export async function freezeFilingExpectations(env: AnalysisEnv, filing: SecFiling, current: MaterialSnapshot) {
    const asOf = disclosureCutoff(filing);
    const currentPeriod = (filing.reportDate || filing.filingDate).slice(0, 10);
    const [materials, watch, model, tags, memoryRows, threadRow, continuity] = await Promise.all([
        listFilingMaterials(env, filing.ticker), lastWatch(env, filing, asOf), priorModel(env, filing, asOf),
        env.DB!.prepare("SELECT DISTINCT sector FROM sec_business_tags WHERE ticker=? AND status='verified' AND updated_at<? ORDER BY sector").bind(filing.ticker, asOf).all<{
            sector: IndustryCategory;
        }>(),
        env.DB!.prepare(`SELECT topic_key AS topicKey, memory_type AS memoryType, statement, confidence,
            first_seen_period AS firstSeenPeriod, last_confirmed_period AS lastConfirmedPeriod,
            horizon, next_test AS nextTest, falsifier, due_period AS duePeriod, status
          FROM sec_memory_items
          WHERE ticker=? AND (status IN ('active','provisional') OR (status='stale' AND due_period IS NOT NULL))
            AND (last_confirmed_period < ? OR ((last_confirmed_period IS NULL OR last_confirmed_period = '') AND updated_at < ?))
          ORDER BY CASE WHEN status = 'stale' THEN 1 ELSE 0 END, CASE WHEN due_period IS NOT NULL THEN 0 ELSE 1 END, materiality_score DESC LIMIT 15`)
          .bind(filing.ticker, currentPeriod, asOf).all<{
            topicKey: string; memoryType: string; statement: string; confidence: string;
            firstSeenPeriod: string; lastConfirmedPeriod: string;
            horizon: string | null; nextTest: string | null; falsifier: string | null; duePeriod: string | null; status: string;
          }>().catch(() => ({ results: [] })),
        env.DB!.prepare("SELECT summary FROM sec_company_memory_threads WHERE ticker=? AND updated_at<? LIMIT 1")
          .bind(filing.ticker, asOf).first<{ summary: string }>().catch(() => null),
        loadReportContinuity(env.DB!, filing).catch(() => null),
    ]);
    const prior = materials.filter((m): m is Ready => earlierMaterial(m, filing)).sort((a, b) => b.filing.filedAt.localeCompare(a.filing.filedAt));
    const periodic = prior.find(m => m.filing.form.replace("/A", "") === current.filing.form.replace("/A", "")) ?? prior.find(m => /^(10-Q|10-K|20-F|40-F)/.test(m.filing.form));
    const guidance: Array<{
        material: MaterialRef;
        anchor: string;
        url: string;
        text: string;
    }> = [];
    // The freshest completed earnings release with actual forward guidance. A later event-only 8-K cannot displace it.
    const subjectPeriod = /^(?:8-K|6-K)/.test(current.filing.form) ? await resolveEarningsPeriod(env, current) : current.filing.reportDate;
    for (const release of prior.filter(m => /^(?:8-K|6-K)(?:\/A)?$/.test(m.filing.form)).slice(0, 12)) {
        const snap = await readMaterialSnapshot(env, release.ref);
        const reportedPeriod = await resolveEarningsPeriod(env, snap);
        if (!subjectPeriod || !reportedPeriod || reportedPeriod >= subjectPeriod)
            continue;
        const blocks = await collectGuidanceBlocks(env, snap, true);
        guidance.push(...blocks);
        if (guidance.length)
            break;
    }
    if (!guidance.length && periodic) {
        const snap = await readMaterialSnapshot(env, periodic.ref).catch(() => null);
        if (snap) guidance.push(...(await collectGuidanceBlocks(env, snap, false)).slice(0, 6));
    }
    const industry = tags.results.filter(t => Object.hasOwn(INDUSTRY_CATEGORIES, t.sector) && playbooks[t.sector]).map(t => ({ category: t.sector, questions: playbooks[t.sector]! }));
    const memory = {
        summary: threadRow?.summary ? threadRow.summary.slice(0, 1500) : null,
        items: memoryRows.results,
        continuity: continuity ? { asOf: continuity.asOf, warnings: continuity.warnings, reports: continuity.reports.map(r => ({ accessionNumber: r.accessionNumber, form: r.form, reportDate: r.reportDate, filingDate: r.filingDate, reason: r.reason, excerpt: r.text.slice(0, 2000) })) } : null,
    };
    return { asOf, guidance, watch, model, industry, memory, comparison: periodic?.ref ?? null };
}
export type FilingExpectations = Awaited<ReturnType<typeof freezeFilingExpectations>>;
