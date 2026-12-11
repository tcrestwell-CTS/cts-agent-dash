import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { logPaymentAttempt } from '../_shared/payment-ip-log.ts';
import { checkRateLimit, getClientIP, rateLimitResponse } from '../_shared/rate-limiter.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

const shortText = (value: unknown, max = 300) => typeof value === 'string' ? value.slice(0, max) : '';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const limited = checkRateLimit(`create-payment-intent:${getClientIP(req)}`, 10, 60);
  if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const paymentLinkToken = shortText(body.payment_link_token || body.secure_link_token || body.token, 200).trim();
  const customerName = shortText(body.customer_name, 200);
  const customerEmail = shortText(body.customer_email, 320).trim();
  const customerPhone = shortText(body.customer_phone, 40);
  const bookingRef = shortText(body.booking_ref, 120);
  const tripName = shortText(body.trip_name, 300);
  const notes = shortText(body.notes, 2000);

  try {
    const STRIPE_SECRET_KEY = Deno.env.get('STRIPE_SECRET_KEY_CLIENT');
    if (!STRIPE_SECRET_KEY) throw new Error('Stripe secret key not configured');

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    if (paymentLinkToken.length < 20) return json({ error: 'A valid secure payment link is required' }, 403);
    const { data: link } = await supabase
      .from('secure_links')
      .select('token, link_type, active, expires_at, single_use, used_at, amount, agent_user_id, trip_payment_id, payment_type')
      .eq('token', paymentLinkToken)
      .eq('link_type', 'payment')
      .maybeSingle();
    if (!link || !link.active || (link.single_use && link.used_at) || new Date(link.expires_at) <= new Date()) {
      return json({ error: 'This payment link is invalid or expired' }, 403);
    }

    let tripPaymentId: string | null = null;
    let tripId: string | null = null;
    let bookingId: string | null = null;
    let agentUserId: string | null = link.agent_user_id || null;
    let amountCents = 0;
    let resolvedType = link.payment_type || 'custom';

    if (link.trip_payment_id) {
      const { data: linkedPayment, error: linkedPaymentError } = await supabase
        .from('trip_payments')
        .select('id, trip_id, booking_id, user_id, amount, status')
        .eq('id', link.trip_payment_id)
        .maybeSingle();
      if (linkedPaymentError || !linkedPayment || String(linkedPayment.status).toLowerCase() === 'paid') {
        return json({ error: 'This installment is not available for payment' }, 409);
      }
      if (link.agent_user_id && linkedPayment.user_id !== link.agent_user_id) {
        return json({ error: 'This payment link is not valid for the installment' }, 403);
      }
      tripPaymentId = linkedPayment.id;
      tripId = linkedPayment.trip_id;
      bookingId = linkedPayment.booking_id;
      agentUserId = linkedPayment.user_id || agentUserId;
      amountCents = Math.round(Number(linkedPayment.amount) * 100);
      resolvedType = 'trip_installment';
    } else {
      amountCents = Math.round(Number(link.amount) * 100);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents < 50 || amountCents > 100_000_000) {
      return json({ error: 'The secure link has an invalid payment amount' }, 400);
    }

    logPaymentAttempt(req, {
      page: 'create-payment-intent',
      outcome: 'attempted',
      amount_cents: amountCents,
      currency: 'usd',
      customer_email: customerEmail,
      booking_id: bookingId,
      trip_id: tripId,
    });

    const metadata: Record<string, string> = {
      payment_type: resolvedType,
      customer_name: customerName,
      customer_email: customerEmail,
      customer_phone: customerPhone,
      booking_ref: bookingRef,
      trip_name: tripName,
    };
    if (tripPaymentId) metadata.trip_payment_id = tripPaymentId;
    if (tripId) metadata.trip_id = tripId;
    if (agentUserId) metadata.agent_user_id = agentUserId;
    if (bookingId) metadata.booking_id = bookingId;

    const piParams = new URLSearchParams({
      amount: String(amountCents),
      currency: 'usd',
      'automatic_payment_methods[enabled]': 'true',
      'automatic_payment_methods[allow_redirects]': 'always',
      description: tripName
        ? `Crestwell Travel – ${tripName}${bookingRef ? ` (Ref: ${bookingRef})` : ''}`
        : `Crestwell Travel Payment${bookingRef ? ` – Ref: ${bookingRef}` : ''}`,
    });
    piParams.append('excluded_payment_method_types[]', 'us_bank_account');
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      piParams.append('receipt_email', customerEmail);
    }
    Object.entries(metadata).forEach(([key, value]) => {
      if (value) piParams.append(`metadata[${key}]`, value);
    });

    const stripeRes = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: piParams,
    });
    const paymentIntent = await stripeRes.json();
    if (!stripeRes.ok || paymentIntent.error) {
      console.error('PaymentIntent creation failed', stripeRes.status);
      return json({ error: 'Could not start secure checkout' }, 502);
    }

    logPaymentAttempt(req, {
      page: 'create-payment-intent',
      outcome: 'succeeded',
      amount_cents: amountCents,
      currency: 'usd',
      customer_email: customerEmail,
      booking_id: bookingId,
      trip_id: tripId,
      stripe_payment_intent_id: paymentIntent.id,
    });

    await supabase.from('checkout_payments').insert({
      customer_name: customerName || 'Unknown',
      customer_email: customerEmail,
      customer_phone: customerPhone || null,
      amount_cents: amountCents,
      currency: 'usd',
      payment_method: 'stripe',
      payment_type: resolvedType,
      booking_ref: bookingRef || null,
      trip_name: tripName || null,
      notes: notes || null,
      status: 'pending',
      stripe_payment_intent_id: paymentIntent.id,
      trip_payment_id: tripPaymentId,
      trip_id: tripId,
      agent_user_id: agentUserId,
      booking_id: bookingId,
    });

    return json({ clientSecret: paymentIntent.client_secret, amountCents: paymentIntent.amount });
  } catch (err: unknown) {
    console.error('[create-payment-intent] Error:', err instanceof Error ? err.message : 'Unknown error');
    logPaymentAttempt(req, {
      page: 'create-payment-intent',
      outcome: 'failed',
      metadata: { error: 'checkout_initialization_failed' },
    });
    return json({ error: 'Could not start secure checkout' }, 500);
  }
});
