// Extend the existing CTS Google tag; never add a second analytics transport.
import { supabase } from "@/integrations/supabase/client";
import { canTrack, onConsentChange, readChoice } from "@/lib/consent";

const GA_ID = "G-PSD3RNQKRH";
const LINKER_DOMAINS = ["crestwellgetaways.com", "www.crestwellgetaways.com", "app.crestwelltravels.com"];
type W = Window & { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void; "ga-disable-G-PSD3RNQKRH"?: boolean };
let loaded = false;
const sent = new Set<string>();
const pending = new Map<string, Promise<void>>();

export function isPublicAnalyticsPath(path: string): boolean {
  return /^\/group\/[^/]+(?:\/book|\/reservation\/[^/]+)?\/?$/.test(path)
    || ["/pay", "/payment", "/checkout", "/payment-success"].includes(path);
}

/** Only marketing query parameters; never payment tokens, secrets, email or guest names. */
export function safeAnalyticsUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  url.pathname = url.pathname.replace(/^(\/group\/)[^/]+/, "$1trip").replace(/(\/reservation\/)[^/]+/, "$1guest");
  const allowed = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid"]);
  for (const key of [...url.searchParams.keys()]) if (!allowed.has(key)) url.searchParams.delete(key);
  return url.toString();
}

async function permitted(): Promise<boolean> {
  if (typeof window === "undefined" || !isPublicAnalyticsPath(window.location.pathname)) return false;
  if (window.location.hostname !== "app.crestwelltravels.com") return false;
  let internal = false;
  const q = new URLSearchParams(window.location.search);
  try {
    if (q.get("cts_internal") === "1") localStorage.setItem("cts_internal", "1");
    if (q.get("cts_internal") === "0") localStorage.removeItem("cts_internal");
    internal = localStorage.getItem("cts_internal") === "1";
  } catch { internal = q.get("cts_internal") === "1"; }
  if (internal || !(await canTrack("analytics"))) return false;
  // Conservative exclusion: all authenticated CRM users, not only administrators.
  try {
    const { data, error } = await supabase.auth.getSession();
    return !error && !data.session && isPublicAnalyticsPath(window.location.pathname) && await canTrack("analytics");
  } catch { return false; }
}

async function load(): Promise<boolean> {
  if (!(await permitted())) {
    if (typeof window !== "undefined") (window as W)["ga-disable-G-PSD3RNQKRH"] = true;
    return false;
  }
  const w = window as W;
  w["ga-disable-G-PSD3RNQKRH"] = false;
  const page = safeAnalyticsUrl(window.location.href);
  w.dataLayer ??= [];
  w.gtag ??= function () { w.dataLayer?.push(arguments); };
  w.gtag("set", "page_location", page);
  w.gtag("set", "page_referrer", document.referrer ? safeAnalyticsUrl(document.referrer) : "");
  if (loaded) return true;
  loaded = true;
  if (!document.querySelector(`script[src*="gtag/js?id=${GA_ID}"]`)) {
    const s = document.createElement("script");
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
    document.head.appendChild(s);
    w.gtag("js", new Date());
  }
  w.gtag("set", "developer_id.dZjgwMW", true);
  w.gtag("config", GA_ID, {
    page_location: page,
    linker: { domains: LINKER_DOMAINS, accept_incoming: true },
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  return true;
}

/** Config sends the initial page view; enhanced measurement owns History navigation. */
export async function trackPageView(): Promise<void> { await load(); }

export async function track(event: string, params: Record<string, unknown> = {}): Promise<boolean> {
  if (!(await load())) return false;
  const w = window as W;
  if (!w.gtag) return false;
  w.gtag("event", event, { ...params, page_location: safeAnalyticsUrl(window.location.href) });
  return true;
}

async function trackOnce(event: string, id: string, params: Record<string, unknown>): Promise<void> {
  if (!id) return;
  const key = `ga_${event}_${id}`;
  if (pending.has(key)) return pending.get(key);
  const task = (async () => {
    if (sent.has(key)) return;
    try { if (localStorage.getItem(key)) return; } catch { /* memory fallback below */ }
    if (!(await track(event, params))) return; // Denied/internal calls must not consume the id.
    sent.add(key);
    try { localStorage.setItem(key, "1"); } catch { /* still once in this document */ }
  })();
  pending.set(key, task);
  try { await task; } finally { pending.delete(key); }
}

export async function trackRegistrationOnce(id: string, params: Record<string, unknown>): Promise<void> {
  if (!id) return;
  await trackOnce("sign_up", id, { ...params, method: "group_trip", form_type: "trip_registration" });
  await trackOnce("trip_registration_complete", id, { ...params, registration_id: id });
}

export async function trackLeadOnce(id: string, params: Record<string, unknown>): Promise<void> {
  await trackOnce("generate_lead", id, params);
}

export async function trackPurchaseOnce(transactionId: string, params: Record<string, unknown>): Promise<void> {
  await trackOnce("purchase", transactionId, { ...params, transaction_id: transactionId });
}

// Stripe.js exposes amount, not amount_received. Both instrumented flows use
// server-priced, automatic-capture intents; only succeeded is a completed charge.
type SuccessfulPayment = { id: string; status: string; amount: number; currency: string; livemode: boolean };
export async function trackSuccessfulPayment(payment: SuccessfulPayment, params: Record<string, unknown> = {}): Promise<void> {
  if (payment.status !== "succeeded" || !payment.livemode || !payment.id || payment.amount <= 0) return;
  await trackPurchaseOnce(payment.id, { ...params, value: payment.amount / 100, currency: payment.currency.toUpperCase() });
}

// Acceptance starts measurement now; previously blocked conversions are not replayed.
export function syncAnalyticsRoute(): void {
  const w = window as W;
  w["ga-disable-G-PSD3RNQKRH"] = !isPublicAnalyticsPath(window.location.pathname)
    || window.location.hostname !== "app.crestwelltravels.com" || readChoice("analytics") === "denied";
  void trackPageView();
}
onConsentChange(syncAnalyticsRoute);
supabase.auth.onAuthStateChange((_event, session) => {
  if (session) (window as W)["ga-disable-G-PSD3RNQKRH"] = true;
});
