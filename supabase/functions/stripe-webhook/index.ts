// supabase/functions/stripe-webhook/index.ts
// Ingests Stripe events into stripe_webhook_events + stripe_payments/refunds/disputes/payouts
// Idempotency: stripe_event_id must be unique — duplicate events are silently ignored
//
// ARCHITECTURE: This webhook NEVER writes to QBO directly.
// It only mutates CRM rows (trip_payments, loan_payment_schedules, stripe_payments).
// Marking a CRM row paid fires DB triggers → qbo-sync-trigger → QBO push.
// QBO is downstream-only; the CRM is the single system of record.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@14.21.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { logPaymentAttempt } from "../_shared/payment-ip-log.ts";
import { AsyncLocalStorage } from "node:async_hooks";

// Dual-account support: each request gets its own Stripe client, chosen by
// whichever webhook secret verified the signature (NEW client account first,
// then the legacy account). The `stripe` proxy below resolves to the
// per-request client so existing helper functions stay unchanged.
const STRIPE_API_VERSION = "2024-06-20" as const;
const makeStripe = (key: string) => new Stripe(key, { apiVersion: STRIPE_API_VERSION });
const requestStripe = new AsyncLocalStorage<Stripe>();
const stripe = new Proxy({} as Stripe, {
  get(_t, prop) {
    const client = requestStripe.getStore();
    if (!client) throw new Error("Stripe client not initialised for this request");
    return (client as any)[prop];
  },
});

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET")!;
const WEBHOOK_SECRET_CLIENT = Deno.env.get("STRIPE_WEBHOOK_SECRET_CLIENT");

const log = (step: string, data?: unknown) =>
  console.log(`[stripe-webhook] ${step}`, data ? JSON.stringify(data) : "");

async function markProcessed(eventId: string, error?: string) {
  await supabase
    .from("stripe_webhook_events")
    .update({
      processed: true,
      processed_at: new Date().toISOString(),
      ...(error ? { error } : {}),
    })
    .eq("stripe_event_id", eventId);
}

async function sendToDeadLetter(eventType: string, payload: unknown, error: string) {
  await supabase.from("recon_dead_letter_queue").insert({
    source_system: "stripe",
    event_type: eventType,
    payload,
    error_message: error,
    retry_count: 0,
    status: "failed",
  });
}

async function processPaymentIntentSucceeded(pi: Stripe.PaymentIntent) {
  log("processing payment_intent.succeeded", { id: pi.id });

  let stripeFee = 0;
  let chargeId = "";
  if (pi.latest_charge) {
    chargeId = typeof pi.latest_charge === "string"
      ? pi.latest_charge
      : pi.latest_charge.id;

    try {
      const charge = await stripe.charges.retrieve(chargeId, {
        expand: ["balance_transaction"],
      });
      const bt = charge.balance_transaction as Stripe.BalanceTransaction;
      if (bt?.fee) stripeFee = bt.fee / 100;
    } catch (e) {
      log("could not retrieve charge fee", e);
    }
  }

  const grossAmount = pi.amount / 100;
  const netAmount = grossAmount - stripeFee;
  const invoiceNumber = pi.metadata?.invoice_number || null;

  let crmBookingId = null;
  let crmClientId = null;
  if (invoiceNumber) {
    const { data: booking } = await supabase
      .from("bookings")
      .select("id, client_id")
      .or(`confirmation_number.eq.${invoiceNumber},id.eq.${invoiceNumber}`)
      .maybeSingle();

    if (booking) {
      crmBookingId = booking.id;
      crmClientId = booking.client_id;
      log("matched to CRM booking", { bookingId: crmBookingId });
    }
  }

  const { error } = await supabase.from("stripe_payments").upsert(
    {
      stripe_payment_intent_id: pi.id,
      stripe_charge_id: chargeId || null,
      stripe_customer_id: typeof pi.customer === "string" ? pi.customer : null,
      invoice_number: invoiceNumber,
      crm_booking_id: crmBookingId,
      crm_client_id: crmClientId,
      gross_amount: grossAmount,
      stripe_fee: stripeFee,
      net_amount: netAmount,
      currency: pi.currency,
      status: "succeeded",
      payment_method: pi.metadata?.payment_method || null,
      customer_email: pi.receipt_email || null,
      customer_name: pi.shipping?.name || null,
      stripe_created_at: new Date(pi.created * 1000).toISOString(),
      raw_payload: pi as unknown as Record<string, unknown>,
    },
    { onConflict: "stripe_payment_intent_id" }
  );

  if (error) throw new Error(`stripe_payments upsert failed: ${error.message}`);
  log("stripe_payments upserted", { id: pi.id });

  const { error: checkoutUpdateError } = await supabase
    .from("checkout_payments")
    .update({
      status: "succeeded",
      stripe_customer_id: typeof pi.customer === "string" ? pi.customer : null,
    })
    .eq("stripe_payment_intent_id", pi.id);
  if (checkoutUpdateError) {
    throw new Error(`checkout_payments status update failed: ${checkoutUpdateError.message}`);
  }
  log("checkout_payments synced", { payment_intent_id: pi.id });

  // ── CRM routing by metadata.payment_type ─────────────────────────────────
  await routePaymentToCrm(pi, stripeFee);
}

/**
 * Routes a successful Stripe PaymentIntent to the appropriate CRM row.
 * Reads pi.metadata.payment_type ("trip_installment" | "loan_repayment").
 * For subscription-driven invoices (loan autopay), falls back to subscription metadata.
 */
