export const DEFAULT_FROM_EMAIL = "send@crestwellgetaways.com";
export const VERIFIED_SENDER_DOMAIN = "crestwellgetaways.com";

type SenderBranding = {
  from_email?: unknown;
  from_name?: unknown;
  email_address?: unknown;
};

function normalizeEmail(value: unknown): string {
  const email = String(value ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

export function isVerifiedSenderEmail(value: unknown): boolean {
  return normalizeEmail(value).endsWith(`@${VERIFIED_SENDER_DOMAIN}`);
}

export function resolveEmailSender(
  branding: SenderBranding | null | undefined,
  agencyName: string,
  preferredReplyTo?: unknown,
  defaultFromEmail: unknown = DEFAULT_FROM_EMAIL,
) {
  const configuredFrom = normalizeEmail(branding?.from_email);
  const fallbackFrom = isVerifiedSenderEmail(defaultFromEmail)
    ? normalizeEmail(defaultFromEmail)
    : DEFAULT_FROM_EMAIL;
  const fromEmail = isVerifiedSenderEmail(configuredFrom)
    ? configuredFrom
    : fallbackFrom;
  const fromName = String(branding?.from_name ?? "").trim() || agencyName;
  const replyTo = normalizeEmail(preferredReplyTo)
    || normalizeEmail(branding?.email_address)
    || (configuredFrom !== fromEmail ? configuredFrom : "");

  return {
    fromEmail,
    fromName,
    replyTo: replyTo || undefined,
    usedFallback: Boolean(configuredFrom && configuredFrom !== fromEmail),
  };
}

export function isSenderAuthorizationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { statusCode, message } = error as { statusCode?: unknown; message?: unknown };
  return statusCode === 403
    && /not authorized to send emails from|domain.{0,40}not verified|verify.{0,30}domain/i.test(String(message ?? ""));
}
