-- Purge residual retired rows from retained infrastructure tables.
-- Strictly preserves SEC archive, financials, transcripts, macro telemetry, portfolio, users, AI providers, and v2 research_*.

DELETE FROM sec_cache WHERE
  cache_key GLOB 'i18n:*'
  OR cache_key GLOB 'ai-run:*'
  OR cache_key GLOB 'ai-version:*'
  OR cache_key GLOB 'filing-cutover:*'
  OR cache_key GLOB 'topic-route:*'
  OR cache_key GLOB 'translate:*'
  OR cache_key GLOB 'business-tags:*'
  OR cache_key GLOB 'business-classification:*'
  OR cache_key GLOB 'business-guide:*'
  OR cache_key GLOB 'admin:summary:*';

DELETE FROM ai_tool_settings WHERE tool NOT IN (
  'presentation', 'filing-material-vision', 'user-chat', 'user-chat-guard', 'user-briefing', 'portfolio-risk'
);

DELETE FROM business_feature_settings WHERE feature NOT IN ('filings', 'tree');
DELETE FROM admin_messages WHERE feature NOT IN ('filings', 'tree');
DELETE FROM publication_revisions WHERE resource IN ('businessMap', 'findings', 'valuation');
DELETE FROM feature_budget WHERE feature = 'translate-calls';

DELETE FROM ai_usage WHERE kind NOT IN (
  'research-business', 'research-business-plan',
  'research-earnings', 'research-earnings-plan',
  'sandbox-web-search', 'sandbox-web-read',
  'user-chat', 'user-chat-guard', 'user-briefing', 'portfolio-risk',
  'transcript', 'filing-read', 'presentation', 'filing-material', 'filing-material-vision'
);