/**
 * Group booking wizard deposit (metadata.payment_type = "group_deposit").
 * Idempotent: only acts while the group_booking is still pending_payment.
 * Writes a paid trip_payments row on the sub-trip so QBO/reminders/recon
 * treat it like any other client payment, and confirms the booking.
 */
async function applyGroupDeposit(pi: Stripe.PaymentIntent, meta: Record<string, string>, stripeFee: number) {
  const gbId = meta.group_booking_id;
  if (!gbId) { log("group_deposit missing group_booking_id", { id: pi.id }); return; }
  const { data: gb, error } = await supabase
    .from("group_bookings")
    .select("id, status, user_id, sub_trip_id, booking_id, group_signup_id, contact_first_name, contact_last_name, contact_email")
    .eq("id", gbId)
    .maybeSingle();
  if (error) throw new Error(`group_bookings lookup failed: ${error.message}`);
  if (!gb || !gb.sub_trip_id) { log("group_deposit booking not found", { gbId }); return; }

  const { data: claimed, error: claimErr } = await supabase
    .from("group_bookings")
    .update({ status: "deposit_paid", paid_at: new Date().toISOString() })
    .eq("id", gbId)
    .in("status", ["pending_payment", "payment_failed"])
    .select("id");
  if (claimErr) throw new Error(`group_bookings update failed: ${claimErr.message}`);
  if (!claimed || claimed.length === 0) { log("group_deposit already applied", { gbId }); return; }

  const paymentDate = new Date(pi.created * 1000).toISOString().split("T")[0];
  const { data: tp, error: tpErr } = await supabase
    .from("trip_payments")
    .insert({
      user_id: gb.user_id,
      trip_id: gb.sub_trip_id,
      booking_id: gb.booking_id,
      amount: pi.amount / 100,
      payment_date: paymentDate,
      payment_type: "deposit",
      payment_method: "stripe",
      status: "paid",
      details: "Group booking deposit",
      stripe_payment_intent_id: pi.id,
      stripe_fee: stripeFee > 0 ? stripeFee : null,
      payer_name: `${gb.contact_first_name} ${gb.contact_last_name ?? ""}`.trim(),
      payer_email: gb.contact_email,
    })
    .select("id")
    .single();
  if (tpErr) throw new Error(`group deposit trip_payments insert failed: ${tpErr.message}`);

  await supabase.from("checkout_payments").update({ trip_payment_id: tp.id }).eq("stripe_payment_intent_id", pi.id);
  if (gb.booking_id) await supabase.from("bookings").update({ status: "confirmed" }).eq("id", gb.booking_id);
  if (gb.group_signup_id) await supabase.from("group_signups").update({ status: "deposit_paid" }).eq("id", gb.group_signup_id);
  await supabase.from("agent_notifications").insert({
    user_id: gb.user_id,
    type: "group_booking",
    title: `Group deposit received: ${gb.contact_first_name} ${gb.contact_last_name ?? ""}`.trim(),
    message: `$${(pi.amount / 100).toFixed(2)} deposit paid`,
    trip_id: gb.sub_trip_id,
    trip_payment_id: tp.id,
  });
  log("group_deposit applied", { gbId, trip_payment_id: tp.id });
}

/**
 * Group pay page payment (metadata.payment_type = "group_tour"), e.g. a
 * per-person tour share. Writes one paid trip_payments row on the group trip.
 * Idempotent: a unique index allows one group_tour row per PaymentIntent.
 */
async function applyGroupTourPayment(pi: Stripe.PaymentIntent, meta: Record<string, string>, stripeFee: number) {
  const pageId = meta.group_pay_page_id;
  if (!pageId) { log("group_tour missing group_pay_page_id", { id: pi.id }); return; }
  const { data: page, error } = await supabase
    .from("group_pay_pages")
    .select("id, trip_id, title, trips!inner(user_id)")
    .eq("id", pageId)
    .maybeSingle();
  if (error) throw new Error(`group_pay_pages lookup failed: ${error.message}`);
  if (!page) { log("group_tour pay page not found", { pageId }); return; }

  const people = Number(meta.people_count) || null;
  const { data: tp, error: tpErr } = await supabase
    .from("trip_payments")
    .insert({
      // deno-lint-ignore no-explicit-any
      user_id: (page as any).trips.user_id,
      trip_id: page.trip_id,
      amount: pi.amount / 100,
      payment_date: new Date(pi.created * 1000).toISOString().split("T")[0],
      payment_type: "group_tour",
      payment_method: "stripe",
      status: "paid",
      details: `${page.title}${people ? `, ${people} ${people === 1 ? "person" : "people"}` : ""}`,
      notes: meta.booking_ref ? `Ref: ${meta.booking_ref}` : null,
      stripe_payment_intent_id: pi.id,
      stripe_fee: stripeFee > 0 ? stripeFee : null,
      payer_name: meta.customer_name || null,
      payer_email: meta.customer_email || pi.receipt_email || null,
    })
    .select("id")
    .single();
  if (tpErr) {
    if (tpErr.code === "23505") { log("group_tour already applied", { id: pi.id }); return; }
    throw new Error(`group tour trip_payments insert failed: ${tpErr.message}`);
  }
  await supabase.from("checkout_payments").update({ trip_payment_id: tp.id }).eq("stripe_payment_intent_id", pi.id);
  log("group_tour applied", { pageId, trip_payment_id: tp.id });
}

