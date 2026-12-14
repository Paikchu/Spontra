-- Second-pass cleanup of retired, write-only, and unreferenced D1 tables, redundant indexes,
-- and retired columns (ordered child-before-parent for foreign-key safety):
-- 1. Valuation evidence tables (never read; evidence stays embedded in valuation artifacts).
-- 2. Legacy SEC period/fact/published-report tables replaced by sec_cache and analysis_artifacts.
-- 3. Unused public-research ledger/exposure/event/revision tables.
-- 4. Write-only pipeline_log and pipeline_dead tables.
-- 5. Redundant indexes covered by existing PRIMARY KEY or UNIQUE constraints.
-- 6. Retired public_research_reports.flow_scope column from capital-flow retirement.

DROP TABLE IF EXISTS valuation_version_evidence;
DROP TABLE IF EXISTS valuation_evidence;

DROP TABLE IF EXISTS sec_filing_periods;
DROP TABLE IF EXISTS sec_periods;
DROP TABLE IF EXISTS sec_facts;
DROP TABLE IF EXISTS sec_published_reports;

DROP TABLE IF EXISTS public_research_adoption_checks;
DROP TABLE IF EXISTS company_research_exposures;
DROP TABLE IF EXISTS public_research_events;
DROP TABLE IF EXISTS public_research_revisions;

DROP TABLE IF EXISTS pipeline_log;
DROP TABLE IF EXISTS pipeline_dead;

DROP INDEX IF EXISTS idx_macro_points_series_date;
DROP INDEX IF EXISTS sec_analysis_jobs_filing_version_idx;
DROP INDEX IF EXISTS ai_usage_user;

ALTER TABLE public_research_reports DROP COLUMN flow_scope;
