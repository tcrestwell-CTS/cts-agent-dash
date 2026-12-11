GRANT EXECUTE ON FUNCTION public.is_team_member(uuid) TO anon;
DROP POLICY IF EXISTS anon_view_enabled_storefronts ON public.profiles;
CREATE POLICY anon_view_enabled_storefronts ON public.profiles FOR SELECT TO anon
  USING (storefront_enabled = true AND public.is_team_member(user_id));