async function routePaymentToCrm(pi: Stripe.PaymentIntent, stripeFee = 0) {
  let meta: Record<string, string> = (pi.metadata as Record<string, string>) || {};

  // Subscription invoices: PI metadata is empty — pull from subscription metadata.
  if (!meta.payment_type && pi.invoice) {
    try {
      const invoiceId = typeof pi.invoice === "string" ? pi.invoice : pi.invoice.id;
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const subId = typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id;
      if (subId) {
        const sub = await stripe.subscriptions.retrieve(subId);
        meta = { ...((sub.metadata as Record<string, string>) || {}), ...meta };
      }
    } catch (e) {
      log("subscription metadata lookup failed", e);
    }
  }

  const paymentType = meta.payment_type;
  if (!paymentType) {
    log("no payment_type metadata — falling back to email match", { id: pi.id });
    // Subscription invoices without metadata are almost always loan autopay.
    // Try loan-by-email FIRST when the PI is attached to an invoice; otherwise
    // try loan match as a secondary check after trips below.
    if (pi.invoice) {
      const matched = await tryLoanEmailFallbackMatch(pi);
      if (matched) return;
    }
    await tryEmailFallbackMatch(pi);
    return;
  }

  if (paymentType === "trip_installment") {
    const tripPaymentId = meta.trip_payment_id;
    if (!tripPaymentId) {
      log("trip_installment missing trip_payment_id metadata", { id: pi.id });
      return;
    }
    await applyTripInstallmentPayment(pi, tripPaymentId, stripeFee);
    return;
  }

  if (paymentType === "group_deposit") {
    await applyGroupDeposit(pi, meta, stripeFee);
    return;
  }

  if (paymentType === "group_tour") {
    await applyGroupTourPayment(pi, meta, stripeFee);
    return;
  }

  if (paymentType === "loan_repayment") {
    const loanId = meta.loan_id;
    const installmentNo = meta.installment_no ? Number(meta.installment_no) : null;

    let scheduleId: string | null = null;

    if (loanId && installmentNo != null) {
      const { data: row } = await supabase
        .from("loan_payment_schedules")
        .select("id")
        .eq("loan_application_id", loanId)
        .eq("payment_number", installmentNo)
        .maybeSingle();
      scheduleId = row?.id || null;
    }

    // Subscription autopay flow: no installment_no — pick the next pending installment for this loan.
    if (!scheduleId && loanId) {
      const { data: row } = await supabase
        .from("loan_payment_schedules")
        .select("id")
        .eq("loan_application_id", loanId)
        .eq("status", "pending")
        .order("payment_number", { ascending: true })
        .limit(1)
        .maybeSingle();
      scheduleId = row?.id || null;
    }

    if (!scheduleId) {
      log("loan_repayment could not locate matching schedule", { loanId, installmentNo, pi: pi.id });
      return;
    }

    const { error } = await supabase
      .from("loan_payment_schedules")
      .update({
        status: "paid",
        paid_date: new Date(pi.created * 1000).toISOString().split("T")[0],
        stripe_payment_intent_id: pi.id,
      })
      .eq("id", scheduleId)
      .neq("status", "paid");
    if (error) throw new Error(`loan_payment_schedules paid update failed: ${error.message}`);
    log("loan_payment_schedules marked paid", { schedule_id: scheduleId });
    return;
  }

  log("unknown payment_type — skipping", { paymentType, id: pi.id });
}

/**
 * Shared overpayment handler for trip installments.
 * - Marks the target installment paid.
 * - If the payment exceeds the installment, cascades the overage to the
 *   FINAL installment first, then backward (next-to-final → …) until the
 *   overage is consumed. Fully-covered installments are marked paid with
 *   amount = 0; the last touched one is partially reduced.
 *
 * Returns metadata about what was changed so callers can log / notify.
 */
