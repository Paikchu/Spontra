-- Optional OpenRouter upstream provider routing configuration (JSON object passed as `provider` in OpenRouter API requests).
ALTER TABLE ai_providers ADD COLUMN provider_routing TEXT;
