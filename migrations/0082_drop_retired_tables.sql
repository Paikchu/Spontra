-- Drop retired D1 tables with zero active readers or writers:
-- 1. Legacy per-feature settings tables superseded by business_feature_settings / ai_tool_settings.
-- 2. Legacy company/SEC/earnings/guidance pipeline tables replaced by analysis_artifacts & sec_cache.
-- 3. Retired Yahoo Finance fundamentals tables replaced by SEC XBRL Company Facts.

DROP TABLE IF EXISTS business_tree_settings;
DROP TABLE IF EXISTS financial_ai_settings;
DROP TABLE IF EXISTS company_analysis_runs;
DROP TABLE IF EXISTS earnings_events;
DROP TABLE IF EXISTS earnings_materials;
DROP TABLE IF EXISTS guidance_extractions;
DROP TABLE IF EXISTS guidance_items;
DROP TABLE IF EXISTS sec_analysis_runs;
DROP TABLE IF EXISTS fundamental_observation_revisions;
DROP TABLE IF EXISTS fundamental_observations;
DROP TABLE IF EXISTS fundamental_periods;
DROP TABLE IF EXISTS fundamental_fetch_runs;

DELETE FROM pipeline_due WHERE task = 'archive-prune-scan';
UPDATE pipeline_versions
SET payload = json_remove(payload, '$."archive-prune-scan"')
WHERE json_valid(payload);
