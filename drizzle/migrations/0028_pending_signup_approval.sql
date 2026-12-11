CREATE OR REPLACE FUNCTION public.handle_new_user_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    INSERT INTO public.profiles (user_id, full_name)
    SELECT NEW.id, NULLIF(trim(COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', '')), '')
    WHERE NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'profile auto-create failed for %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.handle_new_user_profile() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created_profile ON auth.users;
CREATE TRIGGER on_auth_user_created_profile AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_profile();

INSERT INTO public.profiles (user_id, full_name)
SELECT u.id, NULLIF(trim(COALESCE(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '')), '')
FROM auth.users u WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = u.id);

CREATE OR REPLACE FUNCTION public.is_team_member(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id)
$$;
REVOKE EXECUTE ON FUNCTION public.is_team_member(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_team_member(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_pending_users()
RETURNS TABLE(user_id uuid, full_name text, email text, sign_in_method text, signed_up_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only administrators can view pending users' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT u.id, p.full_name, u.email::text,
         COALESCE(u.raw_app_meta_data->>'provider', 'email'),
         u.created_at
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.user_id = u.id
  WHERE NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.client_profiles c WHERE c.auth_user_id = u.id)
  ORDER BY u.created_at DESC;
END $$;
REVOKE EXECUTE ON FUNCTION public.list_pending_users() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_users() TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_pending_user(p_user_id uuid, p_role app_role)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only administrators can approve users' USING ERRCODE = '42501';
  END IF;
  IF p_role NOT IN ('user','office_admin','bookkeeper','admin') THEN
    RAISE EXCEPTION 'Unsupported role';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'User not found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'User is not pending approval';
  END IF;
  INSERT INTO public.user_roles (user_id, role) VALUES (p_user_id, p_role);
END $$;
REVOKE EXECUTE ON FUNCTION public.approve_pending_user(uuid, app_role) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_pending_user(uuid, app_role) TO authenticated;

CREATE OR REPLACE FUNCTION public.remove_pending_user(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only administrators can remove users' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = auth.uid() THEN RAISE EXCEPTION 'You cannot remove yourself'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM public.client_profiles WHERE auth_user_id = p_user_id) THEN
    RAISE EXCEPTION 'User is not pending approval';
  END IF;
  DELETE FROM public.profiles WHERE user_id = p_user_id;
  DELETE FROM auth.users WHERE id = p_user_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.remove_pending_user(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.remove_pending_user(uuid) TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clients','trips','bookings','booking_margin_lines','commissions','invoices','itineraries','itinerary_items','suppliers','trip_payments','trip_travelers','client_companions','client_document_uploads','webhook_leads','booking_confirmations','quote_requests','agent_messages'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Approved team members only insert" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Approved team members only update" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Approved team members only delete" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Approved team members only insert" ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((select public.is_team_member((select auth.uid()))))', t);
    EXECUTE format('CREATE POLICY "Approved team members only update" ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING ((select public.is_team_member((select auth.uid()))))', t);
    EXECUTE format('CREATE POLICY "Approved team members only delete" ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING ((select public.is_team_member((select auth.uid()))))', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Authenticated users can read team messages" ON public.agent_messages;
CREATE POLICY "Authenticated users can read team messages" ON public.agent_messages FOR SELECT TO authenticated
USING (channel = 'team' AND (select public.is_team_member((select auth.uid()))));