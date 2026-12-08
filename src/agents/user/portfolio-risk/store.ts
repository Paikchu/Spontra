import type { PortfolioAiDiagnosis, PortfolioDiagnosisSummary } from "./contract.ts";

export const OWNER_PORTFOLIO_KEY = "owner";

type DiagnosisRow = {
  diagnosis_id: string;
  as_of: string;
  model: string;
  risk_rating: PortfolioAiDiagnosis["riskRating"];
  headline: string;
  payload_json: string;
  created_at: string;
};

export async function savePortfolioDiagnosis(
  db: D1Database,
  diagnosis: PortfolioAiDiagnosis,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO portfolio_diagnoses (
         diagnosis_id, portfolio_key, as_of, model, provider, risk_rating, headline, payload_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      diagnosis.diagnosisId,
      portfolioKey,
      diagnosis.asOf,
      diagnosis.model,
      diagnosis.provider,
      diagnosis.riskRating,
      diagnosis.headline,
      JSON.stringify(diagnosis),
      diagnosis.createdAt,
    )
    .run();
}

export async function readLatestPortfolioDiagnosis(
  db: D1Database,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioAiDiagnosis | null> {
  const row = await db
    .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? ORDER BY created_at DESC LIMIT 1")
    .bind(portfolioKey)
    .first<{ payload_json: string }>()
    .catch(() => null);
  if (!row?.payload_json) return null;
  try {
    return JSON.parse(row.payload_json) as PortfolioAiDiagnosis;
  } catch {
    return null;
  }
}

export async function readPortfolioDiagnosisById(
  db: D1Database,
  diagnosisId: string,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioAiDiagnosis | null> {
  const row = await db
    .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? AND diagnosis_id = ?")
    .bind(portfolioKey, diagnosisId)
    .first<{ payload_json: string }>()
    .catch(() => null);
  if (!row?.payload_json) return null;
  try {
    return JSON.parse(row.payload_json) as PortfolioAiDiagnosis;
  } catch {
    return null;
  }
}

export async function listPortfolioDiagnosisHistory(
  db: D1Database,
  limit = 10,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioDiagnosisSummary[]> {
  const res = await db
    .prepare(
      `SELECT diagnosis_id, as_of, model, risk_rating, headline, created_at
       FROM portfolio_diagnoses
       WHERE portfolio_key = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(portfolioKey, limit)
    .all<DiagnosisRow>()
    .catch(() => ({ results: [] as DiagnosisRow[] }));

  return res.results.map((row) => ({
    diagnosisId: row.diagnosis_id,
    asOf: row.as_of,
    riskRating: row.risk_rating,
    headline: row.headline,
    model: row.model,
    createdAt: row.created_at,
  }));
}
