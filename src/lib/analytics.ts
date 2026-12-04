// GA4 for the PUBLIC group-trip pages only (/group/...).
// The rest of this app is the authenticated agent portal with client data, so the
// Google tag is deliberately never loaded there. Uses the same GA4 property as
// crestwellgetaways.com (G-PSD3RNQKRH) with cross-domain linking so a visitor who
// clicks from the website to a group page stays one session.

const GA_ID = "G-PSD3RNQKRH";
const LINKER_DOMAINS = ["crestwellgetaways.com", "www.crestwellgetaways.com", "app.crestwelltravels.com"];

type W = Window & { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void };
let loaded = false;

function onPublicGroupPage(): boolean {
  return typeof window !== "undefined" && window.location.pathname.startsWith("/group/");
}

function load(): boolean {
  if (!onPublicGroupPage()) return false;
  const w = window as W;
  if (loaded) return true;
  loaded = true;
  w.dataLayer = w.dataLayer || [];
  w.gtag = function () { (w.dataLayer as unknown[]).push(arguments); };
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  document.head.appendChild(s);
  w.gtag("js", new Date());
  const cfg: Record<string, unknown> = { send_page_view: false, linker: { domains: LINKER_DOMAINS, accept_incoming: true } };
  // Label internal testing and non-production traffic so a GA4 "Internal traffic" rule (traffic_type = internal) can filter it.
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get("cts_internal") === "1") localStorage.setItem("cts_internal", "1");
    if (q.get("cts_internal") === "0") localStorage.removeItem("cts_internal");
    const prod = /(^|\.)crestwelltravels\.com$/.test(window.location.hostname);
    if (localStorage.getItem("cts_internal") === "1" || !prod) cfg.traffic_type = "internal";
  } catch { /* storage unavailable: leave unlabelled */ }
  w.gtag("config", GA_ID, cfg);
  return true;
}

export function trackPageView(): void {
  if (!load()) return;
  (window as W).gtag!("event", "page_view", {
    page_location: window.location.href,
    page_path: window.location.pathname,
    page_title: document.title,
  });
}

export function track(event: string, params: Record<string, unknown> = {}): void {
  if (!load()) return;
  (window as W).gtag!("event", event, params);
}

/** Fire a purchase at most once per transaction (survives refreshes). */
export function trackPurchaseOnce(transactionId: string, params: Record<string, unknown>): void {
  if (!transactionId) return;
  const key = `ga_purchase_${transactionId}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch { /* storage unavailable: still send once per page view */ }
  track("purchase", { transaction_id: transactionId, ...params });
}
