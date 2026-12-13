-- Neon-native media storage fallback: keep small CRM media objects in Postgres.
CREATE TABLE IF NOT EXISTS public.media_objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL CHECK (bucket IN ('avatars', 'flow-media', 'chat-media', 'crm-uploads')),
  object_path TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0 AND byte_size <= 16777216),
  data_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bucket, object_path)
);

CREATE INDEX IF NOT EXISTS idx_media_objects_account_bucket
  ON public.media_objects (account_id, bucket);

ALTER TABLE public.media_objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS media_objects_account_access ON public.media_objects;
CREATE POLICY media_objects_account_access
  ON public.media_objects
  FOR ALL
  TO authenticated
  USING (public.is_account_member(account_id))
  WITH CHECK (public.is_account_member(account_id));

REVOKE ALL ON public.media_objects FROM anonymous;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.media_objects TO authenticated;
