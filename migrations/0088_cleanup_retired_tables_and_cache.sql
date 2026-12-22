-- Drop zero-reader / zero-writer retired tables and clean orphaned sec_cache / rejected tag rows.
DROP TABLE IF EXISTS company_research_contexts;
DROP TABLE IF EXISTS ai_endpoints;
DROP TABLE IF EXISTS filing_run_turns;

DELETE FROM sec_cache WHERE cache_key GLOB 'admin:review:*'
  OR cache_key GLOB 'filing-material:pilot:v1:*'
  OR cache_key GLOB 'filing-material:recovery:v1:*'
  OR cache_key GLOB 'filing-material:reconciliation:v1:*'
  OR cache_key GLOB 'filing-impact:*'
  OR cache_key GLOB 'research:v1:*'
  OR cache_key = 'pipeline:discovery-heartbeat';

DELETE FROM sec_business_tags
WHERE status = 'rejected'
  AND NOT EXISTS (
    SELECT 1 FROM sec_business_units u
    WHERE u.ticker = sec_business_tags.ticker AND u.unit_key = sec_business_tags.unit_key
  );