async function applyTripInstallmentPayment(
  pi: Stripe.PaymentIntent,
  tripPaymentId: string,
  stripeFee = 0,
): Promise<{
  installmentId: string;
  tripId: string | null;
  paidAmount: number;
  installmentAmount: number;
  overpayment: number;
  adjustments: Array<{ id: string; oldAmount: number; newAmount: number; status: string }>;
}> {
  const paymentDate = new Date(pi.created * 1000).toISOString().split("T")[0];
  const paidAmount = pi.amount / 100;

  const { data: target, error: fetchErr } = await supabase
    .from("trip_payments")
    .select("id, amount, trip_id, status")
    .eq("id", tripPaymentId)
    .maybeSingle();
  if (fetchErr) throw new Error(`trip_payments lookup failed: ${fetchErr.message}`);
  if (!target) {
    log("applyTripInstallmentPayment: target not found", { tripPaymentId, pi: pi.id });
    return { installmentId: tripPaymentId, tripId: null, paidAmount, installmentAmount: 0, overpayment: 0, adjustments: [] };
  }

  const installmentAmount = Number(target.amount) || 0;
  const overpayment = Math.max(0, +(paidAmount - installmentAmount).toFixed(2));

  const { error: payErr } = await supabase
    .from("trip_payments")
    .update({
      status: "paid",
      payment_date: paymentDate,
      stripe_payment_intent_id: pi.id,
      // Stamp actual Stripe fee so qbo-sync-trigger uses real fee in JE
      stripe_fee: stripeFee > 0 ? stripeFee : null,
    })
    .eq("id", tripPaymentId)
    .neq("status", "paid"); // idempotent
  if (payErr) throw new Error(`trip_payments paid update failed: ${payErr.message}`);

  const adjustments: Array<{ id: string; oldAmount: number; newAmount: number; status: string }> = [];
  if (overpayment > 0 && target.trip_id) {
    const { data: others } = await supabase
      .from("trip_payments")
      .select("id, amount, due_date, created_at")
      .eq("trip_id", target.trip_id)
      .eq("status", "pending")
      .neq("id", tripPaymentId)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });

    const targets = (others || []).slice().reverse(); // final installment first
    let remainingCredit = overpayment;
    for (const row of targets) {
      if (remainingCredit <= 0) break;
      const amt = Number(row.amount) || 0;
      if (remainingCredit >= amt) {
        await supabase
          .from("trip_payments")
          .update({
            amount: 0,
            status: "paid",
            payment_date: paymentDate,
            notes: `Covered by overpayment from PI ${pi.id} ($${amt.toFixed(2)} credited)`,
          })
          .eq("id", row.id)
          .neq("status", "paid");
        adjustments.push({ id: row.id, oldAmount: amt, newAmount: 0, status: "paid" });
        remainingCredit = +(remainingCredit - amt).toFixed(2);
      } else {
        const newAmt = +(amt - remainingCredit).toFixed(2);
        await supabase
          .from("trip_payments")
          .update({
            amount: newAmt,
            notes: `Reduced by $${remainingCredit.toFixed(2)} overpayment from PI ${pi.id}`,
          })
          .eq("id", row.id);
        adjustments.push({ id: row.id, oldAmount: amt, newAmount: newAmt, status: "pending" });
        remainingCredit = 0;
      }
    }
  }

  log("trip installment paid", {
    trip_payment_id: tripPaymentId,
    pi: pi.id,
    paidAmount,
    installmentAmount,
    overpayment,
    adjustments,
  });

  return {
    installmentId: tripPaymentId,
    tripId: target.trip_id,
    paidAmount,
    installmentAmount,
    overpayment,
    adjustments,
  };
}

/**
 * Email-as-key fallback used when a Stripe payment arrives without
 * `metadata.trip_payment_id` (generic payment link, website checkout, etc.).
 *
 * Strategy:
 *   1. Resolve the payer's email (checkout_payments → pi.receipt_email → charge billing).
 *   2. Find all CRM clients matching that email.
 *   3. Gather distinct active trips across those clients (excluding cancelled/archived/completed).
 *   4. If EXACTLY ONE active trip → auto-apply to the oldest pending trip_payment.
 *      If MULTIPLE active trips → leave unattributed, notify assigned agent(s) to confirm.
 *      If NONE → leave unattributed.
 */
