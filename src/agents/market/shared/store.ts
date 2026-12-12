import type { PublicResearchDraft, PublicReportVersion, PublicReportSummary, PublicResearchList, PublicResearchRead, ResearchReview, ResearchFreshness } from "./contract.ts";
import { publicResearchDraftSchema } from "./schema.ts";
import { validatePublicResearch, researchFreshness, publicClaimUsable } from "./runtime.ts";
import { sha256 } from "../../../lib/sha256.ts";

export type PublicResearchEnv = { DB?: D1Database; SEC_FILINGS: { get(key: string, options?: { range?: { offset: number; length: number } }): Promise<{ text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> } | null>; put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown> } };
type VersionRow = { report_id: string; version: string; r2_key: string; state: string; as_of: string; generated_at: string; published_at: string | null; supersedes: string | null; review_json: string | null; summary_json: string; freshness?: ResearchFreshness };
const database = (env: PublicResearchEnv) => { if (!env.DB) throw new Error("Public research storage unavailable"); return env.DB; };
const stable = (value: unknown): string => JSON.stringify(value, (_key, val) => val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a],[b]) => a.localeCompare(b))) : val);
const escape = (s: string) => s.replace(/[\\`*_[\]<>]/g, "\\$&");
/** The agent chooses sections and writes claims; the harness binds citations/observations from that same data. */
export function renderPublicResearch(report: PublicResearchDraft): string {
  const zh = report.language === "zh-CN";
  const claims = new Map(report.claims.map(claim => [claim.id, claim]));
  const observations = new Map(report.observations.map(observation => [observation.id, observation]));
  const sources = new Map(report.sources.map(source => [source.id, source]));
  // The reader owns the report header, change list and missing-input state once.
  const out: string[] = [];
  for (const section of report.sections) {
    out.push("", `## ${section.title}`);
    for (const id of section.claimIds) {
      const claim = claims.get(id)!;
      out.push("", `### ${claim.title}`, "", `${zh ? ({ fact: "事实", inference: "推断", scenario: "情景" } as const)[claim.kind] : claim.kind}: ${claim.statement}`);
      for (const obsId of claim.observationIds) { const obs = observations.get(obsId)!; out.push("", `- ${escape(obs.label)}: ${obs.value === null ? (obs.missingReason ?? obs.status) : `${obs.value} ${escape(obs.unit)}`} (${obs.period.start}–${obs.period.end}; ${escape(obs.definition)})`); }
      if (claim.assumptions.length) out.push("", `**${zh ? "假设" : "Assumptions"}**`, ...claim.assumptions.map(a => `- ${a}`));
      out.push("", `**${zh ? "传导" : "Transmission"}**`, ...claim.impactChannels.map(a => `- ${a}`), "", `**${zh ? "反证与不确定性" : "Counter-evidence and uncertainty"}**`, ...claim.counterEvidence.map(a => `- ${a}`), "", `**${zh ? "验证节点" : "Verification"}**: ${claim.verification}`, "", claim.sourceIds.map(sourceId => { const source = sources.get(sourceId)!; return `[${escape(source.title)} · ${escape(source.locator)}](${source.uri})`; }).join(" · "));
    }
  }
  out.push("", `## ${zh ? "情景条件" : "Scenario conditions"}`);
  for (const scenario of report.scenarios) out.push("", `### ${zh ? ({downside:"下行情景",base:"基准情景",upside:"上行情景"} as const)[scenario.name] : scenario.name}`, ...scenario.assumptions.map(a => `- ${a}`));
  return out.join("\n");
}

