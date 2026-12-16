import type { MaterialRef, MaterialSnapshot, MaterialState } from "../../../foundation/filing-material/contract.ts";
import type { IndustryCategory } from "../business/classification-contract.ts";
import { INDUSTRY_CATEGORIES } from "../business/classification-contract.ts";
import { nodeText, parseHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { blockText } from "../../../foundation/publishing/artifact/document.ts";
import { readArtifactVersion } from "../../../foundation/publishing/artifact/store.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../../foundation/filing-material/store.ts";
import { withSourceReadings } from "../../../foundation/filing-material/original.ts";
import { loadReportContinuity } from "./sec/continuity.ts";
import type { SecFiling } from "./sec/sec.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { ValuationStore } from "../valuation/index.ts";
import {
    dateOnly, earlierHistoryMaterial, memoryPeriod, priorMemory, priorPeriods, readPriorJudgments,
    disclosureCutoff as historyCutoff, type FilingHistory, type HistoryMemoryRow
} from "./history.ts";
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
    const dated = env.ANALYSIS_REVIEW_ENABLED === "true"
        ? "julianday(generated_at)<julianday(?) AND julianday(research_as_of)<julianday(?) ORDER BY julianday(generated_at)"
        : "generated_at<? AND research_as_of<? ORDER BY generated_at";
    const ref = await env.DB!.prepare(`SELECT version_id FROM valuation_versions WHERE ticker=? AND report_status='ready' AND ${dated} DESC LIMIT 1`).bind(filing.ticker, cutoff, cutoff).first<{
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
const monthNames = "january february march april may june july august september october november december".split(" ");
const releaseEnd = /\b(?:quarters?|(?:three|six|nine|twelve|3|6|9|12) months|(?:13|14|52|53) weeks|(?:fiscal |full[- ])?year|half[- ]year)(?: and (?:fiscal )?(?:year|20\d{2},? which))? ended (?:on )?(?:([a-z]{3,9})\.? (\d{1,2}),? (20\d{2})|(20\d{2}-\d{2}-\d{2}))\b/gi;

/** Keep explicitly dated results only. Calendar overflow must never shift the report into another month. */
export function disclosedPeriodEnd(text:string,filedAt:string) {
    const day=filedAt.slice(0,10);
    if(!dateOnly(day))return undefined;
    const dates:string[]=[];
    for(const match of text.replace(/\s+/g," ").matchAll(releaseEnd)){
        let end=match[4];
        if(!end){
            const name=match[1]!.toLowerCase();
            const month=monthNames.findIndex(m=>m===name || m.slice(0,3)===name || (name==="sept" && m==="september"))+1;
            if(!month)continue;
            end=[match[3],String(month).padStart(2,"0"),match[2]!.padStart(2,"0")].join("-");
        }
        if(dateOnly(end) && end<=day && Date.parse(day)-Date.parse(end)<=120*86400000)dates.push(end);
    }
    return dates.sort().at(-1);
}

/** Date of the earnings period in the release itself. Its cover date is the disclosure event. */
export function earningsPeriod(snapshot: MaterialSnapshot) {
    const earningsDocs = new Set(snapshot.documents.filter(d => /^EX-99/i.test(d.type) || d.filename === snapshot.filing.primaryDocument).map(d => d.id));
    const text = snapshot.blocks.filter(b => earningsDocs.has(b.documentId) && b.kind === "paragraph").map(b => b.readingText ?? b.text ?? "").join("\n");
    return disclosedPeriodEnd(text, snapshot.filing.filedAt);
}

/** Large text in an older frozen filing can be recovered from the original document. */
export async function resolveEarningsPeriod(env: AnalysisEnv, snapshot: MaterialSnapshot): Promise<string | null> {
    const direct = earningsPeriod(snapshot);
    if (direct || !snapshot.blocks.some(b => b.kind === "paragraph" && b.text === null && !b.readingText)) return direct ?? null;
    return earningsPeriod(await withSourceReadings(env, snapshot)) ?? null;
}

const GUIDANCE_HEADING = /business outlook|financial outlook|guidance|we expect.*(?:revenue|income)|full.year outlook/i;
const GUIDANCE_QUERIES = ["business outlook", "financial outlook", "guidance", "full-year outlook", "we expect"];

async function collectGuidanceBlocks(env: AnalysisEnv, snap: MaterialSnapshot, requireCurrentDoc: boolean) {
    const material = await withSourceReadings(env, snap);
    const eligible = new Set(material.documents.filter(d => /^(?:EX-99|8-K|6-K)/i.test(d.type)).map(d => d.id));
    const candidates = material.blocks
        .filter(b => b.kind !== "code" && (!requireCurrentDoc || eligible.has(b.documentId)))
        .map(b => {
            const text = b.readingText ?? b.text ?? "";
            return { block: b, text, search: (b.title + " " + text).toLowerCase() };
        });
    const selected = new Set(candidates.filter(c => GUIDANCE_HEADING.test(c.search)));
    for (const query of GUIDANCE_QUERIES) {
        if (selected.size >= 14) break;
        const terms = query.split(" ");
        for (const candidate of candidates.filter(c => terms.every(term => c.search.includes(term))).slice(0, 6)) selected.add(candidate);
    }
    return [...selected].slice(0, 14).map(({ block, text }) => ({
        material: snap.ref, anchor: block.id, url: block.sourceUrl, text: text.slice(0, 1600),
    }));
}

export async function freezeFilingExpectations(env: AnalysisEnv, filing: SecFiling, current: MaterialSnapshot) {
    const enabled = env.ANALYSIS_REVIEW_ENABLED === "true";
    const asOf = enabled ? historyCutoff(filing) : disclosureCutoff(filing);
    const event = /^(?:8-K|6-K)/.test(current.filing.form);
    const releaseItems = filing.items?.trim() || current.filing.items?.trim();
    const unrelated = enabled && /^8-K/.test(current.filing.form) && releaseItems && !/(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(releaseItems);
    const subjectPeriod = unrelated ? null : event ? await resolveEarningsPeriod(env, current) : current.filing.reportDate;
    const periodEnd = dateOnly(subjectPeriod) && subjectPeriod <= filing.filingDate.slice(0,10) ? subjectPeriod : null;
    const warnings: string[] = [];
    const beforeCutoff = enabled ? "julianday(updated_at)<julianday(?)" : "updated_at<?";
    const [materials, reports, model, tags, memoryRows, threadRow, continuity] = await Promise.all([
        listFilingMaterials(env, filing.ticker), enabled
            ? readPriorJudgments(env, filing, periodEnd, asOf).catch(() => ({watch:null,judgments:[],warnings:["Prior published judgments unavailable."]}))
            : lastWatch(env, filing, asOf).then(watch => ({watch,judgments:[],warnings:[]})),
        priorModel(env, filing, asOf),
        env.DB!.prepare(`SELECT DISTINCT sector FROM sec_business_tags WHERE ticker=? AND status='verified' AND ${beforeCutoff} ORDER BY sector`).bind(filing.ticker, asOf).all<{
            sector: IndustryCategory;
        }>(),
        env.DB!.prepare(`SELECT ${enabled ? "memory_id AS memoryId, " : ""}topic_key AS topicKey, memory_type AS memoryType, statement, confidence,
            first_seen_period AS firstSeenPeriod, last_confirmed_period AS lastConfirmedPeriod,
            horizon, next_test AS nextTest, falsifier, due_period AS duePeriod, status
          FROM sec_memory_items
          WHERE ticker=? AND (status IN ('active','provisional') OR (status='stale' AND due_period IS NOT NULL))
            AND ${beforeCutoff}
          ORDER BY CASE WHEN status = 'stale' THEN 1 ELSE 0 END, CASE WHEN due_period IS NOT NULL THEN 0 ELSE 1 END, materiality_score DESC LIMIT 15`)
          .bind(filing.ticker, asOf).all<HistoryMemoryRow>().catch(() => ({results:[]})),
        env.DB!.prepare(`SELECT summary FROM sec_company_memory_threads WHERE ticker=? AND ${beforeCutoff} LIMIT 1`)
          .bind(filing.ticker, asOf).first<{ summary: string }>().catch(() => null),
        loadReportContinuity(env.DB!, filing).catch(() => null),
    ]);
    const prior = materials.filter((m): m is Ready => enabled ? earlierHistoryMaterial(m, filing) : earlierMaterial(m, filing))
        .sort((a,b) => b.filing.filedAt.localeCompare(a.filing.filedAt));
    const releases = new Map<string,string>();
    const basePeriods = enabled ? priorPeriods(prior, periodEnd, releases) : [];
    const periodic = enabled ? basePeriods[0]
        : prior.find(m => m.filing.form.replace("/A", "") === current.filing.form.replace("/A", "")) ?? prior.find(m => /^(10-Q|10-K|20-F|40-F)/.test(m.filing.form));
    const guidance: Array<{
        material: MaterialRef;
        anchor: string;
        url: string;
        text: string;
    }> = [];
    // The freshest completed earnings release with actual forward guidance. A later event-only 8-K cannot displace it.
    let oldest = basePeriods[3];
    for (const release of prior.filter(m => /^(?:8-K|6-K)(?:\/A)?$/.test(m.filing.form)).slice(0, 12)) {
        if (enabled) {
            if (!periodEnd) break;
            if (guidance.length && oldest && release.filing.filedAt < oldest.periodEnd) break;
            const items=release.filing.items?.trim();
            if (/^8-K/.test(release.filing.form) && items && !/(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(items)) continue;
        }
        try {
            const snap = await readMaterialSnapshot(env, release.ref);
            const reportedPeriod = await resolveEarningsPeriod(env, snap);
            if (!subjectPeriod || !reportedPeriod || reportedPeriod >= subjectPeriod) continue;
            if (enabled) {
                releases.set(release.ref.accession, reportedPeriod);
                oldest = priorPeriods(prior, periodEnd, releases)[3];
            }
            if (!guidance.length) guidance.push(...await collectGuidanceBlocks(env, snap, true));
            if (!enabled && guidance.length) break;
        } catch(error) {
            if (!enabled) throw error;
            warnings.push("Could not resolve prior release "+release.ref.accession);
        }
    }
    if (!guidance.length && periodic) {
        const snap = await readMaterialSnapshot(env, periodic.ref).catch(() => null);
        if (snap) {
            try { guidance.push(...(await collectGuidanceBlocks(env, snap, false)).slice(0, 6)); }
            catch (error) {
                if (!enabled) throw error;
                warnings.push("Prior guidance unavailable for "+periodic.ref.accession);
            }
        }
    }
    const industry = tags.results.filter(t => Object.hasOwn(INDUSTRY_CATEGORIES, t.sector) && playbooks[t.sector]).map(t => ({ category: t.sector, questions: playbooks[t.sector]! }));
    const items = memoryRows.results.filter(item=>{
        if (!enabled) return true;
        const end=memoryPeriod(item.lastConfirmedPeriod);
        return end && periodEnd && end<periodEnd;
    });
    const memory = {
        summary: threadRow?.summary && (!enabled || (periodEnd && items.length===memoryRows.results.length)) ? threadRow.summary.slice(0, 1500) : null,
        items,
        continuity: continuity ? { asOf: continuity.asOf, warnings: continuity.warnings, reports: continuity.reports
            .filter(r=>!enabled || (periodEnd && dateOnly(r.reportDate) && r.reportDate<periodEnd
                && Date.parse(r.generatedAt)<Date.parse(asOf)
                && (!dateOnly(r.generatedAt) || r.generatedAt < asOf.slice(0,10))))
            .map(r => ({ accessionNumber: r.accessionNumber, form: r.form, reportDate: r.reportDate, filingDate: r.filingDate, reason: r.reason, excerpt: r.text.slice(0, 2000) })) } : null,
    };
    let history: FilingHistory | undefined;
    if (enabled) {
        const periods = priorPeriods(prior, periodEnd, releases);
        if(!periodEnd) warnings.push("No reliable earnings period. No quarterly history inferred from the event date.");
        if(periods.length<4) warnings.push("Only "+periods.length+" distinct previous periods available. Do not fill missing quarters.");
        const judgments = [...reports.judgments, ...priorMemory(items, periodEnd)];
        if(!judgments.length) warnings.push("No prior published tests or dated hypotheses. Do not invent past judgments.");
        history={asOf,periodEnd,periods,materials:periods.map(p=>p.ref),judgments,warnings:[...warnings,...reports.warnings]};
    }
    return { asOf, guidance, watch:reports.watch, model, industry, memory, comparison: history?.materials[0] ?? periodic?.ref ?? null, ...(history ? { history } : {}) };
}
export type FilingExpectations = Awaited<ReturnType<typeof freezeFilingExpectations>>;
