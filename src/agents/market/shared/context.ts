import type { FrozenCompanyResearch, ResearchDependency } from "./contract.ts";
import { publicClaimUsable } from "./runtime.ts";
import { listPublicResearch, readPublicResearch, type PublicResearchEnv } from "./store.ts";

export async function freezeCompanyResearch(env: PublicResearchEnv, ticker: string, asOf: string): Promise<FrozenCompanyResearch> {
  if (!Number.isFinite(Date.parse(asOf))) throw new Error("Invalid company research as-of time");
  asOf = new Date(asOf).toISOString();
  const context: FrozenCompanyResearch = { ticker, asOf, frozenAt: new Date().toISOString(), mappingVersions: [], reports: [], gaps: [] };
  if (!env.DB) {
    context.gaps.push({ kind: "macro", industryId: null, reason: "storage_unavailable" }, { kind: "industry", industryId: null, reason: "uncovered" });
    return context;
  }
  const macro = await listPublicResearch(env, { type: "macro", asOf });
  if (!macro.reports.length) context.gaps.push({ kind: "macro", industryId: null, reason: "uncovered" });
  context.gaps.push({ kind: "industry", industryId: null, reason: "uncovered: no verified business exposure mapping" });
  for (const summary of macro.reports) {
    const read = await readPublicResearch(env, summary.reportId, { version: summary.version, asOf });
    if (!read.report || !read.report.claims.some(claim => publicClaimUsable(read.report!, claim.id))) {
      context.gaps.push({ kind: summary.type, industryId: summary.scope.industryId, reason: read.report?.freshnessStatus ?? read.reason ?? "unavailable" });
      continue;
    }
    if (read.report.freshnessStatus === "review_required") {
      context.gaps.push({ kind: read.report.type, industryId: read.report.scope.industryId, reason: "Some public claims require review; only claimStates.valid may be adopted" });
    }
    context.reports.push({ report: read.report, exposures: [], applicability: "requires_company_review" });
  }
  return context;
}

/** Record only the claims actually adopted; a mere background read creates no quantitative dependency. */
export type CompanyDependencyInput = { ticker: string; resultId: string; dependencies: ResearchDependency[]; mappingVersions: string[] };

export async function companyResearchDependencyStatements(env: PublicResearchEnv, input: CompanyDependencyInput): Promise<D1PreparedStatement[]> {
  if (!env.DB) throw new Error("Public research storage unavailable");
  const statements: D1PreparedStatement[] = [];
  for (const dependency of input.dependencies) {
    const read = await readPublicResearch(env, dependency.reportId, { version: dependency.version });
    if (!read.report || !publicClaimUsable(read.report, dependency.claimId)) throw new Error("Cannot adopt unavailable public claim");
    const invalid = await env.DB.prepare("SELECT 1 revoked FROM public_research_claim_invalidations WHERE report_id=? AND version=? AND claim_id=?").bind(dependency.reportId, dependency.version, dependency.claimId).first();
    if (invalid) throw new Error("Public claim changed or was revoked after task began; review required");
    statements.push(env.DB.prepare("INSERT OR IGNORE INTO public_research_dependencies(owner_id,owner_version,source_report_id,source_version,claim_id,ticker) VALUES(?,?,?,?,?,?)")
      .bind(`company:${input.ticker}`, input.resultId, dependency.reportId, dependency.version, dependency.claimId, input.ticker));
  }
  statements.push(env.DB.prepare("INSERT INTO company_research_contexts(result_id,ticker,mapping_versions,created_at) VALUES(?,?,?,?) ON CONFLICT(result_id) DO NOTHING").bind(input.resultId, input.ticker, JSON.stringify(input.mappingVersions), new Date().toISOString()));
  return statements;
}

export async function companyResearchDependencyStatus(env: PublicResearchEnv, resultId: string) {
  if (!env.DB) return { status: "unavailable" as const, dependencies: [] };
  const rows = await env.DB.prepare("SELECT source_report_id reportId,source_version version,claim_id claimId,status FROM public_research_dependencies WHERE owner_version=?").bind(resultId).all<ResearchDependency & { status: string }>();
  for (const row of rows.results) {
    if (row.status !== "valid") continue;
    const source = await readPublicResearch(env, row.reportId, { version: row.version });
    const invalid = await env.DB.prepare("SELECT 1 FROM public_research_claim_invalidations WHERE report_id=? AND version=? AND claim_id=?").bind(row.reportId, row.version, row.claimId).first();
    if (invalid || !source.report || !publicClaimUsable(source.report, row.claimId)) row.status = "review_required";
  }
  return { status: rows.results.some(row => row.status !== "valid") ? "review_required" as const : "valid" as const, dependencies: rows.results };
}