export async function savePublicResearchDraft(env: PublicResearchEnv, input: PublicResearchDraft): Promise<{ version: string }> {
  const draft = publicResearchDraftSchema.parse(input);
  const db = database(env), version = await sha256(stable(draft));
  const identity=await db.prepare("SELECT report_type,industry_id FROM public_research_reports WHERE report_id=?").bind(draft.reportId).first<{report_type:string;industry_id:string|null}>();
  if(identity && (identity.report_type!==draft.type || identity.industry_id!==draft.scope.industryId))throw new Error("Report identity cannot switch type or industry; use a new report ID");
  for (const source of draft.sources) if (await sha256(source.excerpt) !== source.contentHash) throw new Error(`Source snapshot hash mismatch: ${source.id}`);
  const key = `public-research/${draft.reportId}/${version}.json`;
  // Content-addressed immutable object first. A failed index write can only leave an unreferenced complete body.
  await env.SEC_FILINGS.put(key, JSON.stringify(draft), { httpMetadata: { contentType: "application/json" } });
  const summary = { reportId: draft.reportId, version, type: draft.type, title: draft.title, language: draft.language, scope: draft.scope, asOf: draft.asOf, publishedAt: "", freshnessStatus: "unavailable", coverage: draft.coverage, summary: draft.summary, changes: draft.changes };
  await db.batch([
    db.prepare("INSERT INTO public_research_reports(report_id,report_type,industry_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(report_id) DO NOTHING").bind(draft.reportId,draft.type,draft.scope.industryId,draft.generatedAt),
    db.prepare("INSERT INTO public_research_versions(report_id,version,input_fingerprint,r2_key,state,as_of,generated_at,valid_until,summary_json) VALUES(?,?,?,?,'draft',?,?,?,?) ON CONFLICT(report_id,version) DO NOTHING").bind(draft.reportId,version,draft.inputFingerprint,key,draft.asOf,draft.generatedAt,draft.validUntil,JSON.stringify(summary)),
    ...draft.claims.map(claim=>db.prepare("INSERT OR IGNORE INTO public_research_claims(report_id,version,claim_id) VALUES(?,?,?)").bind(draft.reportId,version,claim.id)),
  ]);
  return { version };
}

export async function readPublicResearchDraft(env: PublicResearchEnv, reportId: string, version: string): Promise<PublicResearchDraft | null> {
  const row = await database(env).prepare("SELECT r2_key FROM public_research_versions WHERE report_id=? AND version=?").bind(reportId,version).first<{r2_key:string}>();
  const body = row ? await env.SEC_FILINGS.get(row.r2_key) : null;
  if (!body) return null;
  const draft = publicResearchDraftSchema.parse(JSON.parse(await body.text()));
  if (await sha256(stable(draft)) !== version) throw new Error("Public research body integrity mismatch");
  return draft;
}
export async function reviewPublicResearch(env: PublicResearchEnv, reportId: string, version: string, review: ResearchReview, now = new Date().toISOString()): Promise<void> {
  const draft = await readPublicResearchDraft(env,reportId,version);
  if (!draft) throw new Error("Public research draft body missing");
  review={...review,mode:review.mode??"human"};
  if(review.mode==="automatic"&&draft.type!=="macro")throw new Error("Automatic review is permitted only for macro reports");
  if(review.conclusion==='rejected'){
    if(!review.reviewer.trim() || review.reviewer===draft.authorRunId || review.authorRunId!==draft.authorRunId || !review.notes.trim())throw new Error("Independent rejection record required");
    await database(env).prepare("UPDATE public_research_versions SET state='failed',review_json=?,error=? WHERE report_id=? AND version=? AND state IN ('draft','reviewing','reviewed')").bind(JSON.stringify(review),review.notes,reportId,version).run();
    return;
  }
  validatePublicResearch(draft,review,now);
  await database(env).prepare("UPDATE public_research_versions SET state='reviewed' ,review_json=? WHERE report_id=? AND version=? AND state IN ('draft','reviewing','reviewed')").bind(JSON.stringify(review),reportId,version).run();
}
export async function publishPublicResearch(env: PublicResearchEnv, reportId: string, version: string, expectedCurrentVersion: string | null, now = new Date().toISOString(), options?: { skipDownstreamInvalidation?: boolean; invalidateClaimIds?: string[] }): Promise<PublicReportVersion> {
  const db=database(env), row=await db.prepare("SELECT * FROM public_research_versions WHERE report_id=? AND version=?").bind(reportId,version).first<VersionRow>();
  if (!row || !row.review_json || !["reviewed","published"].includes(row.state)) throw new Error("Independent review required before publication");
  const draft=await readPublicResearchDraft(env,reportId,version);
  if (!draft) throw new Error("Publication body missing");
  const review=JSON.parse(row.review_json) as ResearchReview;
  validatePublicResearch(draft,review,now);
  for (const dependency of draft.dependencies) {
    const source=await readPublicResearch(env,dependency.reportId,{version:dependency.version,asOf:draft.asOf});
    if (!source.report || source.status!=="available" || !publicClaimUsable(source.report,dependency.claimId)) throw new Error("Unavailable or invalid public research dependency");
    if(await db.prepare("SELECT 1 FROM public_research_claim_invalidations WHERE report_id=? AND version=? AND claim_id=?").bind(dependency.reportId,dependency.version,dependency.claimId).first())throw new Error("Dependency changed after research began");
    const allowedEdge = source.report.type === "macro" && draft.type === "industry";
    if (!allowedEdge) throw new Error("Public dependency must flow macro → industry");
  }
  const previous=expectedCurrentVersion ? await readPublicResearchDraft(env,reportId,expectedCurrentVersion) : null;
  const rawChanged=previous ? changedPublicClaims(previous,draft) : [];
  const changed=options?.skipDownstreamInvalidation
    ? []
    : options?.invalidateClaimIds?.length
      ? rawChanged.filter(c=>options.invalidateClaimIds!.includes(c))
      : rawChanged;
  const statements = [
    db.prepare("UPDATE public_research_reports SET current_version=?,freshness='valid',updated_at=? WHERE report_id=? AND current_version IS ?").bind(version,now,reportId,expectedCurrentVersion),
    db.prepare("UPDATE public_research_versions SET state='published',published_at=COALESCE(published_at,?),supersedes=COALESCE(supersedes,?) WHERE report_id=? AND version=? AND EXISTS(SELECT 1 FROM public_research_reports WHERE report_id=? AND current_version=?)").bind(now,expectedCurrentVersion,reportId,version,reportId,version),
    ...invalidationStatements(db,reportId,expectedCurrentVersion??"",changed,version),
    ...draft.dependencies.flatMap(dep=>dep.ownerClaimIds.map(ownerClaimId=>db.prepare("INSERT OR IGNORE INTO public_research_dependencies(owner_id,owner_version,source_report_id,source_version,claim_id,owner_claim_id) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM public_research_reports WHERE report_id=? AND current_version=?)").bind(reportId,version,dep.reportId,dep.version,dep.claimId,ownerClaimId,reportId,version))),
  ];
  const result=await db.batch(statements);
  if (!result[0].meta.changes) {
    const current=await db.prepare("SELECT current_version FROM public_research_reports WHERE report_id=?").bind(reportId).first<{current_version:string}>();
    if(current?.current_version!==version) throw new Error("Publication conflict: current version changed; review and retry explicitly");
  }
  const read=await readPublicResearch(env,reportId,{version});
  if(!read.report) throw new Error("Published report unreadable");
  return read.report;
}