async function tryEmailFallbackMatch(pi: Stripe.PaymentIntent) {
  // 1. Resolve email
  let email: string | null = null;
  const { data: cp } = await supabase
    .from("checkout_payments")
    .select("id, customer_email, customer_name, trip_name, booking_ref")
    .eq("stripe_payment_intent_id", pi.id)
    .maybeSingle();
  email = cp?.customer_email || pi.receipt_email || null;

  if (!email && pi.latest_charge) {
    try {
      const chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge.id;
      const charge = await stripe.charges.retrieve(chargeId);
      email = charge.billing_details?.email || charge.receipt_email || null;
    } catch (e) {
      log("email lookup via charge failed", e);
    }
  }

  if (!email) {
    log("email fallback: no email found, leaving unattributed", { id: pi.id });
    return;
  }

  const emailLc = email.toLowerCase();

  // 1b. Normalize booking_ref for fuzzy matching (strip spaces, dashes, uppercase)
  const rawRef = cp?.booking_ref || "";
  const normalizedRef = rawRef.replace(/[\s\-]/g, "").toUpperCase();

  // 2. Find matching clients (case-insensitive)
  const { data: clients } = await supabase
    .from("clients")
    .select("id, assigned_agent_id, name, email")
    .ilike("email", emailLc);

  if (!clients || clients.length === 0) {
    log("email fallback: no client found for email — trying loan match", { email: emailLc, id: pi.id });
    await tryLoanEmailFallbackMatch(pi, emailLc);
    return;
  }

  const clientIds = clients.map((c) => c.id);

  // 3. Gather active trips for those clients
  const { data: trips } = await supabase
    .from("trips")
    .select("id, trip_name, status, updated_at, client_id")
    .in("client_id", clientIds)
    .not("status", "in", "(cancelled,archived,completed)");

  if (!trips || trips.length === 0) {
    log("email fallback: no active trips for email — trying loan match", { email: emailLc, id: pi.id });
    await tryLoanEmailFallbackMatch(pi, emailLc);
    return;
  }

  // 4. Disambiguate when more than one active trip
  let trip = trips[0];
  let disambiguatedBy: string | null = null;

  if (trips.length > 1) {
    // 4a. Try booking_ref → invoice → trip (strongest signal)
    if (cp?.booking_ref) {
      // Strip "-NN" suffix (e.g. "INV-2026-00057-01" → "INV-2026-00057")
      const invoiceNumber = cp.booking_ref.replace(/-\d+$/, "");
      const { data: inv } = await supabase
        .from("invoices")
        .select("trip_id")
        .eq("invoice_number", invoiceNumber)
        .maybeSingle();
      const matchedByInvoice = inv?.trip_id ? trips.find((t) => t.id === inv.trip_id) : null;
      if (matchedByInvoice) {
        trip = matchedByInvoice;
        disambiguatedBy = "booking_ref/invoice";
      }
    }

    // 4b. Try trip_name fuzzy match
    if (!disambiguatedBy && cp?.trip_name) {
      const tripNameLc = cp.trip_name.toLowerCase().trim();
      const matchedByName = trips.find(
        (t) =>
          t.trip_name &&
          (t.trip_name.toLowerCase() === tripNameLc ||
            t.trip_name.toLowerCase().includes(tripNameLc) ||
            tripNameLc.includes(t.trip_name.toLowerCase()))
      );
      if (matchedByName) {
        trip = matchedByName;
        disambiguatedBy = "trip_name";
      }
    }

    // 4c. Try customer_name → narrow to one client → if that client has exactly one active trip
    if (!disambiguatedBy && cp?.customer_name) {
      const nameLc = cp.customer_name.toLowerCase().trim();
      const matchedClients = clients.filter(
        (c) => c.name && c.name.toLowerCase().trim() === nameLc
      );
      if (matchedClients.length === 1) {
        const tripsForClient = trips.filter((t) => t.client_id === matchedClients[0].id);
        if (tripsForClient.length === 1) {
          trip = tripsForClient[0];
          disambiguatedBy = "customer_name";
        }
      }
    }

    // 4d. Still ambiguous → leave unattributed, notify agent(s)
    if (!disambiguatedBy) {
      log("email fallback: multiple active trips, could not disambiguate", {
        email: emailLc,
        tripCount: trips.length,
      });

      const agentIds = Array.from(
        new Set(clients.map((c) => c.assigned_agent_id).filter(Boolean) as string[])
      );
      const amount = (pi.amount / 100).toFixed(2);
      for (const userId of agentIds) {
        await supabase.from("agent_notifications").insert({
          user_id: userId,
          type: "payment_needs_attribution",
          title: "Payment needs attribution",
          message: `A $${amount} payment from ${email} matches a client with ${trips.length} active trips. Open Unmatched Review to assign it to the right installment.`,
        });
      }
      return;
    }

    log("email fallback: disambiguated", { by: disambiguatedBy, tripId: trip.id });
  }

  // 5. Auto-apply to oldest pending installment on the chosen trip.
  //    If the payment exceeds the oldest installment, apply the overage
  //    to the final installment (cascading backward if it overflows).
  const matchedClient = clients.find((c) => c.id === trip.client_id) || clients[0];

  const { data: pendingAll } = await supabase
    .from("trip_payments")
    .select("id, amount, due_date, created_at, user_id, payment_type")
    .eq("trip_id", trip.id)
    .eq("status", "pending")
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });

  if (!pendingAll || pendingAll.length === 0) {
    log("email fallback: no pending installments on matched trip", {
      email: emailLc,
      tripId: trip.id,
    });
    if (matchedClient.assigned_agent_id) {
      const amount = (pi.amount / 100).toFixed(2);
      await supabase.from("agent_notifications").insert({
        user_id: matchedClient.assigned_agent_id,
        type: "payment_needs_attribution",
        title: "Payment received with no pending installment",
        message: `A $${amount} payment from ${email} matches trip "${trip.trip_name}" but no pending installment exists. Review in Unmatched payments.`,
        trip_id: trip.id,
      });
    }
    return;
  }

  const installment = pendingAll[0];
  const { overpayment, adjustments: overpaymentAdjustments } =
    await applyTripInstallmentPayment(pi, installment.id);
  const paidAmount = pi.amount / 100;

  // Stamp the checkout_payments row so Unmatched Review hides it
  if (cp?.id) {
    await supabase
      .from("checkout_payments")
      .update({
        trip_payment_id: installment.id,
        trip_id: trip.id,
        agent_user_id: matchedClient.assigned_agent_id || installment.user_id,
        payment_type: "trip_installment",
      })
      .eq("id", cp.id);
  }

  log("email fallback: auto-applied payment", {
    email: emailLc,
    tripId: trip.id,
    tripPaymentId: installment.id,
    pi: pi.id,
    overpayment,
    overpaymentAdjustments,
  });

  // Notify agent of auto-match
  if (matchedClient.assigned_agent_id) {
    const amount = paidAmount.toFixed(2);
    const overMsg = overpayment > 0
      ? ` Overpayment of $${overpayment.toFixed(2)} applied to the final installment(s).`
      : "";
    await supabase.from("agent_notifications").insert({
      user_id: matchedClient.assigned_agent_id,
      type: "payment_auto_matched",
      title: "Payment auto-matched by email",
      message: `A $${amount} payment from ${email} was auto-applied to the next installment for "${trip.trip_name}".${overMsg}`,
      trip_id: trip.id,
      trip_payment_id: installment.id,
    });
  }
}

async function processChargeRefunded(charge: Stripe.Charge) {
  // (function below)
  return _processChargeRefundedImpl(charge);
}

/**
 * Email-as-key fallback for LOAN repayments. Mirrors the trip version.
 * - Resolves payer email from checkout_payments / pi.receipt_email / charge.
 * - Looks up loan_applications by email.
 * - If exactly one matching loan → marks next pending schedule paid,
 *   stamps stripe_payment_intent_id (DB trigger handles QBO sync).
 * - Notifies the loan's owning agent.
 * Returns true if a schedule was updated.
 */
