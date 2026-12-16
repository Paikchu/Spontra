-- Retire the generated intermediate interpretation. Do not touch the shared
-- tree policy, published company research, issuer statements, or SEC archives.
DELETE FROM pipeline_due WHERE task = 'explainer';
DELETE FROM pipeline_outbox WHERE task = 'explainer' OR type = 'explainer.published';
UPDATE OR IGNORE ai_tool_settings SET tool = 'business-guide' WHERE tool = 'explainer';
DELETE FROM ai_tool_settings WHERE tool = 'explainer';
DELETE FROM admin_messages WHERE feature = 'tree' AND (
  detail = 'explainer.published' OR detail GLOB 'explainer *'
  OR detail GLOB 'Workflow business-explainer-*' OR detail GLOB 'Workflow explainer-manual-*'
);
DELETE FROM sec_cache WHERE cache_key GLOB 'business-explainer:v1:*'
  OR cache_key GLOB 'ai-run:v1:explainer:*'
  OR cache_key GLOB 'ai-version:v1:explainer:*'
  OR cache_key GLOB 'admin:generate-lock:explainer:*'
  OR cache_key GLOB 'pipeline:workflow:explainer:*'
  OR cache_key GLOB 'pipeline:workflow-failed:explainer:*'
  OR cache_key GLOB 'i18n:v1:*:explainer:*'
  OR cache_key GLOB 'reader-pin:material:*:business-explainer-*'
  OR cache_key GLOB 'reader-pin:material:*:explainer-manual-*'
  OR cache_key GLOB 'business-guide:manual-allow:*'
  OR cache_key GLOB 'business-guide:synthesis:*'
  OR cache_key GLOB 'business-guide:overview:*'
  OR cache_key GLOB 'business-guide:draft:*';
-- Preserve the metered ledger. Only actual guide calls used the old billing
-- label by accident. Historical interpretation costs retain their identity.
UPDATE ai_usage SET kind='business-guide'
WHERE kind='explainer' AND (stage GLOB 'guide-*' OR run_id GLOB 'guide-doc:*' OR run_id GLOB 'guide-overview:*');
