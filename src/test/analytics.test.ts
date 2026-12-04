import { beforeEach, describe, expect, it, vi } from "vitest";

const controls = vi.hoisted(() => ({ allowed: true, session: false }));
vi.mock("@/lib/consent", () => ({ canTrack: vi.fn(async () => controls.allowed), readChoice: vi.fn(() => controls.allowed ? "granted" : "denied"), onConsentChange: vi.fn(() => () => {}) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: controls.session ? {} : null }, error: null })), onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })) } } }));

type TestWindow = Window & { gtag?: ReturnType<typeof vi.fn>; dataLayer?: unknown[] };
let analytics: typeof import("@/lib/analytics");
const eventNames = () => (window as TestWindow).gtag?.mock.calls.filter((c) => c[0] === "event").map((c) => c[1]);

beforeEach(async () => {
  vi.resetModules();
  controls.allowed = true;
  controls.session = false;
  localStorage.clear();
  document.head.innerHTML = "";
  vi.stubGlobal("location", new URL("https://app.crestwelltravels.com/group/abc/book"));
  Object.defineProperty(window, "location", { configurable: true, value: new URL("https://app.crestwelltravels.com/group/abc/book") });
  (window as TestWindow).gtag = vi.fn();
  analytics = await import("@/lib/analytics");
});

describe("CTS GA4 success events", () => {
  it("uses the exact configured registration and signup names once per saved registration", async () => {
    await Promise.all([analytics.trackRegistrationOnce("registration-1", {}), analytics.trackRegistrationOnce("registration-1", {})]);
    await analytics.trackRegistrationOnce("registration-1", {});
    expect(eventNames()).toEqual(["sign_up", "trip_registration_complete"]);
  });
  it("does not count registration without a saved identifier", async () => {
    await analytics.trackRegistrationOnce("", {});
    expect(eventNames()).toEqual([]);
  });
  it("counts a succeeded live deposit using the exact received amount and canonical payment id", async () => {
    await analytics.trackSuccessfulPayment({ id: "pi_deposit", status: "succeeded", amount: 50000, currency: "usd", livemode: true }, { value: 1190, transaction_id: "wrong" });
    expect(eventNames()).toEqual(["purchase"]);
    const call = (window as TestWindow).gtag?.mock.calls.find((c) => c[1] === "purchase");
    expect(call?.[2]).toMatchObject({ value: 500, currency: "USD", transaction_id: "pi_deposit" });
  });
  it.each(["processing", "requires_payment_method", "canceled"])("does not count %s as a purchase", async (status) => {
    await analytics.trackSuccessfulPayment({ id: "pi_pending", status, amount: 50000, currency: "usd", livemode: true });
    expect(eventNames()).toEqual([]);
  });
  it("does not count a test-mode payment", async () => {
    await analytics.trackSuccessfulPayment({ id: "pi_test", status: "succeeded", amount: 25000, currency: "usd", livemode: false });
    expect(eventNames()).toEqual([]);
  });
  it("does not count a zero-received payment", async () => {
    await analytics.trackSuccessfulPayment({ id: "pi_zero", status: "succeeded", amount: 0, currency: "usd", livemode: true });
    expect(eventNames()).toEqual([]);
  });
  it("deduplicates one PaymentIntent across deposit and installment paths and document reloads", async () => {
    await analytics.trackPurchaseOnce("pi_shared", { value: 250 });
    vi.resetModules();
    const reloaded = await import("@/lib/analytics");
    await reloaded.trackPurchaseOnce("pi_shared", { value: 250 });
    expect(eventNames()).toEqual(["purchase"]);
  });
  it("emits generate_lead once per saved advisor-review request", async () => {
    await analytics.trackLeadOnce("lead-1", {});
    await analytics.trackLeadOnce("lead-1", {});
    expect(eventNames()).toEqual(["generate_lead"]);
  });
  it("blocks rejected analytics without consuming the transaction id", async () => {
    controls.allowed = false;
    await analytics.trackPurchaseOnce("pi_later", {});
    expect(eventNames()).toEqual([]);
    expect(localStorage.getItem("ga_purchase_pi_later")).toBeNull();
    controls.allowed = true;
    await analytics.trackPurchaseOnce("pi_later", {});
    expect(eventNames()).toEqual(["purchase"]);
  });
  it("excludes authenticated CRM traffic even on a public booking page", async () => {
    controls.session = true;
    await analytics.trackRegistrationOnce("staff-registration", {});
    expect(eventNames()).toEqual([]);
    expect(document.querySelector('script[src*="googletagmanager"]')).toBeNull();
  });
  it("excludes the manual internal-traffic browser marker", async () => {
    localStorage.setItem("cts_internal", "1");
    await analytics.trackPurchaseOnce("internal", {});
    expect(eventNames()).toEqual([]);
  });
  it("excludes development and preview hosts", async () => {
    Object.defineProperty(window, "location", { configurable: true, value: new URL("http://localhost:8080/group/test/book") });
    await analytics.trackPurchaseOnce("development", {});
    expect(eventNames()).toEqual([]);
  });
  it("disables an already loaded Google tag immediately on withdrawal", async () => {
    await analytics.trackPageView();
    controls.allowed = false;
    analytics.syncAnalyticsRoute();
    expect((window as Window & { "ga-disable-G-PSD3RNQKRH"?: boolean })["ga-disable-G-PSD3RNQKRH"]).toBe(true);
    await analytics.trackPurchaseOnce("withdrawn", {});
    expect(eventNames()).toEqual([]);
  });
  it("excludes private CRM routes", async () => {
    Object.defineProperty(window, "location", { configurable: true, value: new URL("https://app.crestwelltravels.com/trips/private") });
    await analytics.trackPurchaseOnce("private", {});
    expect(eventNames()).toEqual([]);
  });
  it("initializes one tag and does not hand-send duplicate page_view events", async () => {
    await Promise.all([analytics.trackPageView(), analytics.trackPageView()]);
    expect(document.querySelectorAll('script[src*="gtag/js"]')).toHaveLength(1);
    expect((window as TestWindow).gtag?.mock.calls.filter((c) => c[0] === "config")).toHaveLength(1);
    expect(eventNames()).toEqual([]);
  });
  it("retains original campaign parameters but strips payment payloads and private reservation tokens", () => {
    const safe = analytics.safeAnalyticsUrl("https://app.crestwelltravels.com/group/private-token/reservation/private-id?utm_source=google&utm_campaign=cruise&gclid=click&d=secret&email=guest&payment_intent_client_secret=secret#private");
    expect(safe).toBe("https://app.crestwelltravels.com/group/trip/reservation/guest?utm_source=google&utm_campaign=cruise&gclid=click");
  });
});