async function tryLoanEmailFallbackMatch(
  pi: Stripe.PaymentIntent,
  knownEmail?: string,
): Promise<boolean> {
  let email: string | null = knownEmail || null;

  if (!email) {
    const { data: cp } = await supabase
      .from("checkout_payments")
      .select("customer_email")
      .eq("stripe_payment_intent_id", pi.id)
      .maybeSingle();
    email = cp?.customer_email || pi.receipt_email || null;

    if (!email && pi.latest_charge) {
      try {
        const chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge.id;
        const charge = await stripe.charges.retrieve(chargeId);
        email = charge.billing_details?.email || charge.receipt_email || null;
      } catch (_e) { /* ignore */ }
    }
  }

  if (!email) {
    log("loan email fallback: no email", { id: pi.id });
    return false;
  }

  const emailLc = email.toLowerCase();

  const { data: loans } = await supabase
    .from("loan_applications")
    .select("id, application_number, user_id, email, stripe_subscription_id")
    .ilike("email", emailLc);

  if (!loans || loans.length === 0) {
    log("loan email fallback: no loan for email", { email: emailLc, id: pi.id });
    return false;
  }

  // If multiple loans share an email, prefer the one whose subscription matches the invoice's sub.
  let loan = loans[0];
  if (loans.length > 1 && pi.invoice) {
    try {
      const invoiceId = typeof pi.invoice === "string" ? pi.invoice : pi.invoice.id;
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const subId = typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id;
      const matchedBySub = loans.find((l) => l.stripe_subscription_id && l.stripe_subscription_id === subId);
      if (matchedBySub) loan = matchedBySub;
    } catch (_e) { /* ignore */ }
  }

  const { data: schedule } = await supabase
    .from("loan_payment_schedules")
    .select("id, payment_number, total_payment")
    .eq("loan_application_id", loan.id)
    .eq("status", "pending")
    .order("payment_number", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!schedule) {
    log("loan email fallback: no pending schedule", { loan_id: loan.id, id: pi.id });
    if (loan.user_id) {
      const amount = (pi.amount / 100).toFixed(2);
      await supabase.from("agent_notifications").insert({
        user_id: loan.user_id,
        type: "payment_needs_attribution",
        title: "Loan payment received with no pending installment",
        message: `A $${amount} payment from ${email} matches loan ${loan.application_number} but no pending installment exists.`,
      });
    }
    return false;
  }

  const paymentDate = new Date(pi.created * 1000).toISOString().split("T")[0];
  const { error: updErr } = await supabase
    .from("loan_payment_schedules")
    .update({
      status: "paid",
      paid_date: paymentDate,
      stripe_payment_intent_id: pi.id,
    })
    .eq("id", schedule.id)
    .neq("status", "paid");
  if (updErr) throw new Error(`loan_payment_schedules paid update failed: ${updErr.message}`);

  // Stamp checkout_payments row if present so Unmatched Review hides it.
  await supabase
    .from("checkout_payments")
    .update({ payment_type: "loan_repayment", agent_user_id: loan.user_id })
    .eq("stripe_payment_intent_id", pi.id);

  log("loan email fallback: applied", {
    loan_id: loan.id,
    application_number: loan.application_number,
    schedule_id: schedule.id,
    payment_number: schedule.payment_number,
    pi: pi.id,
  });

  if (loan.user_id) {
    const amount = (pi.amount / 100).toFixed(2);
    await supabase.from("agent_notifications").insert({
      user_id: loan.user_id,
      type: "payment_auto_matched",
      title: "Loan payment auto-matched by email",
      message: `A $${amount} payment from ${email} was auto-applied to installment #${schedule.payment_number} on loan ${loan.application_number}.`,
    });
  }

  return true;
}

async function _processChargeRefundedImpl(charge: Stripe.Charge) {
  log("processing charge.refunded", { id: charge.id });

  const { data: payment } = await supabase
    .from("stripe_payments")
    .select("id")
    .eq("stripe_charge_id", charge.id)
    .maybeSingle();

  for (const refund of charge.refunds?.data || []) {
    const { error } = await supabase.from("stripe_refunds").upsert(
      {
        stripe_refund_id: refund.id,
        stripe_payment_intent_id: typeof charge.payment_intent === "string"
          ? charge.payment_intent
          : null,
        stripe_charge_id: charge.id,
        stripe_payment_id: payment?.id || null,
        amount: refund.amount / 100,
        reason: refund.reason || null,
        status: refund.status,
        raw_payload: refund as unknown as Record<string, unknown>,
      },
      { onConflict: "stripe_refund_id" }
    );
    if (error) throw new Error(`stripe_refunds upsert failed: ${error.message}`);
  }

  if (payment) {
    await supabase
      .from("stripe_payments")
      .update({ status: "refunded" })
      .eq("id", payment.id);
  }

  await applyRefundToTripPayments(charge);
}

