CREATE OR REPLACE FUNCTION public.get_advisor_split_pct(p_user_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_tier text;
  v_authorized boolean;
BEGIN
  v_authorized := (select auth.role()) = 'service_role'
    OR p_user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = (select auth.uid())
        AND role IN ('admin'::app_role, 'office_admin'::app_role, 'bookkeeper'::app_role)
    );
  IF NOT v_authorized THEN RAISE EXCEPTION 'Not authorized for this commission rate'; END IF;
  SELECT commission_tier::text INTO v_tier FROM public.profiles WHERE user_id = p_user_id LIMIT 1;
  RETURN CASE COALESCE(v_tier, 'tier_1')
    WHEN 'tier_3' THEN 0.95 WHEN 'tier_2' THEN 0.80
    WHEN 'tier_1' THEN 0.70 WHEN 'none' THEN 0.00 ELSE 0.70
  END;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_advisor_split_pct(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_advisor_split_pct(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_feature_permission(_user_id uuid, _feature_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_allowed boolean;
BEGIN
  IF (select auth.role()) IS DISTINCT FROM 'service_role'
     AND _user_id IS DISTINCT FROM (select auth.uid())
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role)
     ) THEN
    RETURN false;
  END IF;
  IF public.has_role(_user_id, 'admin'::app_role) OR public.has_role(_user_id, 'office_admin'::app_role) THEN
    RETURN true;
  END IF;
  SELECT allowed INTO v_allowed FROM public.user_feature_permissions
  WHERE user_id = _user_id AND feature_key = _feature_key LIMIT 1;
  IF FOUND THEN RETURN v_allowed; END IF;
  RETURN _feature_key IN (
    'dashboard','leads','trips','quotes','clients','business_contacts',
    'suppliers','commissions','payment_reminders',
    'flight_search','hotel_search','cruise_search','excursions',
    'training','training_library','training_badges','notifications','settings'
  );
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.has_feature_permission(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_feature_permission(uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_trip_deposit_amount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_authorized boolean;
BEGIN
  v_authorized := (select auth.role()) = 'service_role' OR EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role)
  );
  IF v_authorized THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.deposit_amount, 0) = 0 THEN RETURN NEW; END IF;
  ELSIF NEW.deposit_amount IS NOT DISTINCT FROM OLD.deposit_amount THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Staff approval is required to set the trip deposit amount';
END;
$function$;
DROP TRIGGER IF EXISTS protect_trip_deposit_amount ON public.trips;
DROP TRIGGER IF EXISTS protect_trip_deposit_insert ON public.trips;
CREATE TRIGGER protect_trip_deposit_amount BEFORE UPDATE OF deposit_amount ON public.trips
FOR EACH ROW EXECUTE FUNCTION public.protect_trip_deposit_amount();
CREATE TRIGGER protect_trip_deposit_insert BEFORE INSERT ON public.trips
FOR EACH ROW EXECUTE FUNCTION public.protect_trip_deposit_amount();

CREATE OR REPLACE FUNCTION public.protect_storefront_publishing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF (select auth.role()) = 'service_role' OR public.has_role((select auth.uid()), 'admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.storefront_enabled, false) = false THEN RETURN NEW; END IF;
  ELSIF NEW.storefront_enabled IS NOT DISTINCT FROM OLD.storefront_enabled
    AND NEW.storefront_slug IS NOT DISTINCT FROM OLD.storefront_slug
    AND NEW.storefront_headline IS NOT DISTINCT FROM OLD.storefront_headline
    AND NEW.storefront_logo_url IS NOT DISTINCT FROM OLD.storefront_logo_url
    AND NEW.storefront_email IS NOT DISTINCT FROM OLD.storefront_email THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Administrator approval is required to change storefront publishing';
END;
$function$;
DROP TRIGGER IF EXISTS protect_storefront_publishing ON public.profiles;
CREATE TRIGGER protect_storefront_publishing BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.protect_storefront_publishing();

CREATE OR REPLACE FUNCTION public.protect_commission_payout_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF (select auth.role()) = 'service_role' OR EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role, 'bookkeeper'::app_role)
  ) THEN
    RETURN NEW;
  END IF;
  IF NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'Not authorized for this commission';
  END IF;
  NEW.status := 'forecast';
  NEW.paid_date := null;
  NEW.holdback_released := false;
  NEW.holdback_released_at := null;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS protect_commission_payout_status ON public.commissions;
CREATE TRIGGER protect_commission_payout_status BEFORE INSERT OR UPDATE ON public.commissions
FOR EACH ROW EXECUTE FUNCTION public.protect_commission_payout_status();

