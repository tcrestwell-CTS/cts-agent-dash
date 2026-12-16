import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  loadTurnstile,
  TURNSTILE_BLOCKED_MESSAGE,
  TURNSTILE_FAILED_MESSAGE,
  TURNSTILE_SITE_KEY,
  type TurnstileAction,
} from "@/lib/turnstile";

export interface TurnstileHandle {
  /** Discard the current (single-use) token and request a fresh one. */
  reset: () => void;
}

interface TurnstileWidgetProps {
  action: TurnstileAction;
  onToken: (token: string | null) => void;
  className?: string;
}

/** Cloudflare Turnstile, rendered explicitly with the hidden response field disabled. */
export const TurnstileWidget = forwardRef<TurnstileHandle, TurnstileWidgetProps>(
  ({ action, onToken, className }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string | undefined>(undefined);
    const onTokenRef = useRef(onToken);
    onTokenRef.current = onToken;
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
      let cancelled = false;
      setError(null);
      loadTurnstile()
        .then((turnstile) => {
          if (cancelled || !containerRef.current) return;
          widgetIdRef.current = turnstile.render(containerRef.current, {
            sitekey: TURNSTILE_SITE_KEY,
            action,
            "response-field": false,
            size: "flexible",
            theme: "auto",
            callback: (token) => {
              setError(null);
              onTokenRef.current(token);
            },
            "expired-callback": () => onTokenRef.current(null),
            "timeout-callback": () => onTokenRef.current(null),
            "error-callback": () => {
              onTokenRef.current(null);
              setError(TURNSTILE_FAILED_MESSAGE);
              return true;
            },
          });
        })
        .catch(() => {
          if (cancelled) return;
          onTokenRef.current(null);
          setError(TURNSTILE_BLOCKED_MESSAGE);
        });

      return () => {
        cancelled = true;
        const id = widgetIdRef.current;
        widgetIdRef.current = undefined;
        if (id && window.turnstile) {
          try { window.turnstile.remove(id); } catch { /* already removed */ }
        }
        onTokenRef.current(null);
      };
    }, [action, attempt]);

    const reset = useCallback(() => {
      onTokenRef.current(null);
      const id = widgetIdRef.current;
      if (id && window.turnstile) {
        try { window.turnstile.reset(id); } catch { setAttempt((n) => n + 1); }
      } else {
        setAttempt((n) => n + 1);
      }
    }, []);

    useImperativeHandle(ref, () => ({ reset }), [reset]);

    return (
      <div className={className} data-turnstile-action={action}>
        <div ref={containerRef} className="min-h-[65px] w-full" />
        {error && (
          <p role="alert" className="mt-2 text-sm text-destructive break-words">
            {error}{" "}
            <button type="button" className="underline font-medium" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
      </div>
    );
  },
);
TurnstileWidget.displayName = "TurnstileWidget";
