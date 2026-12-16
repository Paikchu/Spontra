-- Keep the shared company-business settings, guide publications, SEC sources
-- and metered usage. Only the standalone mind map is retired.
DELETE FROM pipeline_due WHERE task = 'tree';
DELETE FROM pipeline_outbox WHERE task = 'tree' OR type = 'tree.published';
DELETE FROM ai_tool_settings WHERE tool = 'tree';
DELETE FROM admin_messages WHERE feature = 'tree' AND (
  detail = 'tree.published' OR detail GLOB 'tree *'
  OR detail GLOB 'Workflow business-tree-*' OR detail GLOB 'Workflow tree-manual-*'
);
DELETE FROM sec_cache WHERE cache_key GLOB 'business-tree:v1:*'
  OR cache_key GLOB 'ai-run:v1:tree:*'
  OR cache_key GLOB 'ai-version:v1:tree:*'
  OR cache_key GLOB 'admin:generate-lock:tree:*'
  OR cache_key GLOB 'pipeline:workflow:tree:*'
  OR cache_key GLOB 'pipeline:workflow-failed:tree:*'
  OR cache_key GLOB 'i18n:v1:*:tree:*'
  OR cache_key GLOB 'reader-pin:material:*:business-tree-*'
  OR cache_key GLOB 'reader-pin:material:*:tree-manual-*';
DELETE FROM agent_article_traces WHERE article_kind = 'business-tree';
