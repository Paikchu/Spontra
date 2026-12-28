-- Re-reading an older filing must not supersede a newer earnings period.
-- Rank editions before applying a research cutoff or selecting the live pointer.
CREATE VIEW research_earnings_editions AS
SELECT p.publication_id, p.ticker, p.published_at, c.publication_id AS current_publication_id,
       ROW_NUMBER() OVER (
         PARTITION BY p.ticker
         ORDER BY COALESCE(NULLIF(f.filing_date, ''), substr(p.data_as_of, 1, 10)) DESC,
                  CASE WHEN f.form IN ('8-K','8-K/A','6-K','6-K/A') THEN 1 ELSE 0 END,
                  f.accepted_at DESC, p.accession_number DESC,
                  p.published_at DESC, p.version_number DESC, p.publication_id DESC
       ) AS filing_rank
FROM research_publications p
LEFT JOIN sec_filings f ON f.ticker = p.ticker AND f.accession_number = p.accession_number
LEFT JOIN research_current_publications c ON c.subject_key = p.subject_key
WHERE p.skill_id = 'earnings' AND julianday(p.data_as_of) <= julianday(p.published_at);

-- Keep all input checks atomic with publication, using the same filing order as readers.
DROP TRIGGER research_valuation_check_inputs;
CREATE TRIGGER research_valuation_check_inputs BEFORE INSERT ON research_valuation_versions
WHEN NEW.previous_id IS NOT (SELECT publication_id FROM research_current_publications
                             WHERE subject_key = 'valuation:' || NEW.ticker)
  OR NEW.business_id IS NOT (SELECT publication_id FROM research_current_publications
                             WHERE subject_key = 'business:' || NEW.ticker)
  OR NEW.earnings_id IS NOT (SELECT publication_id FROM research_earnings_editions
                             WHERE ticker = NEW.ticker AND publication_id = current_publication_id
                             ORDER BY filing_rank LIMIT 1)
  OR NOT EXISTS (SELECT 1 FROM financial_complete_current WHERE version_id = NEW.financial_version)
BEGIN
  SELECT RAISE(ABORT, 'valuation inputs changed');
END;
