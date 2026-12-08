-- Remove retired AI tool overrides that have no runtime callers.
DELETE FROM ai_tool_settings WHERE tool IN ('sec-analysis', 'filing-read', 'stage');

-- Track whether an env-backed provider (e.g., built-in OpenAI from wrangler.jsonc) is enabled or dismissed.
ALTER TABLE ai_providers ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
