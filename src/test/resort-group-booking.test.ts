import { describe, expect, it } from "vitest";
import { buildResortBooking, buildResortPaymentSchedule } from "../../supabase/functions/group-signup/resort-booking";

const selection = {
  userId: "agent-1",
  subTripId: "b63f378c-e1a4-4c86-b587-4e2c78da6ae7",
  hotelName: "Hyatt Zilara Cancun",
  roomName: "Double Oceanfront Suite",
  dateLabel: "March 18–21, 2027",
  guestNames: ["Timothy Crestwell", "Maxine Johnson"],
  quotedTotal: 2942,
};

describe("resort proposal booking import", () => {
  it("uses the selected whole-room price without multiplying by guests", () => {
    const { booking, marginLine } = buildResortBooking(selection);

    expect(booking.trip_id).toBe(selection.subTripId);
    expect(booking.status).toBe("pending");
    expect(booking.total_price).toBe(2942);
    expect(booking.gross_sales).toBe(2942);
    expect(marginLine.quantity).toBe(1);
    expect(marginLine.unit_sell).toBe(2942);
  });

  it("does not invent commission or profit before advisor review", () => {
    const { booking, marginLine } = buildResortBooking(selection);

    expect(booking.net_sales).toBe(0);
    expect(booking.commissionable_amount).toBe(0);
    expect(booking.commission_revenue).toBe(0);
    expect(marginLine.unit_cost).toBe(marginLine.unit_sell);
  });

  it("carries the selected resort, room, dates and guest names", () => {
    const { marginLine } = buildResortBooking(selection);

    expect(marginLine.line_type).toBe("hotel");
    expect(marginLine.description).toContain("Hyatt Zilara Cancun");
    expect(marginLine.description).toContain("Double Oceanfront Suite");
    expect(marginLine.description).toContain("March 18–21, 2027");
    expect(marginLine.description).toContain("Timothy Crestwell, Maxine Johnson");
  });

  it("rejects invalid prices", () => {
    expect(() => buildResortBooking({ ...selection, quotedTotal: -1 })).toThrow("Invalid resort selection total");
    expect(() => buildResortBooking({ ...selection, quotedTotal: Number.NaN })).toThrow("Invalid resort selection total");
  });

  it("puts the configured $735.50 deposit before the $2,206.50 balance", () => {
    const payments = buildResortPaymentSchedule({
      quotedTotal: 2942,
      depositRequired: true,
      depositAmount: 735.50,
      depositDueDate: "2026-12-13",
      finalPaymentDueDate: "2027-03-18",
    });

    expect(payments).toEqual([
      { amount: 735.50, due_date: "2026-12-13", payment_type: "deposit", details: "Room request deposit" },
      { amount: 2206.50, due_date: "2027-03-18", payment_type: "final_balance", details: "Remaining balance after deposit" },
    ]);
  });

  it("keeps one full balance when no deposit is configured", () => {
    const payments = buildResortPaymentSchedule({
      quotedTotal: 2942,
      depositRequired: false,
      depositAmount: 0,
      depositDueDate: "2026-12-13",
      finalPaymentDueDate: "2027-03-18",
    });

    expect(payments).toEqual([
      { amount: 2942, due_date: "2027-03-18", payment_type: "final_balance", details: "Room balance" },
    ]);
  });
});
