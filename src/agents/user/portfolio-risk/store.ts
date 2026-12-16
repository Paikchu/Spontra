import {
  PORTFOLIO_CACHE_SCHEMA_VERSION,
  type PortfolioAiDiagnosis,
  type PortfolioCachedPayload,
  type PortfolioDiagnosisSummary,
} from "./contract.ts";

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

type PortfolioCacheRow = {
  portfolio_key: string;
  schema_version: string;
  payload_json: string;
  payload_hash: string;
  retrieved_at: string;
  synced_at: string;
  expires_at: string;
  accounts_count: number;
  positions_count: number;
  partial_failures_count: number;
  sync_in_progress_until: string | null;
  last_sync_attempt_at: string | null;
  last_sync_error: string | null;
  updated_at: string;
};

export type PortfolioCacheRecord = {
  portfolioKey: string;
  schemaVersion: string;
  payload: PortfolioCachedPayload;
  payloadHash: string;
  retrievedAt: string;
  syncedAt: string;
  expiresAt: string;
  accountsCount: number;
  positionsCount: number;
  partialFailuresCount: number;
  syncInProgressUntil: string | null;
  lastSyncAttemptAt: string | null;
  lastSyncError: string | null;
  updatedAt: string;
};

function parsePortfolioCacheRow(row: PortfolioCacheRow | null | undefined): PortfolioCacheRecord | null {
  if (!row || row.schema_version !== PORTFOLIO_CACHE_SCHEMA_VERSION || !row.payload_json) {
    return null;
  }
  try {
    const payload = JSON.parse(row.payload_json) as PortfolioCachedPayload;
    if (!payload || payload.schemaVersion !== PORTFOLIO_CACHE_SCHEMA_VERSION) {
      return null;
    }
    return {
      portfolioKey: row.portfolio_key,
      schemaVersion: row.schema_version,
      payload,
      payloadHash: row.payload_hash,
      retrievedAt: row.retrieved_at,
      syncedAt: row.synced_at,
      expiresAt: row.expires_at,
      accountsCount: Number(row.accounts_count ?? 0),
      positionsCount: Number(row.positions_count ?? 0),
      partialFailuresCount: Number(row.partial_failures_count ?? 0),
      syncInProgressUntil: row.sync_in_progress_until ?? null,
      lastSyncAttemptAt: row.last_sync_attempt_at ?? null,
      lastSyncError: row.last_sync_error ?? null,
      updatedAt: row.updated_at,
    };
  } catch {
    return null;
  }
}

function parseDiagnosisJson(payloadJson: string | undefined | null): PortfolioAiDiagnosis | null {
  if (!payloadJson) return null;
  try {
    return JSON.parse(payloadJson) as PortfolioAiDiagnosis;
  } catch {
    return null;
  }
}

function mapDiagnosisHistoryRows(rows: DiagnosisRow[]): PortfolioDiagnosisSummary[] {
  return rows.map((row) => ({
    diagnosisId: row.diagnosis_id,
    asOf: row.as_of,
    riskRating: row.risk_rating,
    headline: row.headline,
    model: row.model,
    createdAt: row.created_at,
  }));
}

