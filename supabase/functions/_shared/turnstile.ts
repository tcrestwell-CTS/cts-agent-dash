// Shared Cloudflare Turnstile verification for public (anonymous) form handlers.
// The secret lives only in the TURNSTILE_SECRET_KEY function secret.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const APP_HOSTNAME = "app.crestwelltravels.com";
const STOREFRONT_PARENT = ".crestwelltravels.com";
const NON_STOREFRONT_LABELS = new Set(["www"]);

/** Name of the request-body field that carries the widget token. */
export const TURNSTILE_TOKEN_FIELD = "turnstile_token";

export const TURNSTILE_FAILURE_MESSAGE =
  "We couldn't confirm you're not a robot. Please refresh the page and try again.";

/** The dashboard host plus single-label agent storefront subdomains; never localhost. */
export function isAllowedTurnstileHostname(hostname: unknown, extra: string[] = []): boolean {
  if (typeof hostname !== "string") return false;
  const host = hostname.toLowerCase().trim();
  if (!host) return false;
  if (host === APP_HOSTNAME || extra.includes(host)) return true;
  if (!host.endsWith(STOREFRONT_PARENT)) return false;
  const label = host.slice(0, -STOREFRONT_PARENT.length);
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) && !NON_STOREFRONT_LABELS.has(label);
}

function extraHostnames(): string[] {
  return (Deno.env.get("TURNSTILE_EXTRA_HOSTNAMES") ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h && h !== "localhost" && h !== "127.0.0.1");
}

export interface TurnstileCheckInput {
  token: unknown;
  expectedAction: string;
  secret: string;
  remoteIp?: string | null;
  extraHostnames?: string[];
  fetcher?: typeof fetch;
}

export type TurnstileCheckResult = { ok: true } | { ok: false; reason: string };

/** Ask Cloudflare whether the token is valid for this action and one of our hostnames. */
export async function checkTurnstileToken(input: TurnstileCheckInput): Promise<TurnstileCheckResult> {
  const { token, expectedAction, secret, remoteIp, extraHostnames: extra = [], fetcher = fetch } = input;
  if (typeof token !== "string" || !token.trim() || token.length > 2048) {
    return { ok: false, reason: "missing-token" };
  }
  const form = new URLSearchParams({ secret, response: token });
  if (remoteIp && remoteIp !== "unknown") form.set("remoteip", remoteIp);

  let response: Response;
  try {
    response = await fetcher(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, reason: "network-error" };
  }
  if (!response.ok) return { ok: false, reason: `siteverify-http-${response.status}` };

  const outcome = await response.json().catch(() => null);
  if (outcome?.success !== true) return { ok: false, reason: "not-successful" };
  if (outcome.action !== expectedAction) return { ok: false, reason: "action-mismatch" };
  if (!isAllowedTurnstileHostname(outcome.hostname, extra)) return { ok: false, reason: "hostname-not-allowed" };
  return { ok: true };
}

/**
 * Verify the Turnstile token carried in `body` and remove it from the payload.
 * Returns null when the request may continue, or a 403 Response to send back.
 * While TURNSTILE_SECRET_KEY is not configured the check is skipped.
 */
export async function verify_turnstile(
  req: Request,
  body: Record<string, unknown> | null | undefined,
  expectedAction: string,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  const token = body?.[TURNSTILE_TOKEN_FIELD];
  if (body && typeof body === "object") delete body[TURNSTILE_TOKEN_FIELD];

  const secret = Deno.env.get("TURNSTILE_SECRET_KEY");
  if (!secret) return null;

  const remoteIp = req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const result = await checkTurnstileToken({
    token,
    expectedAction,
    secret,
    remoteIp,
    extraHostnames: extraHostnames(),
  });
  if (result.ok) return null;

  console.warn(`[turnstile] ${expectedAction} rejected: ${result.reason}`);
  return new Response(
    JSON.stringify({ error: TURNSTILE_FAILURE_MESSAGE, code: "turnstile_failed" }),
    { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
}
