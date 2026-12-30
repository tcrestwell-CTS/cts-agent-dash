ALTER TABLE public.cc_authorizations
  ADD COLUMN IF NOT EXISTS billing_street text,
  ADD COLUMN IF NOT EXISTS billing_city text,
  ADD COLUMN IF NOT EXISTS billing_state text;

ALTER TABLE public.car_rental_requests
  ADD COLUMN IF NOT EXISTS cc_auth_billing_street text,
  ADD COLUMN IF NOT EXISTS cc_auth_billing_city text,
  ADD COLUMN IF NOT EXISTS cc_auth_billing_state text;