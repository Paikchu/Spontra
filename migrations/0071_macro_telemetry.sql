-- Macro telemetry ledger, immutable frozen snapshots, sync runs, and harness config
CREATE TABLE IF NOT EXISTS macro_series (
  series_id TEXT PRIMARY KEY,
  pillar TEXT NOT NULL,
  tier TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_zh TEXT NOT NULL,
  unit TEXT NOT NULL,
  frequency TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_series_code TEXT NOT NULL,
  source_url TEXT NOT NULL,
  is_derived INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  latest_date TEXT,
  latest_value REAL,
  prev_value REAL,
  delta_abs REAL,
  delta_pct REAL,
  z_score_3y REAL,
  pct_rank_3y REAL,
  status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS macro_points (
  series_id TEXT NOT NULL,
  obs_date TEXT NOT NULL,
  value REAL NOT NULL,
  revision_tag TEXT NOT NULL DEFAULT 'latest',
  ingested_at TEXT NOT NULL,
  PRIMARY KEY (series_id, obs_date)
);

CREATE INDEX IF NOT EXISTS idx_macro_points_series_date
  ON macro_points (series_id, obs_date DESC);

CREATE TABLE IF NOT EXISTS macro_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  ledger_hash TEXT NOT NULL,
  material_anchor_hash TEXT NOT NULL,
  as_of TEXT NOT NULL,
  regime TEXT NOT NULL,
  regime_confidence REAL NOT NULL,
  valuation_pack_json TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  stage_report_id TEXT,
  stage_version TEXT,
  stage_r2_key TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_macro_snapshots_created
  ON macro_snapshots (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_macro_snapshots_report_version
  ON macro_snapshots (stage_report_id, stage_version);

CREATE TABLE IF NOT EXISTS macro_sync_runs (
  run_id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  series_synced INTEGER NOT NULL DEFAULT 0,
  points_upserted INTEGER NOT NULL DEFAULT 0,
  anomalies_json TEXT NOT NULL DEFAULT '[]',
  snapshot_id TEXT,
  scheduled_report_id TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_macro_sync_runs_started
  ON macro_sync_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS macro_harness_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system'
);
