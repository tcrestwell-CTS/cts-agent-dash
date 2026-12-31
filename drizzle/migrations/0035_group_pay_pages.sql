CREATE TABLE public.group_pay_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL UNIQUE REFERENCES public.trips(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  price_per_person_cents integer NOT NULL CHECK (price_per_person_cents >= 50),
  max_people integer NOT NULL DEFAULT 10 CHECK (max_people BETWEEN 1 AND 50),
  rsvp_section_id text,
  organizer_email text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, UPDATE ON public.group_pay_pages TO authenticated;
GRANT ALL ON public.group_pay_pages TO service_role;

ALTER TABLE public.group_pay_pages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins view group pay pages" ON public.group_pay_pages
  FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

CREATE POLICY "Admins update group pay pages" ON public.group_pay_pages
  FOR UPDATE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)))
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

CREATE TRIGGER update_group_pay_pages_updated_at
  BEFORE UPDATE ON public.group_pay_pages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.group_pay_pages (trip_id, title, description, price_per_person_cents, max_people, rsvp_section_id, organizer_email)
VALUES (
  '85a455bc-22cb-4b03-8a7a-941aaa400477',
  'St. Kitts Island Tour',
  'Your share of the St. Kitts island tour for Claire''s 60th Birthday Celebration.',
  5000, 10, 'claire-birthplace-island-tour', NULL
);

ALTER TABLE public.checkout_payments
  ADD COLUMN group_pay_page_id uuid REFERENCES public.group_pay_pages(id) ON DELETE SET NULL,
  ADD COLUMN people_count integer CHECK (people_count IS NULL OR people_count BETWEEN 1 AND 50);

CREATE INDEX checkout_payments_group_pay_page_id_idx
  ON public.checkout_payments (group_pay_page_id) WHERE group_pay_page_id IS NOT NULL;

ALTER TABLE public.checkout_payments DROP CONSTRAINT checkout_payments_payment_type_check;
ALTER TABLE public.checkout_payments ADD CONSTRAINT checkout_payments_payment_type_check
  CHECK (payment_type = ANY (ARRAY['custom'::text, 'deposit'::text, 'balance'::text, 'package'::text, 'payment_plan'::text, 'trip_installment'::text, 'unattributed_deposit'::text, 'group_tour'::text]));

CREATE UNIQUE INDEX trip_payments_group_tour_pi_key
  ON public.trip_payments (stripe_payment_intent_id) WHERE payment_type = 'group_tour';