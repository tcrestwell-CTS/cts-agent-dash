import { describe, expect, it } from "vitest";
import { allowsDirectCardPayment } from "@/lib/portalPaymentMethods";

describe("portal payment methods", () => {
  it("removes direct card checkout when an advisor turns it off", () => {
    expect(allowsDirectCardPayment({ allow_card_payment: false })).toBe(false);
  });

  it.each([true, null, undefined])("keeps direct card checkout for allow_card_payment=%s", (value) => {
    expect(allowsDirectCardPayment({ allow_card_payment: value })).toBe(true);
  });

  it("keeps the legacy default when no setting exists", () => {
    expect(allowsDirectCardPayment(undefined)).toBe(true);
  });
});
