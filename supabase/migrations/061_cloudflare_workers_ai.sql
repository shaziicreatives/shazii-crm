-- Native Cloudflare Workers AI provider: no customer-managed API key is stored.
ALTER TABLE ai_configs ALTER COLUMN api_key DROP NOT NULL;

ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_provider_check;
ALTER TABLE ai_configs ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'cloudflare_workers_ai'));

ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_openai_compatible_base_url_check;
ALTER TABLE ai_configs ADD CONSTRAINT ai_configs_openai_compatible_base_url_check
  CHECK (
    provider <> 'openai_compatible'
    OR (base_url IS NOT NULL AND btrim(base_url) <> '')
  );

ALTER TABLE ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_provider_check;
ALTER TABLE ai_usage_log ADD CONSTRAINT ai_usage_log_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'cloudflare_workers_ai'));
