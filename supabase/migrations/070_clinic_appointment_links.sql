-- Mirror WhatsApp bookings from Ultimate Esthetics into the CRM's shared,
-- account-scoped Supabase database. The clinic can be moved to its own
-- Supabase project later without changing the CRM's core tables.
create table if not exists public.clinic_appointment_links (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  clinic_key text not null default 'ultimate-esthetics',
  clinic_appointment_id text not null,
  crm_appointment_id uuid,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  decision_status text,
  decision_sent_at timestamptz,
  decision_attempted_at timestamptz,
  decision_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  customer_name text,
  customer_phone text,
  appointment_date date,
  appointment_time text,
  treatment text,
  conversation_id uuid references public.conversations(id) on delete set null,
  appointment_status text not null default 'pending'
    check (appointment_status in ('pending','confirmed','rejected','cancelled')),
  unique (clinic_key, clinic_appointment_id),
  unique (crm_appointment_id)
);

create index if not exists clinic_appointment_links_account_idx
  on public.clinic_appointment_links(account_id, created_at desc);
create index if not exists clinic_appointment_links_pending_idx
  on public.clinic_appointment_links(account_id, decision_status, appointment_date);

alter table public.clinic_appointment_links enable row level security;

create or replace function public.claim_clinic_appointment_decision(
  p_clinic_key text,
  p_clinic_appointment_id text,
  p_status text
)
returns setof public.clinic_appointment_links
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('confirmed','rejected') then
    raise exception 'Invalid clinic appointment decision';
  end if;
  return query
  update public.clinic_appointment_links
     set appointment_status = p_status,
         decision_status = p_status,
         decision_attempted_at = now(),
         decision_error = null,
         updated_at = now()
   where clinic_key = p_clinic_key
     and clinic_appointment_id = p_clinic_appointment_id
     and decision_sent_at is null
     and (decision_attempted_at is null or decision_attempted_at < now() - interval '2 minutes')
  returning *;
end;
$$;

revoke all on function public.claim_clinic_appointment_decision(text,text,text)
  from public, anon, authenticated;
grant execute on function public.claim_clinic_appointment_decision(text,text,text)
  to service_role;