export async function readPortfolioCache(
  db: D1Database,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioCacheRecord | null> {
  try {
    const row = await db
      .prepare(
        `SELECT portfolio_key, schema_version, payload_json, payload_hash, retrieved_at, synced_at, expires_at,
                accounts_count, positions_count, partial_failures_count, sync_in_progress_until,
                last_sync_attempt_at, last_sync_error, updated_at
         FROM portfolio_cache
         WHERE portfolio_key = ?`,
      )
      .bind(portfolioKey)
      .first<PortfolioCacheRow>();
    return parsePortfolioCacheRow(row);
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-cache-read-error", error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}

export async function tryClaimPortfolioSyncLease(
  db: D1Database,
  nowIso: string,
  leaseUntilIso: string,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<boolean> {
  try {
    const res = await db
      .prepare(
        `UPDATE portfolio_cache
         SET sync_in_progress_until = ?, last_sync_attempt_at = ?, updated_at = ?
         WHERE portfolio_key = ?
           AND (sync_in_progress_until IS NULL OR sync_in_progress_until <= ?)`,
      )
      .bind(leaseUntilIso, nowIso, nowIso, portfolioKey, nowIso)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-sync-lease-error", error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}

export async function savePortfolioCache(
  db: D1Database,
  input: {
    payload: PortfolioCachedPayload;
    payloadHash: string;
    syncedAt: string;
    expiresAt: string;
    portfolioKey?: string;
  },
): Promise<void> {
  const portfolioKey = input.portfolioKey ?? OWNER_PORTFOLIO_KEY;
  const accountsCount = input.payload.accounts.length;
  const positionsCount = input.payload.snapshot?.positions.length ?? 0;
  const partialFailuresCount = input.payload.partialFailures.length;
  try {
    await db
      .prepare(
        `INSERT INTO portfolio_cache (
           portfolio_key, schema_version, payload_json, payload_hash, retrieved_at, synced_at, expires_at,
           accounts_count, positions_count, partial_failures_count, sync_in_progress_until,
           last_sync_attempt_at, last_sync_error, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)
         ON CONFLICT(portfolio_key) DO UPDATE SET
           schema_version = excluded.schema_version,
           payload_json = excluded.payload_json,
           payload_hash = excluded.payload_hash,
           retrieved_at = excluded.retrieved_at,
           synced_at = excluded.synced_at,
           expires_at = excluded.expires_at,
           accounts_count = excluded.accounts_count,
           positions_count = excluded.positions_count,
           partial_failures_count = excluded.partial_failures_count,
           sync_in_progress_until = NULL,
           last_sync_attempt_at = excluded.last_sync_attempt_at,
           last_sync_error = NULL,
           updated_at = excluded.updated_at`,
      )
      .bind(
        portfolioKey,
        input.payload.schemaVersion,
        JSON.stringify(input.payload),
        input.payloadHash,
        input.payload.retrievedAt,
        input.syncedAt,
        input.expiresAt,
        accountsCount,
        positionsCount,
        partialFailuresCount,
        input.syncedAt,
        input.syncedAt,
      )
      .run();
  } catch (error) {
    console.error(JSON.stringify({
      event: "portfolio-cache-save-error",
      error: error instanceof Error ? error.message : String(error),
    }));
    throw error;
  }
}

export async function recordPortfolioSyncError(
  db: D1Database,
  errorMessage: string,
  nowIso: string,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE portfolio_cache
         SET sync_in_progress_until = NULL,
             last_sync_attempt_at = ?,
             last_sync_error = ?,
             updated_at = ?
         WHERE portfolio_key = ?`,
      )
      .bind(nowIso, errorMessage.slice(0, 240), nowIso, portfolioKey)
      .run();
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-sync-error-write-failed", error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}

export async function readPortfolioReadBundle(
  db: D1Database,
  options: {
    portfolioKey?: string;
    diagnosisId?: string;
    historyLimit?: number;
  } = {},
): Promise<{
  cache: PortfolioCacheRecord | null;
  diagnosis: PortfolioAiDiagnosis | null;
  diagnosisHistory: PortfolioDiagnosisSummary[];
}> {
  const portfolioKey = options.portfolioKey ?? OWNER_PORTFOLIO_KEY;
  const historyLimit = options.historyLimit ?? 10;
  const cacheStmt = db
    .prepare(
      `SELECT portfolio_key, schema_version, payload_json, payload_hash, retrieved_at, synced_at, expires_at,
              accounts_count, positions_count, partial_failures_count, sync_in_progress_until,
              last_sync_attempt_at, last_sync_error, updated_at
       FROM portfolio_cache
       WHERE portfolio_key = ?`,
    )
    .bind(portfolioKey);
  const latestDiagStmt = db
    .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? ORDER BY created_at DESC LIMIT 1")
    .bind(portfolioKey);
  const historyStmt = db
    .prepare(
      `SELECT diagnosis_id, as_of, model, risk_rating, headline, created_at
       FROM portfolio_diagnoses
       WHERE portfolio_key = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(portfolioKey, historyLimit);
  const selectedDiagStmt = options.diagnosisId
    ? db
        .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? AND diagnosis_id = ?")
        .bind(portfolioKey, options.diagnosisId)
    : null;

  try {
    const statements = selectedDiagStmt
      ? [cacheStmt, latestDiagStmt, historyStmt, selectedDiagStmt]
      : [cacheStmt, latestDiagStmt, historyStmt];
    const results = await db.batch(statements);
    const cacheRow = (results[0]?.results?.[0] ?? null) as PortfolioCacheRow | null;
    const latestRow = (results[1]?.results?.[0] ?? null) as { payload_json?: string } | null;
    const historyRows = (results[2]?.results ?? []) as DiagnosisRow[];
    const selectedRow = selectedDiagStmt
      ? ((results[3]?.results?.[0] ?? null) as { payload_json?: string } | null)
      : null;

    return {
      cache: parsePortfolioCacheRow(cacheRow),
      diagnosis: parseDiagnosisJson(selectedRow?.payload_json) ?? parseDiagnosisJson(latestRow?.payload_json),
      diagnosisHistory: mapDiagnosisHistoryRows(historyRows),
    };
  } catch {
    const [cache, latestDiag, selectedDiag, diagnosisHistory] = await Promise.all([
      readPortfolioCache(db, portfolioKey),
      readLatestPortfolioDiagnosis(db, portfolioKey),
      options.diagnosisId ? readPortfolioDiagnosisById(db, options.diagnosisId, portfolioKey) : Promise.resolve(null),
      listPortfolioDiagnosisHistory(db, historyLimit, portfolioKey),
    ]);
    return {
      cache,
      diagnosis: selectedDiag ?? latestDiag,
      diagnosisHistory,
    };
  }
}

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
  try {
    const row = await db
      .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? ORDER BY created_at DESC LIMIT 1")
      .bind(portfolioKey)
      .first<{ payload_json: string }>();
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as PortfolioAiDiagnosis;
    } catch {
      return null;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-diagnosis-read-error", error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}

export async function readPortfolioDiagnosisById(
  db: D1Database,
  diagnosisId: string,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioAiDiagnosis | null> {
  try {
    const row = await db
      .prepare("SELECT payload_json FROM portfolio_diagnoses WHERE portfolio_key = ? AND diagnosis_id = ?")
      .bind(portfolioKey, diagnosisId)
      .first<{ payload_json: string }>();
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(row.payload_json) as PortfolioAiDiagnosis;
    } catch {
      return null;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-diagnosis-read-error", diagnosisId, error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}

export async function listPortfolioDiagnosisHistory(
  db: D1Database,
  limit = 10,
  portfolioKey = OWNER_PORTFOLIO_KEY,
): Promise<PortfolioDiagnosisSummary[]> {
  try {
    const res = await db
      .prepare(
        `SELECT diagnosis_id, as_of, model, risk_rating, headline, created_at
         FROM portfolio_diagnoses
         WHERE portfolio_key = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .bind(portfolioKey, limit)
      .all<DiagnosisRow>();

    return res.results.map((row) => ({
      diagnosisId: row.diagnosis_id,
      asOf: row.as_of,
      riskRating: row.risk_rating,
      headline: row.headline,
      model: row.model,
      createdAt: row.created_at,
    }));
  } catch (error) {
    console.error(JSON.stringify({ event: "portfolio-diagnosis-history-error", error: error instanceof Error ? error.message : String(error) }));
    throw error;
  }
}
