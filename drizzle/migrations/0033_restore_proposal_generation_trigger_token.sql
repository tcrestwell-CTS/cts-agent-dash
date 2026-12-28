INSERT INTO private.cron_tokens (name) VALUES ('generate_proposal') ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.notify_terrance_proposal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'private', 'extensions'
AS $function$
DECLARE
  _token text;
BEGIN
  IF NEW.ai_stage IN ('Qualified', 'Quote Needed', 'Call Needed')
     AND (OLD.ai_stage IS DISTINCT FROM NEW.ai_stage)
     AND (NEW.proposal_status IS NULL OR NEW.proposal_status = '') THEN
    BEGIN
      SELECT token INTO _token FROM private.cron_tokens WHERE name = 'generate_proposal';

      IF _token IS NULL OR length(_token) = 0 THEN
        RAISE WARNING 'Proposal not generated for lead %: generate_proposal token is missing', NEW.id;
      ELSE
        PERFORM net.http_post(
          url := 'https://zbtnulzvwreqzbmxulpv.supabase.co/functions/v1/generate-proposal',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpidG51bHp2d3JlcXpibXh1bHB2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzA0MjkzMjksImV4cCI6MjA4NjAwNTMyOX0.0PJACAXw8c8ik3_UBpBEGWXBxfLbMxh3jP1brMCCpGU',
            'x-cron-token', _token
          ),
          body := jsonb_build_object('lead_id', NEW.id),
          timeout_milliseconds := 30000
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Proposal not generated for lead %: %', NEW.id, SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$function$;