async function materializePublished(env: PublicResearchEnv, row: VersionRow, now: string): Promise<PublicReportVersion | null> {
  const draft=await readPublicResearchDraft(env,row.report_id,row.version);
  if(!draft || !row.published_at || !row.review_json) return null;
  const invalid=await database(env).prepare("SELECT claim_id FROM public_research_claim_invalidations WHERE report_id=? AND version=?").bind(row.report_id,row.version).all<{claim_id:string}>();
  const invalidIds=new Set(invalid.results.map(item=>item.claim_id));
  const report: PublicReportVersion={...draft,version:row.version,publishedAt:row.published_at,supersedes:row.supersedes,freshnessStatus:row.state==='withdrawn'?'unavailable':row.freshness??'valid',review:{mode:"human",...JSON.parse(row.review_json)} as ResearchReview,claimStates:Object.fromEntries(draft.claims.map(claim=>[claim.id,invalidIds.has(claim.id)?"review_required":"valid"])),bodyMarkdown:renderPublicResearch(draft)};
  for(const dependency of draft.dependencies){
    const upstream=await readPublicResearch(env,dependency.reportId,{version:dependency.version,asOf:now});
    if(!upstream.report||!publicClaimUsable(upstream.report,dependency.claimId))for(const ownerClaimId of dependency.ownerClaimIds)report.claimStates[ownerClaimId]="review_required";
  }
  report.freshnessStatus=researchFreshness(report,now);
  if(Object.values(report.claimStates).some(state=>state!=="valid") && ["valid","updating"].includes(report.freshnessStatus))report.freshnessStatus="review_required";
  if(["stale","unavailable"].includes(report.freshnessStatus))report.claimStates=Object.fromEntries(draft.claims.map(claim=>[claim.id,"unavailable"]));
  return report;
}
export async function readPublicResearch(env: PublicResearchEnv, reportId: string, options: {version?:string;asOf?:string}={}): Promise<PublicResearchRead> {
  if(!env.DB) return {status:"unavailable",report:null,history:[],reason:"storage_unavailable"};
  const reportMeta = await env.DB.prepare("SELECT report_type FROM public_research_reports WHERE report_id=?").bind(reportId).first<{report_type:string}>();
  if (reportMeta && reportMeta.report_type !== "macro" && reportMeta.report_type !== "industry") {
    return { status: "unavailable", report: null, history: [], reason: "retired" };
  }
  const now=options.asOf ? new Date(options.asOf).toISOString() : new Date().toISOString();
  const rows=await env.DB.prepare("SELECT v.*,CASE WHEN r.current_version=v.version THEN r.freshness ELSE 'valid' END freshness FROM public_research_versions v JOIN public_research_reports r ON r.report_id=v.report_id WHERE v.report_id=? AND v.published_at IS NOT NULL AND v.published_at<=? ORDER BY v.published_at DESC,(v.version=r.current_version) DESC,v.rowid DESC").bind(reportId,now).all<VersionRow>();
  const history:PublicReportSummary[]=rows.results.map(row=>({...JSON.parse(row.summary_json),publishedAt:row.published_at,freshnessStatus:row.state==='withdrawn'?'unavailable':row.freshness??'valid'}));
  let row:VersionRow|undefined;
  if(options.version) row=rows.results.find(row=>row.version===options.version);
  else if(options.asOf) row=rows.results.find(row=>row.state!=='withdrawn');
  else { const current=await env.DB.prepare("SELECT current_version FROM public_research_reports WHERE report_id=?").bind(reportId).first<{current_version:string|null}>(); row=rows.results.find(row=>row.version===current?.current_version); }
  if(!row) return {status:"unavailable",report:null,history,reason:"not_published"};
  if(row.state==='withdrawn') return {status:"withdrawn",report:null,history,reason:"withdrawn"};
  const report=await materializePublished(env,row,now);
  return report?{status:"available",report,history}:{status:"unavailable",report:null,history,reason:"body_missing"};
}
export async function listPublicResearch(env: PublicResearchEnv, options: { type?: "macro" | "industry"; industryId?: string; asOf?: string; allVersions?: boolean } = {}): Promise<PublicResearchList> {
  if (!env.DB) return { status: "unavailable", reports: [], reason: "storage_unavailable" };
  const now = new Date(options.asOf ?? Date.now()).toISOString();
  const includeAllVersions = Boolean(options.allVersions || options.asOf);
  const { results } = await env.DB.prepare(`
    WITH candidates AS (
      SELECT v.report_id, v.version, v.published_at, v.valid_until, v.summary_json, v.state, r.updated_at,
        CASE WHEN r.current_version = v.version THEN r.freshness ELSE 'valid' END AS freshness,
        row_number() OVER (PARTITION BY v.report_id
          ORDER BY v.published_at DESC, (v.version = r.current_version) DESC, v.rowid DESC) AS position
      FROM public_research_reports r JOIN public_research_versions v USING (report_id)
      WHERE r.report_type IN ('macro', 'industry')
        AND (? IS NULL OR r.report_type = ?)
        AND (? IS NULL OR r.industry_id = ?)
        AND v.published_at <= ? AND v.review_json IS NOT NULL
        AND ((? = 0 AND v.version = r.current_version) OR (? = 1 AND v.state <> 'withdrawn'))
    )
    SELECT p.summary_json, p.published_at, p.valid_until,
      CASE WHEN p.state = 'withdrawn' THEN 'unavailable' ELSE p.freshness END AS freshness,
      (EXISTS (
        SELECT 1 FROM public_research_claim_invalidations i
        WHERE i.report_id = p.report_id AND i.version = p.version
      ) OR EXISTS (
        SELECT 1 FROM public_research_dependencies d
        LEFT JOIN public_research_reports r ON r.report_id = d.source_report_id
        LEFT JOIN public_research_versions v ON v.report_id = d.source_report_id AND v.version = d.source_version
        LEFT JOIN public_research_claims c ON c.report_id = d.source_report_id AND c.version = d.source_version AND c.claim_id = d.claim_id
        LEFT JOIN public_research_claim_invalidations i ON i.report_id = c.report_id AND i.version = c.version AND i.claim_id = c.claim_id
        WHERE d.owner_id = p.report_id AND d.owner_version = p.version
          AND (v.published_at IS NULL OR v.published_at > ? OR v.review_json IS NULL OR v.state = 'withdrawn'
            OR c.claim_id IS NULL OR i.claim_id IS NOT NULL
            OR (v.version = r.current_version AND r.freshness IN ('stale', 'unavailable'))
            OR (julianday(v.valid_until) <= julianday(?) AND NOT (v.version IS r.current_version AND r.freshness IN ('updating', 'review_required'))))
      )) AS needs_review
    FROM candidates p WHERE (? = 1 OR p.position = 1) ORDER BY ${options.allVersions ? "p.published_at DESC, p.report_id" : "p.updated_at DESC, p.report_id"}
  `).bind(options.type ?? null, options.type ?? null,
    options.industryId ?? null, options.industryId ?? null,
    now, Number(includeAllVersions), Number(includeAllVersions), now, now, Number(Boolean(options.allVersions)))
    .all<{ summary_json: string; published_at: string; valid_until: string; freshness: ResearchFreshness; needs_review: number }>();
  const reports = results.map(row => {
    const freshness = researchFreshness({ validUntil: row.valid_until, freshnessStatus: row.freshness }, now);
    const freshnessStatus = row.needs_review && (freshness === "valid" || freshness === "updating") ? "review_required" : freshness;
    return { ...JSON.parse(row.summary_json) as PublicReportSummary, publishedAt: row.published_at, freshnessStatus };
  });
  return { status: "ready", reports };
}
export async function withdrawPublicResearch(env:PublicResearchEnv,reportId:string,version:string,reason:string):Promise<void>{
  if(!reason.trim())throw new Error("Withdrawal reason required");
  const body=await readPublicResearchDraft(env,reportId,version);
  const db=database(env);
  const reportMeta=body?{report_type:body.type}:await db.prepare("SELECT report_type FROM public_research_reports WHERE report_id=?").bind(reportId).first<{report_type:string}>();
  const clearSnapshot=reportMeta?.report_type==="macro"
    ? [db.prepare("UPDATE macro_snapshots SET stage_report_id=NULL,stage_version=NULL,stage_r2_key=NULL WHERE stage_report_id=? AND stage_version=?").bind(reportId,version)]
    : [];
  await db.batch([
    ...invalidationStatements(db,reportId,version,body?.claims.map(claim=>claim.id)??[]),
    db.prepare("UPDATE public_research_versions SET state='withdrawn',error=? WHERE report_id=? AND version=?").bind(reason,reportId,version),
    db.prepare("UPDATE public_research_reports SET freshness='unavailable',updated_at=? WHERE report_id=? AND current_version=?").bind(new Date().toISOString(),reportId,version),
    db.prepare("UPDATE public_research_dependencies SET status='review_required' WHERE source_report_id=? AND source_version=?").bind(reportId,version),
    db.prepare("UPDATE public_research_reports SET freshness='review_required' WHERE report_id IN (SELECT owner_id FROM public_research_dependencies WHERE source_report_id=? AND source_version=?)").bind(reportId,version),
    ...clearSnapshot,
  ]);
}
/** Rollback only to a complete reviewed publication. Withdrawal remains visible in immutable history. */
export async function restorePublicResearch(env:PublicResearchEnv,reportId:string,version:string):Promise<void>{
  const read=await readPublicResearch(env,reportId,{version});if(!read.report || read.status!=='available')throw new Error("Rollback target is not a complete published version");
  for(const dependency of read.report.dependencies){const source=await readPublicResearch(env,dependency.reportId,{version:dependency.version});if(!source.report||!publicClaimUsable(source.report,dependency.claimId))throw new Error("Rollback dependency unavailable; retain review-required state");}
  await database(env).prepare("UPDATE public_research_reports SET current_version=?,freshness=?,updated_at=? WHERE report_id=?").bind(version,researchFreshness(read.report,new Date().toISOString()),new Date().toISOString(),reportId).run();
}

