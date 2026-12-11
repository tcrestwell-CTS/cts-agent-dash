import { createClient } from 'npm:@supabase/supabase-js@2';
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const limited = checkRateLimit(`create-affirm-charge:${getClientIP(req)}`, 5, 60);
  if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);

  try {
    const body = await req.json().catch(() => ({}));
    const checkoutToken = typeof body.checkout_token === 'string' ? body.checkout_token.trim() : '';
    const rawPaymentLinkToken = body.payment_link_token || body.secure_link_token || body.token;
    const paymentLinkToken = typeof rawPaymentLinkToken === 'string' ? rawPaymentLinkToken.trim() : '';
    if (!checkoutToken || paymentLinkToken.length < 20) {
      return json({ error: 'A valid Affirm checkout and secure payment link are required' }, 400);
    }

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: link } = await supabase
      .from('secure_links')
      .select('token, active, expires_at, single_use, used_at, amount, agent_user_id, trip_payment_id, payment_type, client_name, client_email, booking_ref, trip_name')
      .eq('token', paymentLinkToken)
      .eq('link_type', 'payment')
      .maybeSingle();
    if (!link?.active || (link.single_use && link.used_at) || new Date(link.expires_at) <= new Date()) {
      return json({ error: 'This payment link is invalid or expired' }, 403);
    }

    let amountCents = Math.round(Number(link.amount) * 100);
    let tripPaymentId: string | null = null;
    let tripId: string | null = null;
    let bookingId: string | null = null;
    let agentUserId: string | null = link.agent_user_id || null;
    if (link.trip_payment_id) {
      const { data: payment } = await supabase
        .from('trip_payments')
        .select('id, trip_id, booking_id, user_id, amount, status')
        .eq('id', link.trip_payment_id)
        .maybeSingle();
      if (!payment || String(payment.status).toLowerCase() === 'paid' ||
        (link.agent_user_id && payment.user_id !== link.agent_user_id)) {
        return json({ error: 'This installment is not available for payment' }, 409);
      }
      amountCents = Math.round(Number(payment.amount) * 100);
      tripPaymentId = payment.id;
      tripId = payment.trip_id;
      bookingId = payment.booking_id;
      agentUserId = payment.user_id || agentUserId;
    }
    if (!Number.isSafeInteger(amountCents) || amountCents < 50 || amountCents > 100_000_000) {
      return json({ error: 'The secure link has an invalid payment amount' }, 400);
    }

    logPaymentAttempt(req, {
      page: 'create-affirm-charge',
      outcome: 'attempted',
      amount_cents: amountCents,
      customer_email: link.client_email,
      booking_id: bookingId,
      trip_id: tripId,
    });

    const publicKey = Deno.env.get('AFFIRM_PUBLIC_KEY');
    const privateKey = Deno.env.get('AFFIRM_PRIVATE_KEY');
    if (!publicKey || !privateKey) throw new Error('Affirm keys not configured');
    const authorization = 'Basic ' + btoa(`${publicKey}:${privateKey}`);
    const orderId = String(link.booking_ref || tripPaymentId || `CTS-${link.token.slice(0, 12)}`).slice(0, 120);

    const authRes = await fetch('https://api.affirm.com/api/v1/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify({ transaction_id: checkoutToken, order_id: orderId }),
    });
    const charge = await authRes.json().catch(() => ({}));
    if (!authRes.ok || !charge.id) {
      console.error('Affirm authorization failed', authRes.status);
      return json({ error: 'Affirm authorization failed' }, 502);
    }

    const captureRes = await fetch(`https://api.affirm.com/api/v1/transactions/${encodeURIComponent(charge.id)}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify({ order_id: orderId, amount: amountCents }),
    });
    if (!captureRes.ok) {
      console.error('Affirm capture failed', captureRes.status);
      return json({ error: 'Affirm capture failed' }, 502);
    }

    await supabase.from('checkout_payments').insert({
      customer_name: link.client_name || 'Unknown',
      customer_email: link.client_email || '',
      amount_cents: amountCents,
      currency: 'usd',
      payment_method: 'affirm',
      payment_type: tripPaymentId ? 'trip_installment' : (link.payment_type || 'custom'),
      booking_ref: link.booking_ref || null,
      trip_name: link.trip_name || null,
      status: 'succeeded',
      affirm_charge_id: charge.id,
      trip_payment_id: tripPaymentId,
      trip_id: tripId,
      agent_user_id: agentUserId,
      booking_id: bookingId,
    });
    if (link.single_use) {
      await supabase.from('secure_links').update({ used_at: new Date().toISOString() }).eq('token', paymentLinkToken).is('used_at', null);
    }

    logPaymentAttempt(req, {
      page: 'create-affirm-charge',
      outcome: 'succeeded',
      amount_cents: amountCents,
      customer_email: link.client_email,
      booking_id: bookingId,
      trip_id: tripId,
      metadata: { affirm_charge_id: charge.id },
    });
    return json({ success: true, charge_id: charge.id });
  } catch (err: unknown) {
    console.error('Affirm charge error:', err instanceof Error ? err.message : 'Unknown error');
    logPaymentAttempt(req, {
      page: 'create-affirm-charge',
      outcome: 'failed',
      metadata: { error: 'affirm_checkout_failed' },
    });
    return json({ error: 'Affirm checkout could not be completed' }, 500);
  }
});
