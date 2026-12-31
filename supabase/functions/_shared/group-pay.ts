// Shared rules for public group pay pages (e.g. a per-person tour share).
// The amount is always price x people from the saved page settings; nothing
// the browser sends can change it.

export const APP_BASE_URL = "https://app.crestwelltravels.com";
export const GROUP_TOUR_PAYMENT_TYPE = "group_tour";

export type GroupPayPage = {
  id: string;
  trip_id: string;
  title: string;
  description?: string | null;
  price_per_person_cents: number;
  max_people: number;
  rsvp_section_id?: string | null;
  organizer_email?: string | null;
  qr_image_path?: string | null;
  active: boolean;
};

export type TourPayment = { name: string; email: string; people: number | null; amount: number; date: string };
export type TourRsvp = { name: string; email: string; party_size: number; attending: boolean };

export function payUrl(token: string): string {
  return `${APP_BASE_URL}/group/${encodeURIComponent(token)}/pay`;
}

/** Whole number of people between 1 and the page maximum, otherwise null. */
export function parsePeople(value: unknown, maxPeople: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 1 || value > maxPeople) return null;
  return value;
}

/** Flat price x people. No card fee is added. */
export function tourAmountCents(pricePerPersonCents: number, people: number): number {
  return pricePerPersonCents * people;
}

export function normalizeEmail(value: unknown): string {
  const email = String(value ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 320 ? email : "";
}

/** Guests who said yes and have no payment under the same email (one entry per email). */
export function unpaidRsvps(rsvps: TourRsvp[], payments: Pick<TourPayment, "email">[]): TourRsvp[] {
  const paid = new Set(payments.map((p) => normalizeEmail(p.email)).filter(Boolean));
  const seen = new Set<string>();
  const out: TourRsvp[] = [];
  for (const r of rsvps) {
    const email = normalizeEmail(r.email);
    if (!r.attending || !email || paid.has(email) || seen.has(email)) continue;
    seen.add(email);
    out.push({ ...r, email });
  }
  return out;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string
  ));
}

