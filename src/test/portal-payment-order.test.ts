import { describe, it, expect } from "vitest";
import { orderPortalPayments } from "@/lib/portalPaymentOrder";

describe("portal payment order", () => {
  it("puts an unpaid deposit first even if dated later", () => {
    const r = orderPortalPayments([
      { id: "i1", payment_type: "installment", status: "pending", due_date: "2027-01-01" },
      { id: "d", payment_type: "deposit", status: "pending", due_date: "2027-02-01" },
    ]);
    expect(r[0].id).toBe("d");
  });
  it("paid deposit falls back to date order", () => {
    const r = orderPortalPayments([
      { id: "i1", payment_type: "installment", status: "pending", due_date: "2027-01-01" },
      { id: "d", payment_type: "deposit", status: "paid", due_date: "2027-02-01" },
    ]);
    expect(r[0].id).toBe("i1");
  });
});