/** Mark the CRM receipt refunded and let the QBO trigger post a client-funds refund receipt. */
async function applyRefundToTripPayments(charge: Stripe.Charge) {
  const pi = typeof charge.payment_intent === "string"
    ? charge.payment_intent
    : charge.payment_intent?.id ?? null;
  if (!pi) return;
  const refunded = Math.round(charge.amount_refunded ?? 0) / 100;
  if (refunded <= 0) return;

  const { data: payments, error } = await supabase
    .from("trip_payments")
    .select("id, amount, status")
    .eq("stripe_payment_intent_id", pi)
    .order("created_at", { ascending: true });
  if (error || !payments?.length) {
    if (error) log("trip payment refund lookup failed", { message: error.message, pi });
    return;
  }

  let remaining = refunded;
  for (const payment of payments) {
    if (remaining <= 0.004) break;
    const amount = Number(payment.amount) || 0;
    const next = Math.min(amount, remaining);
    remaining = Math.round((remaining - next) * 100) / 100;
    const full = amount > 0 && next + 0.009 >= amount;
    const patch: Record<string, unknown> = { refunded_amount: Math.round(next * 100) / 100 };
    if (full) patch.status = "refunded";
    const { error: upErr } = await supabase.from("trip_payments").update(patch).eq("id", payment.id);
    if (upErr) {
      log("trip payment refund update failed", { id: payment.id, message: upErr.message });
      if (full && payment.status !== "refunded") {
        await supabase.from("trip_payments").update({ status: "refunded" }).eq("id", payment.id);
      }
    }
  }
}

async function processDisputeCreated(dispute: Stripe.Dispute) {
  log("processing dispute", { id: dispute.id });

  const chargeId = typeof dispute.charge === "string"
    ? dispute.charge
    : dispute.charge?.id;

  const { data: payment } = await supabase
    .from("stripe_payments")
    .select("id")
    .eq("stripe_charge_id", chargeId)
    .maybeSingle();

  const { error } = await supabase.from("stripe_disputes").upsert(
    {
      stripe_dispute_id: dispute.id,
      stripe_charge_id: chargeId || null,
      stripe_payment_id: payment?.id || null,
      amount: dispute.amount / 100,
      reason: dispute.reason,
      status: dispute.status,
      raw_payload: dispute as unknown as Record<string, unknown>,
    },
    { onConflict: "stripe_dispute_id" }
  );

  if (error) throw new Error(`stripe_disputes upsert failed: ${error.message}`);

  await supabase.from("exception_queue").insert({
    exception_type: "stripe_dispute",
    source_system: "stripe",
    source_record_id: dispute.id,
    source_record_type: "dispute",
    description: `Stripe dispute ${dispute.id} — reason: ${dispute.reason}, amount: $${dispute.amount / 100}`,
    amount: dispute.amount / 100,
    status: "open",
  });
}

async function processPayoutPaid(payout: Stripe.Payout) {
  log("processing payout.paid", { id: payout.id });

  const balanceTxns = await stripe.balanceTransactions.list({
    payout: payout.id,
    limit: 100,
    type: "charge",
  });

  let feeTotal = 0;
  const paymentLinks: Array<{
    paymentIntentId: string;
    grossAmount: number;
    feeAmount: number;
    netContribution: number;
  }> = [];

  for (const txn of balanceTxns.data) {
    feeTotal += txn.fee / 100;
    if (txn.source && typeof txn.source === "string") {
      paymentLinks.push({
        paymentIntentId: txn.source,
        grossAmount: txn.amount / 100,
        feeAmount: txn.fee / 100,
        netContribution: txn.net / 100,
      });
    }
  }

  const { data: savedPayout, error } = await supabase
    .from("stripe_payouts")
    .upsert(
      {
        stripe_payout_id: payout.id,
        amount: payout.amount / 100,
        fee_total: feeTotal,
        refund_total: 0,
        net_amount: payout.amount / 100,
        arrival_date: new Date(payout.arrival_date * 1000)
          .toISOString()
          .split("T")[0],
        status: payout.status,
        reconciled: false,
        raw_payload: payout as unknown as Record<string, unknown>,
      },
      { onConflict: "stripe_payout_id" }
    )
    .select("id")
    .single();

  if (error) throw new Error(`stripe_payouts upsert failed: ${error.message}`);

  for (const link of paymentLinks) {
    const { data: sp } = await supabase
      .from("stripe_payments")
      .select("id")
      .eq("stripe_charge_id", link.paymentIntentId)
      .maybeSingle();

    if (sp && savedPayout) {
      await supabase.from("stripe_payout_payments").upsert(
        {
          stripe_payout_id: savedPayout.id,
          stripe_payment_id: sp.id,
          gross_amount: link.grossAmount,
          fee_amount: link.feeAmount,
          net_contribution: link.netContribution,
        },
        { onConflict: "stripe_payout_id,stripe_payment_id" }
      );
    }
  }
}

