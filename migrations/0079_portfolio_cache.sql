-- Portfolio snapshot cache in D1 to decouple read latency from live SnapTrade API calls.
-- Stores normalized brokerage snapshot payload (AI diagnoses and market context are merged
-- dynamically from D1 on read) with TTL + distributed single-flight sync lease.

CREATE TABLE portfolio_cache (
  portfolio_key TEXT PRIMARY KEY NOT NULL,
  schema_version TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accounts_count INTEGER NOT NULL DEFAULT 0,
  positions_count INTEGER NOT NULL DEFAULT 0,
  partial_failures_count INTEGER NOT NULL DEFAULT 0,
  sync_in_progress_until TEXT,
  last_sync_attempt_at TEXT,
  last_sync_error TEXT,
  updated_at TEXT NOT NULL
);
