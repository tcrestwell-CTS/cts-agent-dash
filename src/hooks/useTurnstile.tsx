import { useCallback, useRef, useState } from "react";
import { TurnstileWidget, type TurnstileHandle } from "@/components/security/TurnstileWidget";
import type { TurnstileAction } from "@/lib/turnstile";

/**
 * Bot check for one form. Render `widget` near the submit button, keep the button
 * disabled while `token` is null, send `token`, then call `reset()` after every attempt.
 */
export function useTurnstile(action: TurnstileAction) {
  const [token, setToken] = useState<string | null>(null);
  const ref = useRef<TurnstileHandle>(null);
  const reset = useCallback(() => {
    setToken(null);
    ref.current?.reset();
  }, []);
  const widget = <TurnstileWidget ref={ref} action={action} onToken={setToken} />;
  return { token, reset, widget };
}
