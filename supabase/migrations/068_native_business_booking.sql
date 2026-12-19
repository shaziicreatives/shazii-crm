-- 068_native_business_booking.sql
-- Account-scoped business settings and native appointment foundation.
-- No business identity, services, staff, or operating hours are seeded.

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.business_settings (
  account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  display_name text,
  business_type text,
  description text,
  phone text,
  email text,
  address text,
  website text,
  timezone text NOT NULL DEFAULT 'UTC',
  booking_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.business_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 5 AND 1440),
  price numeric(12,2) CHECK (price IS NULL OR price >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, account_id)
);

CREATE TABLE IF NOT EXISTS public.business_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  email text,
  phone text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, account_id)
);

CREATE TABLE IF NOT EXISTS public.business_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  staff_id uuid,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at time,
  closes_at time,
  is_closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (is_closed = true AND opens_at IS NULL AND closes_at IS NULL)
    OR
    (is_closed = false AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at < closes_at)
  ),
  FOREIGN KEY (staff_id, account_id)
    REFERENCES public.business_staff(id, account_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS business_hours_account_staff_day_uidx
  ON public.business_hours (account_id, COALESCE(staff_id, '00000000-0000-0000-0000-000000000000'::uuid), weekday);

CREATE TABLE IF NOT EXISTS public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id uuid,
  service_id uuid,
  staff_id uuid,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled', 'rejected', 'no_show')),
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'whatsapp', 'website', 'api')),
  notes text,
  cancellation_reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (service_id, account_id)
    REFERENCES public.business_services(id, account_id) ON DELETE SET NULL (service_id),
  FOREIGN KEY (staff_id, account_id)
    REFERENCES public.business_staff(id, account_id) ON DELETE SET NULL (staff_id),
  UNIQUE (id, account_id)
);

-- Prevent overlapping pending/confirmed appointments for the same staff member.
-- When no staff member is assigned, all appointments for the account share one
-- booking resource, preventing collisions in a single-resource business.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'appointments_no_overlapping_active'
      AND conrelid = 'public.appointments'::regclass
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_no_overlapping_active
      EXCLUDE USING gist (
        account_id WITH =,
        (COALESCE(staff_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      )
      WHERE (status IN ('pending', 'confirmed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.appointment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN ('created', 'confirmed', 'rescheduled', 'cancelled', 'rejected', 'completed', 'no_show', 'note')),
  description text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (appointment_id, account_id)
    REFERENCES public.appointments(id, account_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS appointments_account_start_idx
  ON public.appointments (account_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS appointments_account_status_idx
  ON public.appointments (account_id, status, starts_at);
CREATE INDEX IF NOT EXISTS appointment_events_appointment_idx
  ON public.appointment_events (account_id, appointment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS business_services_account_active_idx
  ON public.business_services (account_id, is_active);
CREATE INDEX IF NOT EXISTS business_staff_account_active_idx
  ON public.business_staff (account_id, is_active);

ALTER TABLE public.business_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS business_settings_select ON public.business_settings;
CREATE POLICY business_settings_select ON public.business_settings
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS business_settings_manage ON public.business_settings;
CREATE POLICY business_settings_manage ON public.business_settings
  FOR ALL TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS business_services_select ON public.business_services;
CREATE POLICY business_services_select ON public.business_services
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS business_services_manage ON public.business_services;
CREATE POLICY business_services_manage ON public.business_services
  FOR ALL TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS business_staff_select ON public.business_staff;
CREATE POLICY business_staff_select ON public.business_staff
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS business_staff_manage ON public.business_staff;
CREATE POLICY business_staff_manage ON public.business_staff
  FOR ALL TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS business_hours_select ON public.business_hours;
CREATE POLICY business_hours_select ON public.business_hours
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS business_hours_manage ON public.business_hours;
CREATE POLICY business_hours_manage ON public.business_hours
  FOR ALL TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS appointments_select ON public.appointments;
CREATE POLICY appointments_select ON public.appointments
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS appointments_agent_manage ON public.appointments;
CREATE POLICY appointments_agent_manage ON public.appointments
  FOR ALL TO authenticated
  USING (public.is_account_member(account_id, 'agent'))
  WITH CHECK (public.is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS appointment_events_select ON public.appointment_events;
CREATE POLICY appointment_events_select ON public.appointment_events
  FOR SELECT TO authenticated USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS appointment_events_agent_insert ON public.appointment_events;
CREATE POLICY appointment_events_agent_insert ON public.appointment_events
  FOR INSERT TO authenticated
  WITH CHECK (public.is_account_member(account_id, 'agent'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_services TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_staff TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_hours TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.appointments TO authenticated;
GRANT SELECT, INSERT ON public.appointment_events TO authenticated;
