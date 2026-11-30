create table if not exists public.travel_club_members (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  email text not null,
  first_name text,
  last_name text,
  phone text,
  travel_interests text[] not null default '{}',
  traveler_type text,
  budget_style text,
  preferred_destinations text,
  travel_timeframe text,
  marketing_consent boolean not null,
  consent_at timestamptz not null default now(),
  consent_text text,
  status text not null default 'active',
  source text,
  landing_page text,
  referrer text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  gclid text,
  welcome_sent_at timestamptz
);

grant insert on public.travel_club_members to anon;
grant select on public.travel_club_members to authenticated;
grant all on public.travel_club_members to service_role;

alter table public.travel_club_members enable row level security;

create unique index if not exists travel_club_members_email_key
  on public.travel_club_members (lower(email));

drop policy if exists "Public can join travel club" on public.travel_club_members;
create policy "Public can join travel club" on public.travel_club_members
  for insert to anon
  with check (
    marketing_consent = true
    and status = 'active'
    and char_length(email) between 3 and 254
    and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and welcome_sent_at is null
  );

drop policy if exists "Authenticated can read travel club" on public.travel_club_members;
create policy "Staff can read travel club" on public.travel_club_members
  for select to authenticated
  using (
    (select public.has_role((select auth.uid()), 'admin'))
    or (select public.has_role((select auth.uid()), 'office_admin'))
  );