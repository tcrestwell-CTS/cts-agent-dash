-- Run through the read-only database query tool. Every result must be true.
-- Rule: Tim requires a $250 deposit per person for this group and its packages.
SELECT
  count(*) = 1 AND bool_and(group_deposit_per_person = 250)
    AS trip_deposit_is_250_per_person,
  (SELECT count(*) = 5 AND bool_and(deposit_amount = 250)
   FROM public.trip_cabin_options
   WHERE trip_id = '8c995fb5-ac5b-48db-8375-1a3549fd4513')
    AS all_five_package_deposits_are_250_per_person
FROM public.trips
WHERE id = '8c995fb5-ac5b-48db-8375-1a3549fd4513';