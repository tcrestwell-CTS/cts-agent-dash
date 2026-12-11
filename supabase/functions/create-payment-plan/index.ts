import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { logPaymentAttempt } from '../_shared/payment-ip-log.ts';
import { checkRateLimit, getClientIP, rateLimitResponse } from '../_shared/rate-limiter.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const STRIPE_BASE = 'https://api.stripe.com/v1';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

async function stripePost(endpoint: string, params: Record<string, string>, key: string) {
  const res = await fetch(`${STRIPE_BASE}${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json();
  if (!res.ok) {
    console.error('Stripe payment-plan request failed', res.status);
    throw new Error('Stripe payment plan request failed');
  }
  return body;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const limited = checkRateLimit(`create-payment-plan:${getClientIP(req)}`, 5, 60);
  if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);

  try {
    const body = await req.json().catch(() => ({}));
    const paymentMethodId = typeof body.payment_method_id === 'string' ? body.payment_method_id : '';
    const rawPaymentLinkToken = body.payment_link_token || body.secure_link_token || body.token;
    const paymentLinkToken = typeof rawPaymentLinkToken === 'string' ? rawPaymentLinkToken.trim() : '';
    const customerPhone = typeof body.customer_phone === 'string' ? body.customer_phone.slice(0, 40) : '';
    if (!/^pm_[A-Za-z0-9]+$/.test(paymentMethodId) || paymentLinkToken.length < 20) {
      return json({ error: 'A payment method and valid secure payment link are required' }, 400);
    }

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: link } = await supabase
      .from('secure_links')
      .select('token, active, expires_at, single_use, used_at, agent_user_id, trip_payment_id, client_name, client_email, booking_ref, trip_name')
      .eq('token', paymentLinkToken)
      .eq('link_type', 'payment')
      .maybeSingle();
    if (!link?.active || !link.trip_payment_id || (link.single_use && link.used_at) || new Date(link.expires_at) <= new Date()) {
      return json({ error: 'This payment link is invalid or does not support a payment plan' }, 403);
    }

    const { data: payment } = await supabase
      .from('trip_payments')
      .select('id, trip_id, booking_id, user_id, amount, status')
      .eq('id', link.trip_payment_id)
      .maybeSingle();
    if (!payment || String(payment.status).toLowerCase() === 'paid' ||
      (link.agent_user_id && payment.user_id !== link.agent_user_id)) {
      return json({ error: 'This installment is not available for a payment plan' }, 409);
    }
    const { data: trip } = await supabase
      .from('trips')
      .select('id, trip_name, departure_date, user_id, client_id')
      .eq('id', payment.trip_id)
      .maybeSingle();
    if (!trip?.departure_date || trip.user_id !== payment.user_id) {
      return json({ error: 'The trip does not have a valid departure date' }, 400);
    }

    const amountCents = Math.round(Number(payment.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents < 50 || amountCents > 100_000_000) {
      return json({ error: 'The installment has an invalid payment amount' }, 400);
    }
    const travelTs = new Date(`${trip.departure_date}T00:00:00`).getTime();
    const finalPaymentTs = travelTs - 90 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(travelTs) || finalPaymentTs <= Date.now()) {
      return json({ error: 'The final plan date must be in the future' }, 400);
    }
    const months = Math.max(1, Math.min(24, Math.ceil((finalPaymentTs - Date.now()) / (30 * 24 * 60 * 60 * 1000))));
    const monthlyAmountCents = Math.ceil(amountCents / months);
    const customerName = String(link.client_name || 'Unknown').slice(0, 200);
    const customerEmail = String(link.client_email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return json({ error: 'The secure link has no valid customer email' }, 400);
    }

    logPaymentAttempt(req, {
      page: 'create-payment-plan',
      outcome: 'attempted',
      amount_cents: amountCents,
      customer_email: customerEmail,
      stripe_pm_id: paymentMethodId,
      booking_id: payment.booking_id,
      trip_id: trip.id,
      metadata: { months },
    });

    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY_CLIENT');
    if (!stripeKey) throw new Error('Stripe secret key not configured');
    const bookingRef = String(link.booking_ref || '').slice(0, 120);
    const tripName = String(trip.trip_name || link.trip_name || '').slice(0, 300);
    const customer = await stripePost('/customers', {
      name: customerName,
      email: customerEmail,
      phone: customerPhone,
      'metadata[booking_ref]': bookingRef,
      'metadata[trip_name]': tripName,
      'metadata[travel_date]': trip.departure_date,
      'metadata[trip_payment_id]': payment.id,
      'metadata[source]': 'crestwell_payment_plan',
    }, stripeKey);
    await stripePost(`/payment_methods/${paymentMethodId}/attach`, { customer: customer.id }, stripeKey);
    await stripePost(`/customers/${customer.id}`, {
      'invoice_settings[default_payment_method]': paymentMethodId,
    }, stripeKey);
    const price = await stripePost('/prices', {
      currency: 'usd',
      unit_amount: String(monthlyAmountCents),
      'recurring[interval]': 'month',
      'recurring[interval_count]': '1',
      'product_data[name]': `Crestwell Travel Plan${tripName ? ` — ${tripName}` : ''}`,
      'metadata[booking_ref]': bookingRef,
      'metadata[travel_date]': trip.departure_date,
    }, stripeKey);

    const cancelAt = Math.floor(finalPaymentTs / 1000) + 31 * 24 * 60 * 60;
    const subscription = await stripePost('/subscriptions', {
      customer: customer.id,
      'items[0][price]': price.id,
      default_payment_method: paymentMethodId,
      'billing_cycle_anchor': String(Math.floor(Date.now() / 1000)),
      proration_behavior: 'none',
      cancel_at: String(cancelAt),
      collection_method: 'charge_automatically',
      'payment_settings[payment_method_types][0]': 'card',
      'payment_settings[payment_method_types][1]': 'link',
      'payment_settings[save_default_payment_method]': 'on_subscription',
      'metadata[loan_id]': bookingRef,
      'metadata[trip_payment_id]': payment.id,
      'metadata[trip_id]': trip.id,
      'metadata[trip_name]': tripName,
      'metadata[travel_date]': trip.departure_date,
      'metadata[total_months]': String(months),
      'metadata[total_amount_cents]': String(amountCents),
      'metadata[missed_payments]': '0',
      'metadata[late_fee_cents]': '2500',
      'metadata[grace_period_days]': '5',
      'metadata[max_missed_payments]': '2',
    }, stripeKey);

    await supabase.from('checkout_payments').insert({
      customer_name: customerName,
      customer_email: customerEmail,
      customer_phone: customerPhone || null,
      amount_cents: amountCents,
      currency: 'usd',
      payment_method: 'stripe_plan',
      payment_type: 'payment_plan',
      booking_ref: bookingRef || null,
      trip_name: tripName || null,
      status: 'active',
      stripe_payment_intent_id: subscription.latest_invoice || null,
      stripe_subscription_id: subscription.id,
      stripe_customer_id: customer.id,
      travel_date: trip.departure_date,
      total_months: months,
      months_paid: 0,
      missed_payments: 0,
      trip_payment_id: payment.id,
      trip_id: trip.id,
      agent_user_id: payment.user_id,
      booking_id: payment.booking_id,
    });
    if (link.single_use) {
      await supabase.from('secure_links').update({ used_at: new Date().toISOString() }).eq('token', paymentLinkToken).is('used_at', null);
    }

    logPaymentAttempt(req, {
      page: 'create-payment-plan',
      outcome: 'succeeded',
      amount_cents: amountCents,
      customer_email: customerEmail,
      stripe_pm_id: paymentMethodId,
      booking_id: payment.booking_id,
      trip_id: trip.id,
      metadata: { stripe_subscription_id: subscription.id, months },
    });
    return json({
      success: true,
      stripe_customer_id: customer.id,
      stripe_subscription_id: subscription.id,
      monthly_amount_cents: monthlyAmountCents,
      months,
      first_payment_date: new Date().toISOString().split('T')[0],
      final_payment_date: new Date(finalPaymentTs).toISOString().split('T')[0],
    });
  } catch (err: unknown) {
    console.error('create-payment-plan error:', err instanceof Error ? err.message : 'Unknown error');
    logPaymentAttempt(req, {
      page: 'create-payment-plan',
      outcome: 'failed',
      metadata: { error: 'payment_plan_setup_failed' },
    });
    return json({ error: 'Payment plan setup failed' }, 500);
  }
});
