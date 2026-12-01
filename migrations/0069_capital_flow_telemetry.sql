-- Six-pillar Capital Flow & Liquidity telemetry ledger, versioned harness configs, sync runs, and frozen snapshots.
CREATE TABLE IF NOT EXISTS capital_flow_series (
  series_id TEXT PRIMARY KEY,
  pillar TEXT NOT NULL CHECK(pillar IN (
    'liquidity_plumbing',
    'hedge_fund_leverage',
    'equity_sector_rotation',
    'commodities',
    'crypto_liquidity',
    'corporate_cross_border'
  )),
  basis TEXT NOT NULL CHECK(basis IN (
    'liquidity',
    'hf_leverage',
    'official_flow',
    'positioning',
    'market_proxy',
    'corporate_flow',
    'web_intel'
  )),
  provider TEXT NOT NULL,
  label_zh TEXT NOT NULL,
  label_en TEXT NOT NULL,
  unit TEXT NOT NULL,
  currency TEXT,
  frequency TEXT NOT NULL CHECK(frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'event')),
  lag_days INTEGER NOT NULL DEFAULT 0,
  source_url TEXT NOT NULL,
  definition TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  last_fetched_at TEXT,
  last_observation_date TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS capital_flow_series_pillar ON capital_flow_series(pillar, enabled);

CREATE TABLE IF NOT EXISTS capital_flow_points (
  series_id TEXT NOT NULL,
  obs_date TEXT NOT NULL,
  value REAL,
  status TEXT NOT NULL CHECK(status IN ('observed', 'missing')),
  delta_1w REAL,
  delta_4w REAL,
  delta_13w REAL,
  pct_rank_3y REAL,
  zscore_1y REAL,
  r2_raw_key TEXT,
  content_hash TEXT,
  available_at TEXT NOT NULL,
  collected_at TEXT NOT NULL,
  PRIMARY KEY (series_id, obs_date),
  FOREIGN KEY (series_id) REFERENCES capital_flow_series(series_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS capital_flow_points_latest ON capital_flow_points(series_id, obs_date DESC);

CREATE TABLE IF NOT EXISTS capital_flow_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  as_of TEXT NOT NULL,
  version_hash TEXT NOT NULL,
  regime TEXT NOT NULL,
  ledger_r2_key TEXT NOT NULL,
  stage_report_id TEXT,
  stage_version TEXT,
  stage_r2_key TEXT,
  harness_config_version INTEGER NOT NULL DEFAULT 1,
  freshness TEXT NOT NULL DEFAULT 'valid',
  summary_json TEXT NOT NULL,
  published_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS capital_flow_snapshots_latest ON capital_flow_snapshots(created_at DESC);

CREATE TABLE IF NOT EXISTS capital_flow_sync_runs (
  sync_id TEXT PRIMARY KEY,
  trigger_kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'partial', 'failed')),
  series_attempted INTEGER NOT NULL DEFAULT 0,
  series_observed INTEGER NOT NULL DEFAULT 0,
  series_missing INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT,
  snapshot_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS capital_flow_sync_runs_latest ON capital_flow_sync_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS capital_flow_harness_config (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  config_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
