INSERT INTO private.cron_tokens (name) VALUES ('qualify_lead') ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.notify_tiara_quote_request_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'private', 'extensions'
AS $function$
DECLARE
  _token text;
BEGIN
  IF NEW.ai_processed_at IS NULL THEN
    BEGIN
      SELECT token INTO _token FROM private.cron_tokens WHERE name = 'qualify_lead';

      IF _token IS NULL THEN
        RAISE WARNING 'Lead % not scored: qualify_lead token is missing', NEW.id;
      ELSE
        PERFORM net.http_post(
          url := 'https://zbtnulzvwreqzbmxulpv.supabase.co/functions/v1/qualify-lead',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpidG51bHp2d3JlcXpibXh1bHB2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzA0MjkzMjksImV4cCI6MjA4NjAwNTMyOX0.0PJACAXw8c8ik3_UBpBEGWXBxfLbMxh3jP1brMCCpGU',
            'x-cron-token', _token
          ),
          body := jsonb_build_object('lead_id', NEW.id),
          timeout_milliseconds := 60000
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Lead % not scored: %', NEW.id, SQLERRM;
    END;
  END IF;

  RETURN NEW;
END;
$function$;