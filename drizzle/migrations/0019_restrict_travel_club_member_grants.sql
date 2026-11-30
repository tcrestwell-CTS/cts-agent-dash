revoke all on public.travel_club_members from public, anon, authenticated;
grant insert on public.travel_club_members to anon;
grant select on public.travel_club_members to authenticated;
grant all on public.travel_club_members to service_role;