CREATE OR REPLACE FUNCTION public.auto_calculate_commission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_supplier_rate numeric;
  v_supplier_type text;
  v_override_commission boolean;
  v_multi_line boolean;
  v_net_sales numeric;
  v_commission numeric;
  v_line_commission numeric;
  v_has_margin_lines boolean;
  v_can_post boolean;
BEGIN
  IF NEW.commission_override_amount IS NOT NULL THEN RETURN NEW; END IF;
  SELECT EXISTS(SELECT 1 FROM public.booking_margin_lines WHERE booking_id = NEW.id) INTO v_has_margin_lines;
  IF v_has_margin_lines THEN RETURN NEW; END IF;
  IF NEW.supplier_id IS NOT NULL THEN
    SELECT commission_rate, supplier_type, override_commission, multi_line_commission
    INTO v_supplier_rate, v_supplier_type, v_override_commission, v_multi_line
    FROM public.suppliers WHERE id = NEW.supplier_id;
  END IF;
  v_can_post := (select auth.role()) = 'service_role' OR current_setting('app.margin_recalc', true) = 'on' OR EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role, 'bookkeeper'::app_role)
  );
  IF v_multi_line IS TRUE THEN
    SELECT COALESCE(SUM(commission_amount), 0) INTO v_line_commission
    FROM public.booking_commission_lines WHERE booking_id = NEW.id;
    NEW.net_sales := NEW.gross_sales - COALESCE(NEW.supplier_payout, 0);
    NEW.commissionable_amount := NEW.gross_sales;
    NEW.commission_revenue := CASE WHEN v_can_post THEN ROUND(v_line_commission, 2) ELSE 0 END;
    NEW.calculated_commission := ROUND(v_line_commission, 2);
    RETURN NEW;
  END IF;
  IF v_supplier_type = 'airline' AND (v_override_commission IS NOT TRUE) THEN
    v_commission := (NEW.gross_sales / 500.0) * 25.0;
    NEW.commissionable_amount := NEW.gross_sales;
    NEW.commission_revenue := ROUND(v_commission, 2);
    NEW.calculated_commission := ROUND(v_commission, 2);
    NEW.net_sales := NEW.gross_sales - COALESCE(NEW.supplier_payout, 0);
  ELSIF v_supplier_rate IS NOT NULL THEN
    v_net_sales := NEW.gross_sales - COALESCE(NEW.supplier_payout, 0);
    v_commission := v_net_sales * (v_supplier_rate / 100);
    NEW.commissionable_amount := v_net_sales;
    NEW.commission_revenue := ROUND(v_commission, 2);
    NEW.calculated_commission := ROUND(v_commission, 2);
    NEW.net_sales := v_net_sales;
  ELSE
    v_net_sales := NEW.gross_sales - COALESCE(NEW.supplier_payout, 0);
    NEW.commissionable_amount := v_net_sales;
    NEW.net_sales := v_net_sales;
    NEW.commission_revenue := 0;
    NEW.calculated_commission := 0;
  END IF;
  RETURN NEW;
END;
$function$;

DROP POLICY IF EXISTS "Admins manage all commission splits" ON public.commission_splits;
CREATE POLICY "Admins and office admins view commission splits" ON public.commission_splits
FOR SELECT TO authenticated USING (
  public.has_role((select auth.uid()), 'admin'::app_role)
  OR public.has_role((select auth.uid()), 'office_admin'::app_role)
);

