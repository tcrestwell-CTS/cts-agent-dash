/** Client portal: an unpaid deposit always shows first; everything else keeps date order. */
export function isUnpaidDeposit(p: { payment_type?: string | null; status?: string | null }) {
  return p.payment_type === "deposit" && p.status !== "paid" && p.status !== "cancelled" && p.status !== "refunded";
}

export function orderPortalPayments<T extends { payment_type?: string | null; status?: string | null; due_date?: string | null; payment_date?: string | null }>(payments: T[]): T[] {
  const time = (p: T) => {
    const d = p.due_date || p.payment_date;
    const t = d ? new Date(d).getTime() : NaN;
    return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t;
  };
  return [...payments].sort((a, b) => {
    const da = isUnpaidDeposit(a) ? 0 : 1;
    const db = isUnpaidDeposit(b) ? 0 : 1;
    return da !== db ? da - db : time(a) - time(b);
  });
}
