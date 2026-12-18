CREATE TABLE IF NOT EXISTS public.appointment_booking_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK (step IN ('offer', 'doctor', 'date', 'time', 'name')),
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_appointment_booking_sessions_expiry
  ON public.appointment_booking_sessions(expires_at);

ALTER TABLE public.appointment_booking_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_booking_sessions FROM anon, authenticated;
GRANT ALL ON public.appointment_booking_sessions TO service_role;