CREATE OR REPLACE FUNCTION public.confirm_commission_payout(p_edits jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_edit jsonb;
  v_split jsonb;
  v_commission_id uuid;
  v_commission_status text;
  v_paid_date date;
  v_confirmed int := 0;
  v_uid uuid := auth.uid();
  v_recipient uuid;
BEGIN
  IF NOT (public.has_role(v_uid, 'admin'::app_role) OR public.is_bookkeeper(v_uid)) THEN
    RAISE EXCEPTION 'Unauthorized: admin or bookkeeper required';
  END IF;
  FOR v_edit IN SELECT * FROM jsonb_array_elements(p_edits) LOOP
    v_commission_id := (v_edit->>'commission_id')::uuid;
    v_paid_date := COALESCE(NULLIF(v_edit->>'paid_date','')::date, CURRENT_DATE);
    SELECT status INTO v_commission_status FROM public.commissions WHERE id = v_commission_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Commission not found'; END IF;
    IF v_commission_status = 'forecast' THEN
      RAISE EXCEPTION 'Forecast commissions require staff review before payout';
    END IF;
    DELETE FROM public.commission_splits WHERE commission_id = v_commission_id AND status <> 'paid';
    FOR v_split IN SELECT * FROM jsonb_array_elements(v_edit->'splits') LOOP
      v_recipient := NULLIF(v_split->>'recipient_user_id','')::uuid;
      IF v_recipient = v_uid THEN RAISE EXCEPTION 'You cannot confirm a payout to yourself'; END IF;
      INSERT INTO public.commission_splits (
        commission_id, recipient_user_id, role, percent, amount,
        status, notes, confirmed_at, confirmed_by, paid_date, created_by
      ) VALUES (
        v_commission_id, v_recipient, v_split->>'role', NULLIF(v_split->>'percent','')::numeric,
        COALESCE(NULLIF(v_split->>'amount','')::numeric, 0), 'confirmed', v_split->>'notes', now(), v_uid, v_paid_date, v_uid
      );
      IF v_recipient IS NOT NULL AND COALESCE(NULLIF(v_split->>'amount','')::numeric, 0) > 0 THEN
        INSERT INTO public.commission_payments (commission_id, booking_id, user_id, amount, paid_date, notes)
        SELECT c.id, c.booking_id, v_recipient, (v_split->>'amount')::numeric, v_paid_date, COALESCE(v_split->>'notes', 'Split payout')
        FROM public.commissions c WHERE c.id = v_commission_id;
      END IF;
    END LOOP;
    UPDATE public.commissions SET status = 'paid', paid_date = v_paid_date, updated_at = now() WHERE id = v_commission_id;
    v_confirmed := v_confirmed + 1;
  END LOOP;
  BEGIN
    INSERT INTO public.bookkeeper_audit_log (user_id, action, resource, metadata)
    VALUES (v_uid, 'confirm_payout', 'commission_splits', jsonb_build_object('confirmed_count', v_confirmed));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RETURN jsonb_build_object('confirmed', v_confirmed);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.confirm_commission_payout(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_commission_payout(jsonb) TO authenticated, service_role;

DROP POLICY IF EXISTS "Admins can read payment ip logs" ON public.payment_ip_logs;
DROP POLICY IF EXISTS "Admins can view payment IP logs" ON public.payment_ip_logs;
DROP POLICY IF EXISTS "Admins can update payment ip logs" ON public.payment_ip_logs;
CREATE POLICY "Only admins read payment security logs" ON public.payment_ip_logs
FOR SELECT TO authenticated USING (public.has_role((select auth.uid()), 'admin'::app_role));
CREATE POLICY "Only admins update payment security logs" ON public.payment_ip_logs
FOR UPDATE TO authenticated USING (public.has_role((select auth.uid()), 'admin'::app_role))
WITH CHECK (public.has_role((select auth.uid()), 'admin'::app_role));

DROP POLICY IF EXISTS "Admins and bookkeepers read account config" ON public.recon_account_config;
CREATE POLICY "Only admins read account config" ON public.recon_account_config
FOR SELECT TO authenticated USING (public.has_role((select auth.uid()), 'admin'::app_role));

DROP POLICY IF EXISTS "Agents can view messages for their clients" ON public.portal_messages;
DROP POLICY IF EXISTS "Agents can insert messages" ON public.portal_messages;
DROP POLICY IF EXISTS "Agents can update their messages" ON public.portal_messages;
CREATE POLICY "Agents can view messages for their clients" ON public.portal_messages
FOR SELECT TO authenticated USING (
  auth.uid() = agent_user_id AND EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()
  )
);
CREATE POLICY "Agents can insert messages" ON public.portal_messages
FOR INSERT TO authenticated WITH CHECK (
  auth.uid() = agent_user_id AND sender_type = 'agent' AND EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()
  )
);
CREATE POLICY "Agents can update their messages" ON public.portal_messages
FOR UPDATE TO authenticated USING (
  auth.uid() = agent_user_id AND EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()
  )
) WITH CHECK (
  auth.uid() = agent_user_id AND EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS "Authenticated can read ratehawk hotels" ON public.ratehawk_hotels;
DROP POLICY IF EXISTS "anon read ratehawk hotel cache" ON public.ratehawk_hotels;
CREATE POLICY "Advisors and staff read ratehawk hotels" ON public.ratehawk_hotels
FOR SELECT TO authenticated USING (
  public.has_role((select auth.uid()), 'user'::app_role)
  OR public.has_role((select auth.uid()), 'admin'::app_role)
  OR public.has_role((select auth.uid()), 'office_admin'::app_role)
);
