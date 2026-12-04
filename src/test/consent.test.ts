import { beforeEach, expect, it, vi } from "vitest";
type ConsentWindow = Window & { gtag?: ReturnType<typeof vi.fn> };
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: false });
  (window as ConsentWindow).gtag = vi.fn();
  vi.stubGlobal("location", { hostname: "localhost" });
  // jsdom's older AbortSignal lacks the browser timeout API.
  vi.stubGlobal("AbortSignal", { timeout: () => new AbortController().signal });
});

it("waits for analytics acceptance in Canada and blocks on withdrawal", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "h=localhost\nloc=CA\n" })));
  const consent = await import("@/lib/consent");
  expect(await consent.canTrack("analytics")).toBe(false);
  expect(await consent.needsAnswer(["analytics"])).toBe(true);
  consent.saveChoices({ analytics: "granted" });
  expect(await consent.canTrack("analytics")).toBe(true);
  consent.saveChoices({ analytics: "denied" });
  expect(await consent.canTrack("analytics")).toBe(false);
});

it("fails closed when the region lookup fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  const consent = await import("@/lib/consent");
  expect(await consent.canTrack("analytics")).toBe(false);
  expect(await consent.needsAnswer(["analytics"])).toBe(true);
});

it("allows analytics without a banner in the US until refusal", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "h=localhost\nloc=US\n" })));
  const consent = await import("@/lib/consent");
  expect(await consent.canTrack("analytics")).toBe(true);
  expect(await consent.needsAnswer(["analytics"])).toBe(false);
  consent.saveChoices({ analytics: "denied" });
  expect(await consent.canTrack("analytics")).toBe(false);
});

it("GPC overrides a saved acceptance without prompting", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "h=localhost\nloc=CA\n" })));
  const consent = await import("@/lib/consent");
  consent.saveChoices({ analytics: "granted" });
  Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
  expect(await consent.canTrack("analytics")).toBe(false);
  expect(await consent.needsAnswer(["analytics"])).toBe(false);
});

it("analytics acceptance does not grant advertising permission", async () => {
  const consent = await import("@/lib/consent");
  consent.saveChoices({ analytics: "granted" });
  expect(consent.readChoice("advertising")).toBeNull();
  expect((window as ConsentWindow).gtag?.mock.calls).toContainEqual(["consent", "update", { analytics_storage: "granted" }]);
});