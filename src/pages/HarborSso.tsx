import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { clearPending, savePending, validateReturnTo, validateState } from "@/lib/harborSso";

export default function HarborSso() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const returnTo = validateReturnTo(params.get("return_to"));
  const state = validateState(params.get("state"));
  const valid = !!returnTo && !!state;

  useEffect(() => {
    if (!valid || loading) return;
    if (!user) {
      savePending({ return_to: returnTo!, state: state! });
      navigate("/auth", { replace: true });
    } else {
      clearPending();
    }
  }, [valid, loading, user, returnTo, state, navigate]);

  const handleContinue = async () => {
    setBusy(true);
    try {
      let { data: { session } } = await supabase.auth.getSession();
      if (session && (session.expires_at ?? 0) * 1000 - Date.now() < 60_000) {
        const { data } = await supabase.auth.refreshSession();
        session = data.session;
      }
      if (!session) throw new Error("no session");
      const enc = encodeURIComponent;
      window.location.replace(
        `${returnTo}/auth/sso#access_token=${enc(session.access_token)}&refresh_token=${enc(
          session.refresh_token,
        )}&expires_at=${session.expires_at ?? 0}&state=${enc(state!)}`,
      );
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-sm">
        {!valid ? (
          <CardHeader><CardTitle className="text-lg">This sign-in link isn't valid</CardTitle></CardHeader>
        ) : loading || !user ? (
          <CardContent className="p-6 text-sm text-muted-foreground">Loading…</CardContent>
        ) : (
          <>
            <CardHeader>
              <CardTitle className="text-lg break-words">Continue to Harbor as {user.email}?</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {failed && <p className="text-sm text-destructive">Couldn't continue. Please sign in again.</p>}
              <div className="flex gap-2">
                <Button onClick={handleContinue} disabled={busy}>Continue</Button>
                <Button variant="outline" onClick={() => navigate("/", { replace: true })} disabled={busy}>Cancel</Button>
              </div>
            </CardContent>
          </>
        )}
      </Card>
    </div>
  );
}
