-- Live access regression checks; all fixtures roll back and send no emails.
begin;
do $$
declare
  staff_id uuid;
  fixture_id uuid := gen_random_uuid();
  fixture_email text := 'travel-club-qa-' || fixture_id::text || '@example.com';
  visible_count integer;
begin
  select user_id into staff_id from public.user_roles where role = 'admin' limit 1;
  if staff_id is null then raise exception 'Admin fixture unavailable'; end if;
  if has_table_privilege('anon', 'public.travel_club_members', 'SELECT') then
    raise exception 'Guests must not have read grants';
  end if;
  if has_table_privilege('authenticated', 'public.travel_club_members', 'UPDATE') then
    raise exception 'Signed-in users must not have update grants';
  end if;

  set local role anon;
  insert into public.travel_club_members (id, email, marketing_consent)
    values (fixture_id, fixture_email, true);
  begin
    insert into public.travel_club_members (email, marketing_consent)
      values ('no-consent-' || fixture_email, false);
    raise exception 'Missing consent was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.travel_club_members (email, marketing_consent, status)
      values ('inactive-' || fixture_email, true, 'unsubscribed');
    raise exception 'Non-active initial status was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.travel_club_members (email, marketing_consent)
      values ('invalid-address', true);
    raise exception 'Invalid email was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.travel_club_members (email, marketing_consent, welcome_sent_at)
      values ('forged-' || fixture_email, true, now());
    raise exception 'Guest could claim welcome email delivery';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.travel_club_members (email, marketing_consent)
      values (upper(fixture_email), true);
    raise exception 'Case-insensitive duplicate email was accepted';
  exception when unique_violation then null;
  end;
  reset role;

  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  set local role authenticated;
  select count(*) into visible_count from public.travel_club_members where id = fixture_id;
  if visible_count <> 0 then raise exception 'Non-staff login exposed a membership'; end if;
  reset role;

  perform set_config('request.jwt.claim.sub', staff_id::text, true);
  set local role authenticated;
  select count(*) into visible_count from public.travel_club_members where id = fixture_id;
  if visible_count <> 1 then raise exception 'Admin cannot read membership'; end if;
  reset role;
end;
$$;
rollback;