/** Material changes invalidate only adopted claims; presentation-only changes leave downstream work reusable. */
export function changedPublicClaims(previous:PublicResearchDraft,next:PublicResearchDraft):string[]{
  const normalize=(value:unknown):unknown=>typeof value==='string'?value.replace(/\s+/g,' ').trim().replace(/[，。；！？,;!?]/g,'').replace(/\.$/,''):Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,normalize(item)])):value;
  const signature=(report:PublicResearchDraft,claim:PublicResearchDraft['claims'][number])=>stable(normalize({claim,observations:report.observations.filter(observation=>claim.observationIds.includes(observation.id)),sources:report.sources.filter(source=>claim.sourceIds.includes(source.id)).map(({id,canonicalId,revision,excerpt,contentHash,availableAt,observationPeriod})=>({id,canonicalId,revision,excerpt,contentHash,availableAt,observationPeriod}))}));
  return previous.claims.filter(claim=>{const current=next.claims.find(item=>item.id===claim.id);return !current||signature(previous,claim)!==signature(next,current);}).map(claim=>claim.id);
}
export async function affectedPublicResearchCompanies(db:D1Database,reportId:string,version:string,claimIds:string[]):Promise<string[]>{
  const seed = claimIds.length
    ? `SELECT owner_id,owner_version,owner_claim_id FROM public_research_dependencies WHERE source_report_id=? AND source_version=? AND claim_id IN (${claimIds.map(()=>'?').join(',')})`
    : `SELECT owner_id,owner_version,owner_claim_id FROM public_research_dependencies WHERE source_report_id=? AND source_version=?`;
  const cte=`WITH RECURSIVE affected(owner_id,owner_version,owner_claim_id) AS (
    ${seed}
    UNION SELECT d.owner_id,d.owner_version,d.owner_claim_id FROM public_research_dependencies d JOIN affected a ON d.source_report_id=a.owner_id AND d.source_version=a.owner_version AND (a.owner_claim_id='*' OR d.claim_id=a.owner_claim_id)
  )`;
  const values=claimIds.length ? [reportId,version,...claimIds] : [reportId,version];
  const affected=await db.prepare(`${cte} SELECT DISTINCT d.ticker FROM public_research_dependencies d JOIN affected a ON d.owner_id=a.owner_id AND d.owner_version=a.owner_version WHERE d.ticker IS NOT NULL ORDER BY d.ticker`).bind(...values).all<{ticker:string}>();
  return affected.results.map(row=>row.ticker);
}

