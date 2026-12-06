export interface ResortBookingSelection {
  userId: string;
  subTripId: string;
  hotelName: string;
  roomName: string;
  dateLabel: string;
  guestNames: string[];
  quotedTotal: number;
}

/**
 * Turns the guest's room selection into an advisor-review booking. The
 * proposal price is already the whole room total, so party size must not
 * multiply it. Until the advisor confirms supplier economics, the estimate
 * is carried at cost and sell equally rather than inventing a profit.
 */
export function buildResortBooking(selection: ResortBookingSelection) {
  const total = Math.round((Number(selection.quotedTotal) + Number.EPSILON) * 100) / 100;
  if (!Number.isFinite(total) || total < 0) throw new Error("Invalid resort selection total");

  const description = `${selection.hotelName} — ${selection.roomName} · ${selection.dateLabel} · ${selection.guestNames.join(", ")} · Advisor review required`;

  return {
    booking: {
      user_id: selection.userId,
      trip_id: selection.subTripId,
      confirmation_number: `GRP-${selection.subTripId.substring(0, 8).toUpperCase()}`,
      status: "pending",
      gross_sales: total,
      total_price: total,
      net_sales: 0,
      commissionable_amount: 0,
      commission_revenue: 0,
      supplier_payout: total,
      pricing_mode: "net",
      source: "native",
    },
    marginLine: {
      line_type: "hotel",
      description,
      source: "manual",
      quantity: 1,
      unit_cost: total,
      unit_sell: total,
      is_pass_through: false,
      sort_order: 0,
      deposit_amount: 0,
    },
  };
}