export function usd(amount: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

const cell = 'style="padding:6px 10px;border-bottom:1px solid #e5e7eb;text-align:left;font-size:14px"';

export function buildReport(opts: {
  title: string; tripName: string; payments: TourPayment[]; rsvps: TourRsvp[]; reportDate: string;
}): { subject: string; html: string; total: number; unpaid: TourRsvp[] } {
  const total = Math.round(opts.payments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const people = opts.payments.reduce((s, p) => s + (p.people ?? 0), 0);
  const unpaid = unpaidRsvps(opts.rsvps, opts.payments);
  const paidRows = opts.payments.length
    ? opts.payments.map((p) =>
      `<tr><td ${cell}>${escapeHtml(p.name)}</td><td ${cell}>${p.people ?? "-"}</td><td ${cell}>${usd(p.amount)}</td><td ${cell}>${escapeHtml(p.date)}</td></tr>`
    ).join("")
    : `<tr><td ${cell} colspan="4">No payments yet.</td></tr>`;
  const unpaidRows = unpaid.length
    ? unpaid.map((r) => `<tr><td ${cell}>${escapeHtml(r.name)}</td><td ${cell}>${r.party_size}</td></tr>`).join("")
    : `<tr><td ${cell} colspan="2">Everyone who RSVP'd yes has paid.</td></tr>`;
  const html = `<div style="font-family:Arial,sans-serif;color:#17273d;max-width:640px">
<h2 style="margin:0 0 4px">${escapeHtml(opts.title)}: payment update</h2>
<p style="margin:0 0 16px;color:#52606d">${escapeHtml(opts.tripName)} · ${escapeHtml(opts.reportDate)}</p>
<p style="font-size:16px"><strong>Total collected: ${usd(total)}</strong> from ${opts.payments.length} payment(s) covering ${people} people.</p>
<h3 style="margin:20px 0 6px">Who has paid</h3>
<table style="border-collapse:collapse;width:100%"><tr><th ${cell}>Name</th><th ${cell}>People</th><th ${cell}>Amount</th><th ${cell}>Date</th></tr>${paidRows}</table>
<h3 style="margin:20px 0 6px">RSVP'd yes, not paid yet</h3>
<table style="border-collapse:collapse;width:100%"><tr><th ${cell}>Name</th><th ${cell}>Party size</th></tr>${unpaidRows}</table>
<p style="margin-top:16px;font-size:12px;color:#52606d">Guests are matched by email address. Someone who paid with a different email, or whose share was paid by another guest, can still appear as not paid.</p>
</div>`;
  return { subject: `${opts.title}: ${usd(total)} collected (${opts.reportDate})`, html, total, unpaid };
}

export function buildInvite(opts: {
  guestName: string; title: string; tripName: string; pricePerPersonCents: number;
  link: string; qrUrl?: string | null; agencyName: string;
}): { subject: string; html: string } {
  const price = usd(opts.pricePerPersonCents / 100);
  const qr = opts.qrUrl
    ? `<p><a href="${escapeHtml(opts.link)}"><img src="${escapeHtml(opts.qrUrl)}" width="180" height="180" alt="QR code for the payment page" style="border:1px solid #e5e7eb;border-radius:8px"></a></p>`
    : "";
  const html = `<div style="font-family:Arial,sans-serif;color:#17273d;max-width:560px">
<p>Hello ${escapeHtml(opts.guestName)},</p>
<p>Thank you for your RSVP to the ${escapeHtml(opts.title)} during ${escapeHtml(opts.tripName)}. The cost is <strong>${price} per person</strong>, and you can now pay your share securely by card.</p>
<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;background:#17273d;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none">Pay ${price} per person</a></p>
${qr}
<p style="font-size:13px;color:#52606d">Or open this link: ${escapeHtml(opts.link)}</p>
<p>${escapeHtml(opts.agencyName)}</p>
</div>`;
  return { subject: `${opts.title}: pay your ${price} per person share`, html };
}

/** Paid tour payments (net of refunds) and yes-RSVPs for one pay page. */
// deno-lint-ignore no-explicit-any
export async function loadTourData(admin: any, page: { id: string; trip_id: string; rsvp_section_id?: string | null }) {
  const { data: paid } = await admin
    .from('trip_payments')
    .select('id, amount, refunded_amount, payment_date, payer_name, payer_email, stripe_payment_intent_id')
    .eq('trip_id', page.trip_id)
    .eq('payment_type', GROUP_TOUR_PAYMENT_TYPE)
    .eq('status', 'paid')
    .order('payment_date', { ascending: true })
    .order('id', { ascending: true });
  const { data: checkouts } = await admin
    .from('checkout_payments')
    .select('stripe_payment_intent_id, people_count')
    .eq('group_pay_page_id', page.id);
  const peopleByPi = new Map<string, number | null>((checkouts ?? []).map((c: any) => [c.stripe_payment_intent_id, c.people_count]));
  const payments: TourPayment[] = (paid ?? []).map((p: any) => ({
    name: p.payer_name || 'Unknown',
    email: p.payer_email || '',
    people: peopleByPi.get(p.stripe_payment_intent_id) ?? null,
    amount: Math.round((Number(p.amount) - Number(p.refunded_amount || 0)) * 100) / 100,
    date: p.payment_date || '',
  })).filter((p: TourPayment) => p.amount > 0);

  let rsvps: TourRsvp[] = [];
  if (page.rsvp_section_id) {
    const { data } = await admin
      .from('event_rsvps')
      .select('name, email, party_size, attending')
      .eq('trip_id', page.trip_id)
      .eq('section_id', page.rsvp_section_id)
      .eq('attending', true)
      .order('created_at', { ascending: true });
    rsvps = data ?? [];
  }
  return { payments, rsvps };
}
