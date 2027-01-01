import { sha256 } from "../../../../lib/sha256.ts";
import { calculate } from "./calculator.ts";
import { cases, checkLabels, draftHash, proposalSchema, type ReviewedModel } from "./model.ts";
import { renderValuation } from "./report.ts";

type Identity = { ticker: string; subjectKey: string; dataAsOf: string; body: string };

// Only the host may create this object. Neither a Markdown draft nor a model
// file written by the author is sufficient to move the publication pointer.
export async function isReviewedModel(
  model: ReviewedModel | undefined,
  id: Identity,
  mode: "publish" | "read" = "publish",
) {
  if (!model) return false;
  try {
    const { review, schemaVersion, ...draft } = model;
    if (schemaVersion !== "valuation.v1") return false;
    const { basis, proposal, scenarios } = draft;
    if (
      basis.ticker !== id.ticker ||
      basis.asOf !== id.dataAsOf ||
      id.subjectKey !== "valuation:" + id.ticker ||
      proposal.ticker !== id.ticker ||
      basis.currency !== proposal.currency ||
      basis.periodEnd !== proposal.periodEnd ||
      !proposalSchema.safeParse(proposal).success ||
      !review ||
      review.digest !== (await draftHash(draft)) ||
      !Number.isFinite(Date.parse(review.reviewedAt)) ||
      review.round < 1 ||
      review.checks.length !== checkLabels.length ||
      !checkLabels.every((k) =>
        review.checks.some((c) => c.key === k && c.pass === true && c.reason.trim().length >= 4),
      )
    )
      return false;
    // Archived prose and numbers were bound to this digest at publication.
    // Re-rendering an old version with a newer template would break valid histories.
    if (mode === "read") return true;
    for (const name of cases) {
      const s = scenarios[name];
      if (JSON.stringify(s.value) !== JSON.stringify(calculate(s.input, proposal.selection.primary))) return false;
      const cross = proposal.selection.crossCheck;
      if (cross ? JSON.stringify(s.check) !== JSON.stringify(calculate(s.input, cross)) : s.check !== undefined)
        return false;
    }
    return renderValuation(model) === id.body;
  } catch {
    return false;
  }
}

export async function encodeModel(model: ReviewedModel, publicationId: string, reportSha256: string) {
  return JSON.stringify({ publicationId, reportSha256, model });
}

export async function decodeModel(json: string, publicationId: string, reportSha256: string, id: Identity) {
  const artifact = JSON.parse(json);
  if (
    artifact.publicationId !== publicationId ||
    artifact.reportSha256 !== reportSha256 ||
    (await sha256(id.body)) !== reportSha256 ||
    !(await isReviewedModel(artifact.model, id, "read"))
  )
    return null;
  return artifact.model as ReviewedModel;
}

export function lineageInsert(
  db: D1Database,
  model: ReviewedModel,
  publicationId: string,
  runId: string,
  guarded = false,
) {
  const b = model.basis;
  return db
    .prepare(
      guarded
        ? `INSERT INTO research_valuation_versions
    (publication_id,run_id,ticker,previous_id,business_id,earnings_id,financial_version,review_on,review_digest)
    SELECT ?,?,?,?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM research_publications WHERE publication_id = ?)`
        : `INSERT INTO research_valuation_versions
    (publication_id,run_id,ticker,previous_id,business_id,earnings_id,financial_version,review_on,review_digest)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      publicationId,
      runId,
      b.ticker,
      model.attribution?.previousId ?? null,
      b.business.publicationId,
      b.earnings?.publicationId ?? null,
      b.financialVersion,
      model.proposal.reviewAt,
      model.review.digest,
      ...(guarded ? [publicationId] : []),
    );
}
