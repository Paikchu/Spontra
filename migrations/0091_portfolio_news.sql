-- Opt-in per configured portfolio owner. The run ID fences writes from cancelled/expired scans.
CREATE TABLE portfolio_news_watch (
  owner_key TEXT PRIMARY KEY NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  run_id TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER NOT NULL DEFAULT 0,
  cursor INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT,
  checked_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'waiting',
  message TEXT NOT NULL DEFAULT ''
);

-- Keep fingerprints of reviewed articles, not raw feeds. Only important events have a payload.
CREATE TABLE portfolio_news_sources (
  owner_key TEXT NOT NULL,
  source_key TEXT NOT NULL,
  headline_key TEXT NOT NULL,
  reviewed_at INTEGER NOT NULL,
  alert_json TEXT,
  delivered_at INTEGER,
  PRIMARY KEY (owner_key, source_key)
);
CREATE INDEX portfolio_news_recent ON portfolio_news_sources(owner_key, reviewed_at DESC);
