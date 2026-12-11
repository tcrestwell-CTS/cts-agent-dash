ALTER TABLE public.webhook_configurations
  ADD COLUMN inbound_token TEXT NOT NULL DEFAULT gen_random_uuid()::text;
CREATE UNIQUE INDEX webhook_configurations_inbound_token_key ON public.webhook_configurations (inbound_token);

CREATE OR REPLACE FUNCTION public.protect_virtual_card_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_setting('request.jwt.claim.role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.virtual_card_id IS NOT NULL THEN
    RAISE EXCEPTION 'Virtual cards must be created by the payment service';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.virtual_card_id IS DISTINCT FROM OLD.virtual_card_id THEN
    RAISE EXCEPTION 'Virtual card binding cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS protect_virtual_card_binding ON public.trip_payments;
CREATE TRIGGER protect_virtual_card_binding
BEFORE INSERT OR UPDATE OF virtual_card_id ON public.trip_payments
FOR EACH ROW EXECUTE FUNCTION public.protect_virtual_card_binding();

CREATE OR REPLACE FUNCTION public.validate_cc_authorization_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trip_client_id uuid;
  v_trip_user_id uuid;
BEGIN
  SELECT t.client_id, t.user_id
  INTO v_trip_client_id, v_trip_user_id
  FROM public.bookings b
  JOIN public.trips t ON t.id = b.trip_id
  WHERE b.id = NEW.booking_id;
  IF NOT FOUND OR v_trip_client_id IS DISTINCT FROM NEW.client_id OR v_trip_user_id IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'Card authorization must match the booking client and trip owner';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS validate_cc_authorization_binding ON public.cc_authorizations;
CREATE TRIGGER validate_cc_authorization_binding
BEFORE INSERT OR UPDATE OF booking_id, client_id, user_id ON public.cc_authorizations
FOR EACH ROW EXECUTE FUNCTION public.validate_cc_authorization_binding();

DROP POLICY IF EXISTS "Public form uploads insert" ON storage.objects;
DROP POLICY IF EXISTS "Form owners insert uploads" ON storage.objects;
CREATE POLICY "Form owners insert uploads" ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'form-uploads'
  AND owner_id = auth.uid()::text
  AND EXISTS (
    SELECT 1 FROM public.intake_forms f
    WHERE f.id::text = (storage.foldername(name))[1]
      AND f.user_id = auth.uid()
      AND f.is_active = true
  )
);

ALTER TABLE public.clients ADD COLUMN portal_access_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.client_portal_sessions ADD COLUMN portal_access_version INTEGER;
ALTER TABLE public.client_profiles ADD COLUMN portal_access_version INTEGER;
UPDATE public.client_portal_sessions s
SET portal_access_version = c.portal_access_version
FROM public.clients c WHERE c.id = s.client_id;
UPDATE public.client_profiles p
SET portal_access_version = c.portal_access_version
FROM public.clients c WHERE c.id = p.client_id;
ALTER TABLE public.client_portal_sessions ALTER COLUMN portal_access_version SET DEFAULT 1;
ALTER TABLE public.client_portal_sessions ALTER COLUMN portal_access_version SET NOT NULL;
ALTER TABLE public.client_profiles ALTER COLUMN portal_access_version SET DEFAULT 1;
ALTER TABLE public.client_profiles ALTER COLUMN portal_access_version SET NOT NULL;

CREATE OR REPLACE FUNCTION public.bind_portal_access_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  SELECT c.portal_access_version INTO NEW.portal_access_version
  FROM public.clients c WHERE c.id = NEW.client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client not found for portal access';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bind_portal_session_version ON public.client_portal_sessions;
CREATE TRIGGER bind_portal_session_version
BEFORE INSERT OR UPDATE OF client_id ON public.client_portal_sessions
FOR EACH ROW EXECUTE FUNCTION public.bind_portal_access_version();
DROP TRIGGER IF EXISTS bind_client_profile_version ON public.client_profiles;
CREATE TRIGGER bind_client_profile_version
BEFORE INSERT OR UPDATE OF client_id ON public.client_profiles
FOR EACH ROW EXECUTE FUNCTION public.bind_portal_access_version();

CREATE OR REPLACE FUNCTION public.revoke_client_portal_access(p_client_ids uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.clients
  SET portal_access_version = portal_access_version + 1
  WHERE id = ANY(p_client_ids);
$$;
REVOKE ALL ON FUNCTION public.revoke_client_portal_access(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_client_portal_access(uuid[]) TO service_role;

COMMENT ON COLUMN public.trip_payments.virtual_card_id IS 'Server-owned Affirm card binding; browser changes are rejected.';
COMMENT ON COLUMN public.webhook_configurations.inbound_token IS 'Per-advisor credential required by receive-lead webhook submissions.';