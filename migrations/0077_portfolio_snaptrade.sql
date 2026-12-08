-- Portfolio AI diagnosis storage (SnapTrade Personal read-only mode).
-- Raw brokerage data is never persisted; only AI risk diagnoses are stored.

CREATE TABLE portfolio_diagnoses (
  diagnosis_id TEXT PRIMARY KEY NOT NULL,
  portfolio_key TEXT NOT NULL,
  as_of TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  risk_rating TEXT NOT NULL CHECK (risk_rating IN ('low', 'moderate', 'elevated', 'high')),
  headline TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX portfolio_diagnoses_key_created_idx ON portfolio_diagnoses(portfolio_key, created_at DESC);
