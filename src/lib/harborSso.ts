// Harbor addresses allowed to receive a CTS session. Exact origin match only.
export const HARBOR_ALLOWED_ORIGINS = [
  "https://harbor.crestwelltravels.com",
  "https://crestwell-agent-harbor.lovable.app",
];

export function validateHarborReturnTo(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return HARBOR_ALLOWED_ORIGINS.includes(url.origin) ? url.origin : null;
  } catch {
    return null;
  }
}

export function buildHarborRedirect(
  origin: string,
  s: { access_token: string; refresh_token: string; expires_at?: number },
  state: string,
): string {
  const hash = new URLSearchParams({
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: String(s.expires_at ?? ""),
    state,
  });
  return `${origin}/auth/sso#${hash.toString()}`;
}
