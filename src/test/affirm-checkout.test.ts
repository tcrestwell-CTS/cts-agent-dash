import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAffirmVcnCheckoutData } from "@/lib/affirmCheckout";
import { notifyAffirmCardReady } from "@/lib/affirmCompletion";

const client = {
  first_name: "Katelyn",
  last_name: "Wamsley",
  email: "katelyn@example.com",
  phone: "843-555-0100",
  address_line_1: "100 Test Street",
  address_city: "Charleston",
  address_state: "SC",
  address_zip_code: "29401",
  address_country: "United States",
};

beforeEach(() => vi.unstubAllGlobals());

describe("Affirm checkout", () => {
  it("requires a billing address before opening checkout", () => {
    const result = buildAffirmVcnCheckoutData({ amount: 651.25, orderId: "payment-1", client: { ...client, address_line_1: null } });
    expect(result).toEqual({ ok: false, error: "Affirm needs your billing address before checkout can start." });
  });

  it("builds a $651.25 VCN travel checkout", () => {
    const result = buildAffirmVcnCheckoutData({ amount: 651.25, orderId: "payment-1", tripName: "Wamsley Bridal Party", client });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.checkoutData.total).toBe(65125);
    expect(result.checkoutData.merchant).toMatchObject({ use_vcn: true, user_confirmation_url_action: "POST" });
    expect(result.checkoutData.metadata).toMatchObject({ shipping_type: "travel_service" });
  });
});

describe("Affirm completion", () => {
  it("does not report completion without Affirm's card reference", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(notifyAffirmCardReady({ paymentId: "payment-1", checkoutId: null, headers: {} })).rejects.toThrow("virtual card reference");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("surfaces a failed advisor notification instead of reporting success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Unauthorized" }) }));
    await expect(notifyAffirmCardReady({ paymentId: "payment-1", checkoutId: "checkout-1", headers: {} })).rejects.toThrow("Unauthorized");
  });

  it("saves the approved card reference for the selected payment", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal("fetch", fetcher);
    await notifyAffirmCardReady({ paymentId: "payment-1", checkoutId: "checkout-1", headers: { "x-portal-token": "test" } });
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/create-virtual-card"), expect.objectContaining({
      method: "POST",
      headers: { "x-portal-token": "test" },
      body: JSON.stringify({ paymentId: "payment-1", method: "affirm", affirmCheckoutId: "checkout-1" }),
    }));
  });
});
