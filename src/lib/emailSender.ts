export const VERIFIED_SENDER_DOMAIN = "crestwellgetaways.com";

export function isVerifiedSenderEmail(value: string): boolean {
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    && email.endsWith(`@${VERIFIED_SENDER_DOMAIN}`);
}
