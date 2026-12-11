CREATE OR REPLACE FUNCTION public.accept_invitation(invitation_token text, accepting_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  inv_record RECORD;
  user_email text;
  user_name text;
  user_avatar text;
BEGIN
  IF auth.uid() IS NULL OR accepting_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized: user ID mismatch';
  END IF;
  SELECT email, raw_user_meta_data->>'full_name', raw_user_meta_data->>'avatar_url'
  INTO user_email, user_name, user_avatar
  FROM auth.users
  WHERE id = accepting_user_id AND email_confirmed_at IS NOT NULL;
  IF NOT FOUND OR user_email IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: verified email required';
  END IF;
  SELECT * INTO inv_record
  FROM public.invitations
  WHERE token = invitation_token AND status = 'pending' AND expires_at > now()
    AND lower(email) = lower(user_email)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.profiles (user_id, full_name, avatar_url, commission_tier, agency_name)
  VALUES (accepting_user_id, COALESCE(user_name, split_part(user_email, '@', 1)), user_avatar, inv_record.commission_tier, 'Crestwell Travel Services')
  ON CONFLICT (user_id) DO UPDATE SET commission_tier = inv_record.commission_tier;
  INSERT INTO public.user_roles (user_id, role)
  VALUES (accepting_user_id, inv_record.role)
  ON CONFLICT (user_id, role) DO NOTHING;
  UPDATE public.invitations SET status = 'accepted', accepted_at = now()
  WHERE id = inv_record.id AND status = 'pending';
  RETURN true;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.accept_invitation(text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_invitation(text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN (select auth.role()) = 'service_role' OR _user_id = (select auth.uid())
      OR EXISTS (SELECT 1 FROM public.user_roles actor WHERE actor.user_id = (select auth.uid()) AND actor.role IN ('admin'::app_role, 'office_admin'::app_role))
    THEN EXISTS (SELECT 1 FROM public.user_roles target WHERE target.user_id = _user_id AND target.role = _role)
    ELSE false
  END;
$function$;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,app_role) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_bookkeeper(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN _user_id IS NULL THEN false
    WHEN (select auth.role()) = 'service_role' OR _user_id = (select auth.uid())
      OR EXISTS (SELECT 1 FROM public.user_roles actor WHERE actor.user_id = (select auth.uid()) AND actor.role IN ('admin'::app_role, 'office_admin'::app_role))
    THEN EXISTS (SELECT 1 FROM public.user_roles target WHERE target.user_id = _user_id AND target.role = 'bookkeeper'::app_role)
    ELSE false
  END;
$function$;
GRANT EXECUTE ON FUNCTION public.is_bookkeeper(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.calculate_booking_margin(p_booking_id uuid, p_advisor_split numeric DEFAULT NULL::numeric, p_force_recalc boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_total_sell numeric := 0;
  v_total_cost numeric := 0;
  v_gross_margin numeric := 0;
  v_advisor_split numeric := 0;
  v_agency_split numeric := 0;
  v_advisor_amount numeric := 0;
  v_agency_amount numeric := 0;
  v_next_version integer;
  v_has_lines boolean;
  v_source text;
  v_margin_pct numeric := 0;
  v_warnings jsonb := '[]'::jsonb;
  v_rule RECORD;
  v_is_staff boolean;
  v_is_service boolean;
BEGIN
  v_is_service := (select auth.role()) = 'service_role';
  v_is_staff := EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role));
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking % not found', p_booking_id; END IF;
  IF NOT v_is_service AND NOT v_is_staff AND v_booking.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'Not authorized for this booking';
  END IF;
  IF p_force_recalc AND NOT v_is_service AND NOT v_is_staff THEN
    RAISE EXCEPTION 'Staff access required to force recalculation';
  END IF;
  IF v_booking.margin_locked = true AND p_force_recalc = false THEN
    RETURN jsonb_build_object('booking_id', p_booking_id, 'status', 'locked', 'agency_gross_margin', v_booking.agency_gross_margin, 'advisor_split_pct', v_booking.advisor_split_pct, 'agency_split_pct', v_booking.agency_split_pct, 'advisor_margin_amount', v_booking.advisor_margin_amount, 'agency_margin_amount', v_booking.agency_margin_amount, 'margin_version', v_booking.margin_version, 'warnings', '[]'::jsonb);
  END IF;
  SELECT EXISTS(SELECT 1 FROM public.booking_margin_lines WHERE booking_id = p_booking_id) INTO v_has_lines;
  IF v_has_lines THEN
    v_source := 'margin_lines';
    SELECT COALESCE(SUM(total_sell), 0), COALESCE(SUM(total_cost), 0) INTO v_total_sell, v_total_cost FROM public.booking_margin_lines WHERE booking_id = p_booking_id;
  ELSE
    v_source := 'legacy_fields';
    v_total_sell := COALESCE(v_booking.gross_sales, 0);
    v_total_cost := COALESCE(v_booking.supplier_payout, 0);
  END IF;
  v_gross_margin := v_total_sell - v_total_cost;
  v_margin_pct := CASE WHEN v_total_sell > 0 THEN ROUND((v_gross_margin / v_total_sell) * 100, 2) ELSE 0 END;
  v_advisor_split := CASE WHEN (v_is_service OR v_is_staff) AND p_advisor_split IS NOT NULL THEN GREATEST(0.0, LEAST(1.0, p_advisor_split)) ELSE public.get_advisor_split_pct(v_booking.user_id) END;
  v_agency_split := 1.0 - v_advisor_split;
  v_advisor_amount := ROUND(v_gross_margin * v_advisor_split, 2);
  v_agency_amount := ROUND(v_gross_margin * v_agency_split, 2);
  IF (v_advisor_amount + v_agency_amount) <> v_gross_margin THEN v_agency_amount := v_gross_margin - v_advisor_amount; END IF;
  v_next_version := COALESCE(v_booking.margin_version, 0) + 1;
  FOR v_rule IN
    SELECT id, name, rule_value, supplier_id FROM public.agency_margin_rules
    WHERE rule_type = 'min_margin_pct' AND is_active = true AND (supplier_id IS NULL OR supplier_id = v_booking.supplier_id)
    ORDER BY CASE WHEN supplier_id IS NOT NULL THEN 0 ELSE 1 END, priority DESC LIMIT 1
  LOOP
    IF v_margin_pct < v_rule.rule_value THEN
      v_warnings := v_warnings || jsonb_build_object('rule_id', v_rule.id, 'rule_name', v_rule.name, 'rule_type', 'min_margin_pct', 'required_value', v_rule.rule_value, 'actual_value', v_margin_pct, 'message', format('Margin %.1f%% is below minimum %.1f%% required by rule "%s"', v_margin_pct, v_rule.rule_value, v_rule.name));
    END IF;
  END LOOP;
  PERFORM set_config('app.margin_recalc', 'on', true);
  UPDATE public.bookings SET
    gross_sales = v_total_sell, supplier_payout = v_total_cost, net_sales = v_gross_margin,
    total_price = v_total_sell, agency_gross_margin = v_gross_margin,
    advisor_split_pct = v_advisor_split, agency_split_pct = v_agency_split,
    advisor_margin_amount = v_advisor_amount, agency_margin_amount = v_agency_amount,
    commission_revenue = v_advisor_amount, commissionable_amount = v_gross_margin,
    margin_version = v_next_version
  WHERE id = p_booking_id;
  INSERT INTO public.booking_margin_audit (booking_id, calculated_by, margin_version, total_sell, total_cost, agency_gross_margin, advisor_split_pct, agency_split_pct, advisor_margin_amount, agency_margin_amount, source, triggered_by, pricing_mode)
  VALUES (p_booking_id, v_booking.user_id, v_next_version, v_total_sell, v_total_cost, v_gross_margin, v_advisor_split, v_agency_split, v_advisor_amount, v_agency_amount, v_source, 'rpc_call', v_booking.pricing_mode);
  RETURN jsonb_build_object('booking_id', p_booking_id, 'status', 'recalculated', 'source', v_source, 'total_sell', v_total_sell, 'total_cost', v_total_cost, 'agency_gross_margin', v_gross_margin, 'margin_pct', v_margin_pct, 'advisor_split_pct', v_advisor_split, 'agency_split_pct', v_agency_split, 'advisor_margin_amount', v_advisor_amount, 'agency_margin_amount', v_agency_amount, 'margin_version', v_next_version, 'warnings', v_warnings);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.calculate_booking_margin(uuid,numeric,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_booking_margin(uuid,numeric,boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_booking_payout_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF (select auth.role()) = 'service_role' OR current_setting('app.margin_recalc', true) = 'on'
     OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Staff approval is required to change commission payout fields';
END;
$function$;
DROP TRIGGER IF EXISTS protect_booking_payout_fields ON public.bookings;
CREATE TRIGGER protect_booking_payout_fields
BEFORE UPDATE OF advisor_margin_amount, advisor_split_pct, agency_split_pct, agency_margin_amount, agency_gross_margin, commission_revenue, commissionable_amount, commission_override_amount, override_approved, override_approved_at, override_approved_by
ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.protect_booking_payout_fields();

CREATE OR REPLACE FUNCTION public.protect_trip_deposit_amount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.deposit_amount IS NOT DISTINCT FROM OLD.deposit_amount OR (select auth.role()) = 'service_role'
     OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Staff approval is required to change the trip deposit amount';
END;
$function$;
DROP TRIGGER IF EXISTS protect_trip_deposit_amount ON public.trips;
CREATE TRIGGER protect_trip_deposit_amount BEFORE UPDATE OF deposit_amount ON public.trips FOR EACH ROW EXECUTE FUNCTION public.protect_trip_deposit_amount();

CREATE OR REPLACE FUNCTION public.recalc_trip_payment_rollup(p_trip_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_paid numeric := 0;
  v_scheduled numeric := 0;
  v_total numeric := 0;
  v_owner uuid;
  v_is_service boolean := (select auth.role()) = 'service_role';
  v_is_staff boolean;
BEGIN
  IF p_trip_id IS NULL THEN RETURN; END IF;
  SELECT user_id INTO v_owner FROM public.trips WHERE id = p_trip_id;
  v_is_staff := EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role));
  IF NOT v_is_service AND NOT v_is_staff AND v_owner IS DISTINCT FROM (select auth.uid()) THEN RAISE EXCEPTION 'Not authorized for this trip'; END IF;
  SELECT COALESCE(SUM(public.invoice_cash_amount(tp)), 0), COALESCE(SUM(CASE WHEN tp.status IN ('pending', 'authorized', 'scheduled') THEN tp.amount ELSE 0 END), 0)
  INTO v_paid, v_scheduled FROM public.trip_payments tp WHERE tp.trip_id = p_trip_id;
  SELECT COALESCE(total_gross_sales, 0) INTO v_total FROM public.trips WHERE id = p_trip_id;
  UPDATE public.trips SET total_paid = ROUND(v_paid, 2), total_scheduled = ROUND(v_scheduled, 2), balance_due = GREATEST(0, ROUND(v_total - v_paid, 2))
  WHERE id = p_trip_id AND (total_paid IS DISTINCT FROM ROUND(v_paid, 2) OR total_scheduled IS DISTINCT FROM ROUND(v_scheduled, 2) OR balance_due IS DISTINCT FROM GREATEST(0, ROUND(v_total - v_paid, 2)));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.recalc_trip_payment_rollup(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalc_trip_payment_rollup(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.audit_account_integrity()
RETURNS TABLE(scope text, record_id uuid, label text, field text, stored_value numeric, expected_value numeric, difference numeric)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH auth_context AS (
    SELECT (select auth.uid()) AS uid, (select auth.role()) = 'service_role' AS is_service,
      EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role, 'bookkeeper'::app_role)) AS is_staff
  )
  SELECT 'booking'::text, b.id, COALESCE(b.confirmation_number, b.id::text), 'gross_sales'::text, COALESCE(b.gross_sales,0), l.sell, ROUND(COALESCE(b.gross_sales,0) - l.sell, 2)
  FROM public.bookings b CROSS JOIN auth_context a
  JOIN (SELECT booking_id, ROUND(SUM(total_sell),2) sell FROM public.booking_margin_lines GROUP BY booking_id) l ON l.booking_id = b.id
  WHERE COALESCE(b.margin_locked,false) = false AND ROUND(COALESCE(b.gross_sales,0),2) <> l.sell AND (a.is_service OR a.is_staff OR b.user_id = a.uid)
  UNION ALL
  SELECT 'trip'::text, t.id, t.trip_name, 'total_gross_sales'::text, COALESCE(t.total_gross_sales,0), s.gross, ROUND(COALESCE(t.total_gross_sales,0) - s.gross, 2)
  FROM public.trips t CROSS JOIN auth_context a
  JOIN (SELECT trip_id, ROUND(SUM(COALESCE(gross_sales,0)),2) gross FROM public.bookings WHERE trip_id IS NOT NULL GROUP BY trip_id) s ON s.trip_id = t.id
  WHERE ROUND(COALESCE(t.total_gross_sales,0),2) <> s.gross AND (a.is_service OR a.is_staff OR t.user_id = a.uid)
  UNION ALL
  SELECT 'trip'::text, t.id, t.trip_name, 'total_paid'::text, COALESCE(t.total_paid,0), p.paid, ROUND(COALESCE(t.total_paid,0) - p.paid, 2)
  FROM public.trips t CROSS JOIN auth_context a
  JOIN (SELECT trip_id, ROUND(SUM(public.invoice_cash_amount(tp)), 2) paid FROM public.trip_payments tp WHERE trip_id IS NOT NULL GROUP BY trip_id) p ON p.trip_id = t.id
  WHERE ROUND(COALESCE(t.total_paid,0),2) <> p.paid AND (a.is_service OR a.is_staff OR t.user_id = a.uid);
$function$;
REVOKE EXECUTE ON FUNCTION public.audit_account_integrity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_account_integrity() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_next_invoice_number(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_prefix TEXT;
  v_number INTEGER;
  v_year TEXT;
  v_is_staff boolean;
BEGIN
  v_is_staff := EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin'::app_role, 'office_admin'::app_role));
  IF (select auth.role()) IS DISTINCT FROM 'service_role' AND NOT v_is_staff AND p_user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'Not authorized for this invoice sequence';
  END IF;
  INSERT INTO public.invoice_sequences (user_id, current_number, prefix) VALUES (p_user_id, 1, 'INV')
  ON CONFLICT (user_id) DO UPDATE SET current_number = invoice_sequences.current_number + 1, updated_at = now()
  RETURNING prefix, current_number INTO v_prefix, v_number;
  v_year := EXTRACT(YEAR FROM CURRENT_DATE)::TEXT;
  RETURN v_prefix || '-' || v_year || '-' || LPAD(v_number::TEXT, 5, '0');
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_next_invoice_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_next_invoice_number(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public._post_qbo_sync_trigger(text,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._post_qbo_sync_trigger(text,jsonb,jsonb) TO service_role;