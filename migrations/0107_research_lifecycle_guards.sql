-- Enforce one publication per research run to prevent duplicate publishes on recovery or retries.
CREATE UNIQUE INDEX IF NOT EXISTS research_publications_run_id_idx
  ON research_publications(run_id);
