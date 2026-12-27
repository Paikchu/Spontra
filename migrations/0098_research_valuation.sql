-- Forward company research is separate from price expectations and private investment plans.
CREATE TABLE research_valuation_versions (
  publication_id TEXT PRIMARY KEY NOT NULL REFERENCES research_publications(publication_id),
  run_id TEXT NOT NULL UNIQUE,
  ticker TEXT NOT NULL,
  previous_id TEXT,
  business_id TEXT NOT NULL,
  earnings_id TEXT,
  financial_version TEXT NOT NULL,
  review_on TEXT NOT NULL,
  review_digest TEXT NOT NULL,
  last_price_check TEXT,
  review_requested_at TEXT
);

-- Runs can overlap while a model or document is being reviewed. Abort the entire
-- publication batch if another edition or any of the underlying reports won.
CREATE TRIGGER research_valuation_check_inputs BEFORE INSERT ON research_valuation_versions
WHEN NEW.previous_id IS NOT (SELECT publication_id FROM research_current_publications
                             WHERE subject_key = 'valuation:' || NEW.ticker)
  OR NEW.business_id IS NOT (SELECT publication_id FROM research_current_publications
                             WHERE subject_key = 'business:' || NEW.ticker)
  OR NEW.earnings_id IS NOT (SELECT publication_id FROM research_current_publications
                             WHERE ticker = NEW.ticker AND skill_id = 'earnings'
                             ORDER BY published_at DESC, version_number DESC, publication_id DESC LIMIT 1)
  OR NOT EXISTS (SELECT 1 FROM financial_complete_current WHERE version_id = NEW.financial_version)
BEGIN
  SELECT RAISE(ABORT, 'valuation inputs changed');
END;

CREATE TABLE research_valuation_closes (
  ticker TEXT NOT NULL,
  trading_day TEXT NOT NULL,
  closed_at TEXT,
  close REAL NOT NULL CHECK (close > 0),
  currency TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  source_url TEXT NOT NULL,
  PRIMARY KEY (ticker, trading_day)
);
CREATE INDEX research_valuation_due ON research_valuation_versions(review_on, ticker);

-- Reserve a single valuation author per company, even under concurrent queue
-- deliveries. A manual retry after a terminal run may intentionally reuse inputs.
CREATE UNIQUE INDEX research_valuation_active ON research_runs(subject_key)
  WHERE skill_id='valuation' AND status IN ('planning','awaiting_plan_approval','running','writing');
CREATE UNIQUE INDEX research_valuation_auto_inputs ON research_runs(subject_key,source_fingerprint)
  WHERE skill_id='valuation' AND trigger_mode='auto' AND source_fingerprint IS NOT NULL;