async function processPayoutFailed(payout: Stripe.Payout) {
  log("processing payout.failed", { id: payout.id });

  await supabase.from("stripe_payouts").upsert(
    {
      stripe_payout_id: payout.id,
      amount: payout.amount / 100,
      net_amount: payout.amount / 100,
      arrival_date: new Date(payout.arrival_date * 1000)
        .toISOString()
        .split("T")[0],
      status: "failed",
      raw_payload: payout as unknown as Record<string, unknown>,
    },
    { onConflict: "stripe_payout_id" }
  );

  await supabase.from("exception_queue").insert({
    exception_type: "failed_payout",
    source_system: "stripe",
    source_record_id: payout.id,
    source_record_type: "payout",
    description: `Stripe payout ${payout.id} failed — $${payout.amount / 100}`,
    amount: payout.amount / 100,
    status: "open",
  });
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  let event: Stripe.Event;
  let requestClient: Stripe;
  const clientKey = Deno.env.get("STRIPE_SECRET_KEY_CLIENT");
  const legacyKey = Deno.env.get("STRIPE_SECRET_KEY")!;
  try {
    if (!WEBHOOK_SECRET_CLIENT || !clientKey) throw new Error("client webhook secret not configured");
    requestClient = makeStripe(clientKey);
    event = await requestClient.webhooks.constructEventAsync(body, sig!, WEBHOOK_SECRET_CLIENT);
    log("signature verified", { account: "client" });
  } catch (_clientErr) {
    try {
      requestClient = makeStripe(legacyKey);
      event = await requestClient.webhooks.constructEventAsync(body, sig!, WEBHOOK_SECRET);
      log("signature verified", { account: "legacy" });
    } catch (err) {
      log("webhook signature verification failed", err);
      return new Response("Webhook signature invalid", { status: 400 });
    }
  }

  return await requestStripe.run(requestClient, () => handleEvent(req, event));
});

async function handleEvent(req: Request, event: Stripe.Event): Promise<Response> {

  log("received event", { type: event.type, id: event.id });

  const { data: existing } = await supabase
    .from("stripe_webhook_events")
    .select("id, processed")
    .eq("stripe_event_id", event.id)
    .maybeSingle();

  if (existing?.processed) {
    log("duplicate event — already processed", { id: event.id });
    return new Response(JSON.stringify({ received: true, duplicate: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  await supabase.from("stripe_webhook_events").upsert(
    {
      stripe_event_id: event.id,
      event_type: event.type,
      processed: false,
      raw_payload: event as unknown as Record<string, unknown>,
    },
    { onConflict: "stripe_event_id" }
  );

  try {
    switch (event.type) {
      case "payment_intent.succeeded":
        {
          const pi = event.data.object as Stripe.PaymentIntent;
          logPaymentAttempt(req, {
            page: 'stripe-webhook:payment_intent.succeeded',
            outcome: 'succeeded',
            amount_cents: pi.amount,
            currency: pi.currency,
            stripe_payment_intent_id: pi.id,
            customer_email: (pi.receipt_email as string) || null,
            metadata: {
              trip_payment_id: pi.metadata?.trip_payment_id || null,
              trip_id: pi.metadata?.trip_id || null,
              booking_id: pi.metadata?.booking_id || null,
            },
          });
        }
        await processPaymentIntentSucceeded(
          event.data.object as Stripe.PaymentIntent
        );
        break;

      case "charge.refunded":
        await processChargeRefunded(event.data.object as Stripe.Charge);
        break;

      case "charge.dispute.created":
      case "charge.dispute.closed":
        await processDisputeCreated(event.data.object as Stripe.Dispute);
        break;

      case "payout.paid":
        await processPayoutPaid(event.data.object as Stripe.Payout);
        break;

      case "payout.failed":
        await processPayoutFailed(event.data.object as Stripe.Payout);
        break;

      case "payment_intent.payment_failed": {
        const pi = event.data.object as Stripe.PaymentIntent;
        logPaymentAttempt(req, {
          page: 'stripe-webhook:payment_intent.payment_failed',
          outcome: 'failed',
          amount_cents: pi.amount,
          currency: pi.currency,
          stripe_payment_intent_id: pi.id,
          customer_email: (pi.receipt_email as string) || null,
          metadata: {
            error: pi.last_payment_error?.message || null,
            decline_code: pi.last_payment_error?.decline_code || null,
          },
        });
        await supabase.from("exception_queue").insert({
          exception_type: "unmatched_stripe_payment",
          source_system: "stripe",
          source_record_id: pi.id,
          source_record_type: "payment_intent",
          description: `Payment failed: ${pi.id} — ${pi.last_payment_error?.message || "unknown error"}`,
          amount: pi.amount / 100,
          status: "open",
        });
        break;
      }

      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        // Self-healing fallback: if the client closes the browser before
        // /payment-success calls verify-stripe-payment, the webhook will
        // reconcile the Checkout Session here. verify-stripe-payment is
        // idempotent (it no-ops the receipt email/VCN when the payment
        // is already marked paid).
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.payment_status !== "paid") {
          log("checkout.session.completed: not paid yet — skipping", {
            id: session.id,
            payment_status: session.payment_status,
          });
          break;
        }
        if (!session.metadata?.trip_payment_id) {
          log("checkout.session.completed: no trip_payment_id metadata — skipping (handled by PI route)", { id: session.id });
          break;
        }
        try {
          const res = await fetch(
            `${Deno.env.get("SUPABASE_URL")}/functions/v1/verify-stripe-payment`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
              },
              body: JSON.stringify({ sessionId: session.id }),
            },
          );
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`verify-stripe-payment failed: ${res.status} ${errText}`);
          }
          log("checkout.session reconciled via verify-stripe-payment", { id: session.id });
        } catch (e) {
          log("checkout.session reconciliation failed", e);
          throw e;
        }
        break;
      }

      default:
        log("unhandled event type — skipping", { type: event.type });
    }

    await markProcessed(event.id);
    log("event processed successfully", { id: event.id });

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log("error processing event", { id: event.id, error: errMsg });
    await markProcessed(event.id, errMsg);
    await sendToDeadLetter(event.type, event, errMsg);

    return new Response(
      JSON.stringify({ received: true, error: errMsg }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}
