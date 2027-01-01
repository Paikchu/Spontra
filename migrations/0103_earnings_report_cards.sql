-- Scoring a published edition is independent of writing a report or notifying subscribers.
CREATE TABLE research_earnings_cards (
  publication_id TEXT PRIMARY KEY REFERENCES research_publications(publication_id) ON DELETE CASCADE,
  content_sha256 TEXT NOT NULL,
  ticker TEXT NOT NULL,
  rubric_version INTEGER NOT NULL,
  claim_id TEXT,
  claimed_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  card_json TEXT CHECK(card_json IS NULL OR json_valid(card_json)),
  scored_at TEXT,
  CHECK ((card_json IS NULL) = (scored_at IS NULL))
);

-- The iOS feed only re-fetches when the filings revision changes. A claim or
-- failed request must not invalidate it, nor should a card issue a new publication.
CREATE TRIGGER research_earnings_card_ready
AFTER UPDATE OF card_json ON research_earnings_cards
WHEN OLD.card_json IS NULL AND NEW.card_json IS NOT NULL
BEGIN
  INSERT INTO publication_revisions(ticker, resource, revision)
  VALUES(NEW.ticker, 'filings', NEW.scored_at)
  ON CONFLICT(ticker, resource) DO UPDATE SET revision =
    CASE WHEN revision >= excluded.revision
      THEN strftime('%Y-%m-%dT%H:%M:%fZ', revision, '+0.001 seconds')
      ELSE excluded.revision END;
END;
