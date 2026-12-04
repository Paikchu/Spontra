-- Read-path indexes to eliminate full table scans on hot admin and public read endpoints.
CREATE INDEX IF NOT EXISTS public_research_dep_owner_version
  ON public_research_dependencies(owner_version);

CREATE INDEX IF NOT EXISTS sec_analysis_jobs_ticker_acc_updated
  ON sec_analysis_jobs(ticker, accession_number, updated_at DESC);

CREATE INDEX IF NOT EXISTS ai_usage_ticker_kind_at
  ON ai_usage(ticker, kind, at DESC);
