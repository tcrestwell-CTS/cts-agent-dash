ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS public_listing    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS public_slug       text,
  ADD COLUMN IF NOT EXISTS public_collection text;

CREATE UNIQUE INDEX IF NOT EXISTS trips_public_slug_key ON public.trips (public_slug) WHERE public_slug IS NOT NULL;

ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_public_collection_check;
ALTER TABLE public.trips ADD CONSTRAINT trips_public_collection_check
  CHECK (public_collection IS NULL OR public_collection IN
    ('Signature Cruises','Couples Collection','Her World','Elite','Bucket List Adventures','Sports & Entertainment'));