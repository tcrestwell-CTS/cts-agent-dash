export const HARBOR_ALLOWED_ORIGINS = [
  "https://harbor.crestwelltravels.com",
  "https://crestwell-agent-harbor.lovable.app",
  "https://id-preview--1e774ab5-28cb-4ada-970a-40a652d32fd8.lovable.app",
] as const;

export const HARBOR_SSO_PENDING_KEY = "harbor_sso_pending";

const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function validateReturnTo(value: string | null | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  if (value !== url.origin && value !== `${url.origin}/`) return null;
  return (HARBOR_ALLOWED_ORIGINS as readonly string[]).includes(url.origin) ? url.origin : null;
}

export function validateState(value: string | null | undefined): string | null {
  return value && STATE_RE.test(value) ? value : null;
}

export interface HarborPending {
  return_to: string;
  state: string;
}

export function savePending(p: HarborPending) {
  sessionStorage.setItem(HARBOR_SSO_PENDING_KEY, JSON.stringify(p));
}

export function clearPending() {
  sessionStorage.removeItem(HARBOR_SSO_PENDING_KEY);
}

/** Returns the /harbor-sso path for a valid pending hand-off, or null. */
export function pendingHandoffPath(): string | null {
  try {
    const raw = sessionStorage.getItem(HARBOR_SSO_PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    const r = validateReturnTo(p?.return_to);
    const s = validateState(p?.state);
    if (!r || !s) {
      clearPending();
      return null;
    }
    return `/harbor-sso?return_to=${encodeURIComponent(r)}&state=${encodeURIComponent(s)}`;
  } catch {
    clearPending();
    return null;
  }
}
