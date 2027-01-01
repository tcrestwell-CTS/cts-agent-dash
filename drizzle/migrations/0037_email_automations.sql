CREATE TABLE public.email_automation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE CASCADE,
  trigger_type text NOT NULL CHECK (trigger_type IN ('booking_confirmed','deposit_paid','final_payment_due','before_departure','after_return')),
  offset_days integer NOT NULL DEFAULT 0 CHECK (offset_days BETWEEN 0 AND 365),
  template_id uuid NOT NULL REFERENCES public.library_templates(id) ON DELETE RESTRICT,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  is_active boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_automation_rules_user_idx ON public.email_automation_rules (user_id, created_at DESC);
CREATE INDEX email_automation_rules_supplier_idx ON public.email_automation_rules (supplier_id);
CREATE INDEX email_automation_rules_template_idx ON public.email_automation_rules (template_id);
CREATE INDEX email_automation_rules_active_idx ON public.email_automation_rules (is_active) WHERE is_active;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.email_automation_rules TO authenticated;
GRANT ALL ON public.email_automation_rules TO service_role;
ALTER TABLE public.email_automation_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owner or staff can view automation rules" ON public.email_automation_rules
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid())
    OR (select public.has_role((select auth.uid()), 'admin'))
    OR (select public.has_role((select auth.uid()), 'office_admin')));
CREATE POLICY "Advisors create their own automation rules" ON public.email_automation_rules
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND (select public.is_team_member((select auth.uid()))));
CREATE POLICY "Owner or staff can update automation rules" ON public.email_automation_rules
  FOR UPDATE TO authenticated
  USING ((user_id = (select auth.uid()) AND (select public.is_team_member((select auth.uid()))))
    OR (select public.has_role((select auth.uid()), 'admin'))
    OR (select public.has_role((select auth.uid()), 'office_admin')))
  WITH CHECK ((user_id = (select auth.uid()) AND (select public.is_team_member((select auth.uid()))))
    OR (select public.has_role((select auth.uid()), 'admin'))
    OR (select public.has_role((select auth.uid()), 'office_admin')));
CREATE POLICY "Owner or staff can delete automation rules" ON public.email_automation_rules
  FOR DELETE TO authenticated
  USING ((user_id = (select auth.uid()) AND (select public.is_team_member((select auth.uid()))))
    OR (select public.has_role((select auth.uid()), 'admin'))
    OR (select public.has_role((select auth.uid()), 'office_admin')));

-- New rules always start OFF; switching a rule on stamps the moment it was switched on,
-- and the owner of a rule can never be changed.
CREATE OR REPLACE FUNCTION public.email_automation_rule_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.is_active := false;
    NEW.activated_at := NULL;
  ELSE
    NEW.user_id := OLD.user_id;
    NEW.updated_at := now();
    IF NEW.is_active AND NOT OLD.is_active THEN
      NEW.activated_at := now();
    ELSIF NEW.is_active AND (
      NEW.trigger_type IS DISTINCT FROM OLD.trigger_type
      OR NEW.offset_days IS DISTINCT FROM OLD.offset_days
      OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id) THEN
      NEW.activated_at := now();
    ELSE
      NEW.activated_at := OLD.activated_at;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER email_automation_rule_guard BEFORE INSERT OR UPDATE ON public.email_automation_rules
  FOR EACH ROW EXECUTE FUNCTION public.email_automation_rule_guard();

CREATE TABLE public.email_automation_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id uuid NOT NULL REFERENCES public.email_automation_rules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('booking','payment','trip','test')),
  target_id uuid NOT NULL,
  trip_id uuid,
  client_id uuid,
  recipient_email text NOT NULL,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','skipped')),
  skip_reason text,
  delivery_status text CHECK (delivery_status IN ('delivered','opened','clicked','bounced','complained')),
  provider_message_id text,
  error_message text,
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  delivery_updated_at timestamptz
);
-- The guarantee that a rule never emails the same booking, payment or trip twice.
CREATE UNIQUE INDEX email_automation_sends_once_idx ON public.email_automation_sends (rule_id, target_type, target_id) WHERE NOT is_test;
CREATE INDEX email_automation_sends_user_idx ON public.email_automation_sends (user_id, created_at DESC);
CREATE INDEX email_automation_sends_rule_idx ON public.email_automation_sends (rule_id, created_at DESC);
CREATE INDEX email_automation_sends_provider_idx ON public.email_automation_sends (provider_message_id);
CREATE INDEX email_automation_sends_cap_idx ON public.email_automation_sends (recipient_email, sent_at) WHERE status = 'sent' AND NOT is_test;

GRANT SELECT ON public.email_automation_sends TO authenticated;
GRANT ALL ON public.email_automation_sends TO service_role;
ALTER TABLE public.email_automation_sends ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or staff can view automation sends" ON public.email_automation_sends
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid())
    OR (select public.has_role((select auth.uid()), 'admin'))
    OR (select public.has_role((select auth.uid()), 'office_admin')));

CREATE TABLE public.email_automation_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  live_sending boolean NOT NULL DEFAULT false,
  daily_cap_per_client integer NOT NULL DEFAULT 2 CHECK (daily_cap_per_client BETWEEN 1 AND 10),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
GRANT SELECT, UPDATE ON public.email_automation_settings TO authenticated;
GRANT ALL ON public.email_automation_settings TO service_role;
ALTER TABLE public.email_automation_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Team can read automation settings" ON public.email_automation_settings
  FOR SELECT TO authenticated
  USING ((select public.is_team_member((select auth.uid()))));
CREATE POLICY "Admins change automation settings" ON public.email_automation_settings
  FOR UPDATE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')))
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));
INSERT INTO public.email_automation_settings (id, live_sending, daily_cap_per_client) VALUES (true, false, 2);

-- Bookings record the moment they become confirmed. Existing rows stay empty on purpose.
ALTER TABLE public.bookings ADD COLUMN confirmed_at timestamptz;
CREATE OR REPLACE FUNCTION public.stamp_booking_confirmed_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.status = 'confirmed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'confirmed') THEN
    NEW.confirmed_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp_booking_confirmed_at BEFORE INSERT OR UPDATE OF status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.stamp_booking_confirmed_at();