-- Follow the new UserAgent defaults only for the previous three exact selections.
-- Keep custom overrides, disabled providers and the shared review model untouched.
UPDATE ai_tool_settings
SET provider_id = NULL, model = NULL, effort = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (
  SELECT 1 FROM ai_providers
  WHERE enabled = 1 AND rtrim(base_url, '/') = 'https://api.openai.com/v1'
)
AND (tool, provider_id, model, effort) IN (
  ('user-chat', 'deepseek', 'deepseek-flash', 'high'),
  ('user-chat-guard', 'deepseek', 'deepseek-flash', 'low'),
  ('user-briefing', 'openrouter-muse', 'meta/muse-ember-1.1:free', 'medium')
);
