CREATE TABLE sec_activity (
  ticker TEXT NOT NULL,
  accession TEXT NOT NULL,
  filing TEXT NOT NULL,
  filed_at TEXT NOT NULL,
  accepted_at TEXT,
  financial INTEGER NOT NULL,
  fallback INTEGER NOT NULL DEFAULT 0,
  notify INTEGER NOT NULL,
  summary TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  last_error TEXT,
  PRIMARY KEY (ticker, accession)
);
CREATE INDEX sec_activity_recent ON sec_activity(ticker, filed_at DESC, accepted_at DESC);
CREATE INDEX sec_activity_pending ON sec_activity(ticker, retry_at) WHERE summary IS NULL;