function invalidationStatements(db:D1Database,reportId:string,version:string,claimIds:string[],onlyIfCurrent?:string):D1PreparedStatement[]{
  if(!claimIds.length)return [];
  const placeholders=claimIds.map(()=>'?').join(',');
  const cte=`WITH RECURSIVE affected(owner_id,owner_version,owner_claim_id) AS (
    SELECT owner_id,owner_version,owner_claim_id FROM public_research_dependencies WHERE source_report_id=? AND source_version=? AND claim_id IN (${placeholders})
    ${onlyIfCurrent ? 'AND EXISTS(SELECT 1 FROM public_research_reports WHERE report_id=? AND current_version=?)' : ''}
    UNION SELECT d.owner_id,d.owner_version,d.owner_claim_id FROM public_research_dependencies d JOIN affected a ON d.source_report_id=a.owner_id AND d.source_version=a.owner_version AND (a.owner_claim_id='*' OR d.claim_id=a.owner_claim_id)
  )`;
  const values=[reportId,version,...claimIds,...(onlyIfCurrent?[reportId,onlyIfCurrent]:[])];
  return [
    ...claimIds.map(claimId=>db.prepare(`INSERT OR IGNORE INTO public_research_claim_invalidations(report_id,version,claim_id) SELECT ?,?,? ${onlyIfCurrent ? 'WHERE EXISTS(SELECT 1 FROM public_research_reports WHERE report_id=? AND current_version=?)' : ''}`).bind(reportId,version,claimId,...(onlyIfCurrent?[reportId,onlyIfCurrent]:[]))),
    db.prepare(`${cte} INSERT OR IGNORE INTO public_research_claim_invalidations(report_id,version,claim_id) SELECT c.report_id,c.version,c.claim_id FROM public_research_claims c JOIN affected a ON c.report_id=a.owner_id AND c.version=a.owner_version AND (a.owner_claim_id='*' OR c.claim_id=a.owner_claim_id)`).bind(...values),
    db.prepare(`${cte} UPDATE public_research_dependencies SET status='review_required' WHERE (owner_id,owner_version,owner_claim_id) IN (SELECT owner_id,owner_version,owner_claim_id FROM affected)`).bind(...values),
    db.prepare(`${cte} UPDATE public_research_reports SET freshness='review_required' WHERE (report_id,current_version) IN (SELECT owner_id,owner_version FROM affected)`).bind(...values)];
}
