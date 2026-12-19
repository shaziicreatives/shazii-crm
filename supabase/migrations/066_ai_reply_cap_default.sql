-- The default should allow normal multi-turn customer conversations.
-- The configured cap remains bounded at 20; reaching it now pauses the AI
-- and creates a human-required notification instead of silently going quiet.
ALTER TABLE public.ai_configs
  ALTER COLUMN auto_reply_max_per_conversation SET DEFAULT 15;
