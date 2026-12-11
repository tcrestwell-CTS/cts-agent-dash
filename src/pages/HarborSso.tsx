import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable";
import { buildHarborRedirect, validateHarborReturnTo } from "@/lib/harborSso";

export default function HarborSso() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const rawReturn = params.get("return_to");
    const state = params.get("state");
    const origin = validateHarborReturnTo(rawReturn);
    if (!origin || !state) {
      setError("This sign-in link is not valid.");
      return;
    }
    (async () => {
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      if (session) {
        window.location.replace(buildHarborRedirect(origin, session, state));
        return;
      }
      const back = `${window.location.origin}/harbor-sso?return_to=${encodeURIComponent(rawReturn!)}&state=${encodeURIComponent(state)}`;
      const result = await lovable.auth.signInWithOAuth("google", {
        redirect_uri: back,
        extraParams: { prompt: "select_account" },
      });
      if (result.error) setError(result.error.message || "Google sign-in failed.");
    })();
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-center">
      <p className={error ? "text-destructive" : "text-muted-foreground"}>
        {error ?? "Signing you in to Harbor…"}
      </p>
    </div>
  );
}
