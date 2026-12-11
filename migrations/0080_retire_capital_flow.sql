-- Retire standalone capital-flow telemetry tables and legacy queue/tool records;
-- liquidity plumbing & positioning telemetry now live inside market.macro (macro_series / macro_points / macro_snapshots).

DROP TABLE IF EXISTS capital_flow_points;
DROP TABLE IF EXISTS capital_flow_series;
DROP TABLE IF EXISTS capital_flow_snapshots;
DROP TABLE IF EXISTS capital_flow_sync_runs;
DROP TABLE IF EXISTS capital_flow_harness_config;

UPDATE public_research_runs
SET state = 'stopped',
    error = COALESCE(error, 'retired: migrated into market.macro')
WHERE json_valid(params_json)
  AND json_extract(params_json, '$.type') = 'capital-flow'
  AND state IN ('queued', 'running');

DELETE FROM ai_tool_settings WHERE tool = 'capital-flow';
DELETE FROM pipeline_due WHERE task = 'capital-flow-internal';
DELETE FROM pipeline_log WHERE kind = 'capital-flow-internal' OR name = 'capital-flow-internal';
UPDATE pipeline_versions
SET payload = json_remove(payload, '$."capital-flow-internal"')
WHERE json_valid(payload);
