// group-pay — public pay page for a group (e.g. a per-person tour share).
//
// Actions (POST JSON):
//   config  { token }                       → page title, price and limits
//   create  { token, name, email, people }  → Stripe PaymentIntent client secret
//   receipt { payment_intent, client_secret } → what was paid, for the thank-you screen
//
// The amount is always price x people from group_pay_pages. Any amount sent by
// the browser is ignored. Card details go straight from the browser to Stripe
// and never reach this function. The Stripe webhook (payment_type =
// "group_tour") writes the paid trip_payments row.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@3.23.8';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { logPaymentAttempt } from '../_shared/payment-ip-log.ts';
import { checkRateLimit, getClientIP, rateLimitResponse } from '../_shared/rate-limiter.ts';
import { GROUP_TOUR_PAYMENT_TYPE, parsePeople, tourAmountCents } from '../_shared/group-pay.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

const tokenSchema = z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/);
const configSchema = z.object({ action: z.literal('config'), token: tokenSchema });
const createSchema = z.object({
  action: z.literal('create'),
  token: tokenSchema,
  name: z.string().trim().min(2, 'Enter your name').max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(320),
  people: z.number().int(),
});
const receiptSchema = z.object({
  action: z.literal('receipt'),
  payment_intent: z.string().regex(/^pi_[A-Za-z0-9]+$/).max(100),
  client_secret: z.string().regex(/^pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/).max(200),
});

const PRODUCTION_HOSTS = new Set(['app.crestwelltravels.com', 'cts-agent-dash.lovable.app']);

/** Live keys always on the published site. Test keys only elsewhere, and only when the owner has added them. */
function stripeKeys(req: Request): { secret: string | null; publishable: string | null; test: boolean } {
  const testSecret = Deno.env.get('STRIPE_SECRET_KEY_CLIENT_TEST') ?? '';
  const testPublishable = Deno.env.get('STRIPE_PUBLISHABLE_KEY_CLIENT_TEST') ?? '';
  let host = '';
  try { host = new URL(req.headers.get('origin') ?? '').hostname; } catch { /* no origin */ }
  if (host && !PRODUCTION_HOSTS.has(host) && testSecret.startsWith('sk_test_') && testPublishable.startsWith('pk_test_')) {
    return { secret: testSecret, publishable: testPublishable, test: true };
  }
  return { secret: Deno.env.get('STRIPE_SECRET_KEY_CLIENT') ?? null, publishable: null, test: false };
}

// deno-lint-ignore no-explicit-any
async function loadPage(supabase: any, token: string) {
  const { data: trip } = await supabase
    .from('trips')
    .select('id, user_id, trip_name')
    .eq('share_token', token)
    .maybeSingle();
  if (!trip) return null;
  const { data: page } = await supabase
    .from('group_pay_pages')
    .select('id, trip_id, title, description, price_per_person_cents, max_people, active')
    .eq('trip_id', trip.id)
    .eq('active', true)
    .maybeSingle();
  if (!page) return null;
  return { trip, page };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Invalid request' }, 400); }
  const action = typeof body?.action === 'string' ? body.action : '';
  const ip = getClientIP(req);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const keys = stripeKeys(req);

  try {
    if (action === 'config') {
      const limited = checkRateLimit(`group-pay:config:${ip}`, 30, 60);
      if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);
      const parsed = configSchema.safeParse(body);
      if (!parsed.success) return json({ error: 'This payment page was not found.' }, 404);
      const found = await loadPage(supabase, parsed.data.token);
      if (!found) return json({ error: 'This payment page was not found.' }, 404);
      return json({
        title: found.page.title,
        description: found.page.description,
        trip_name: found.trip.trip_name,
        price_per_person_cents: found.page.price_per_person_cents,
        max_people: found.page.max_people,
        currency: 'usd',
        test_publishable_key: keys.test ? keys.publishable : null,
      });
    }

    if (action === 'create') {
      const limited = checkRateLimit(`group-pay:create:${ip}`, 5, 60);
      if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);
      const parsed = createSchema.safeParse(body);
      if (!parsed.success) return json({ error: 'Please check your details.', fields: parsed.error.flatten().fieldErrors }, 400);
      const { token, name, email } = parsed.data;
      const found = await loadPage(supabase, token);
      if (!found) return json({ error: 'This payment page was not found.' }, 404);
      const { trip, page } = found;

      const people = parsePeople(parsed.data.people, page.max_people);
      if (people == null) {
        return json({ error: `Number of people must be between 1 and ${page.max_people}.`, fields: { people: ['Out of range'] } }, 400);
      }
      const amountCents = tourAmountCents(page.price_per_person_cents, people);
      if (!keys.secret) return json({ error: 'Payments are not configured.' }, 500);

      logPaymentAttempt(req, {
        page: 'group-pay', outcome: 'attempted', amount_cents: amountCents, currency: 'usd',
        customer_email: email, trip_id: trip.id, metadata: { people, test: keys.test },
      });

      const bookingRef = `TOUR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const params = new URLSearchParams({
        amount: String(amountCents),
        currency: 'usd',
        'automatic_payment_methods[enabled]': 'true',
        'automatic_payment_methods[allow_redirects]': 'never',
        receipt_email: email,
        description: `Crestwell Travel – ${page.title}, ${people} ${people === 1 ? 'person' : 'people'} (Ref: ${bookingRef})`,
      });
      const metadata: Record<string, string> = {
        payment_type: GROUP_TOUR_PAYMENT_TYPE,
        group_pay_page_id: page.id,
        trip_id: trip.id,
        agent_user_id: trip.user_id,
        customer_name: name,
        customer_email: email,
        people_count: String(people),
        booking_ref: bookingRef,
        trip_name: trip.trip_name,
        pay_page_title: page.title,
      };
      for (const [k, v] of Object.entries(metadata)) if (v) params.append(`metadata[${k}]`, v);

      const piRes = await fetch('https://api.stripe.com/v1/payment_intents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${keys.secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
      });
      const pi = await piRes.json();
      if (!piRes.ok || pi.error) {
        console.error('[group-pay] PaymentIntent creation failed', piRes.status);
        logPaymentAttempt(req, { page: 'group-pay', outcome: 'failed', amount_cents: amountCents, customer_email: email, trip_id: trip.id });
        return json({ error: 'Could not start secure checkout. Please try again.' }, 502);
      }

      // Test-mode attempts never touch the payment records.
      if (!keys.test) {
        const { error: cpErr } = await supabase.from('checkout_payments').insert({
          customer_name: name,
          customer_email: email,
          amount_cents: amountCents,
          currency: 'usd',
          payment_method: 'stripe',
          payment_type: GROUP_TOUR_PAYMENT_TYPE,
          booking_ref: bookingRef,
          trip_name: trip.trip_name,
          notes: `${page.title}: ${people} ${people === 1 ? 'person' : 'people'}`,
          status: 'pending',
          stripe_payment_intent_id: pi.id,
          trip_id: trip.id,
          agent_user_id: trip.user_id,
          group_pay_page_id: page.id,
          people_count: people,
        });
        if (cpErr) console.error('[group-pay] checkout_payments insert failed:', cpErr.message);
      }

      return json({ client_secret: pi.client_secret, payment_intent: pi.id, amount_cents: amountCents, people });
    }

    if (action === 'receipt') {
      const limited = checkRateLimit(`group-pay:receipt:${ip}`, 20, 60);
      if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);
      const parsed = receiptSchema.safeParse(body);
      if (!parsed.success) return json({ error: 'Receipt not found.' }, 404);
      if (!keys.secret) return json({ error: 'Payments are not configured.' }, 500);
      const res = await fetch(`https://api.stripe.com/v1/payment_intents/${parsed.data.payment_intent}`, {
        headers: { Authorization: `Bearer ${keys.secret}` },
      });
      const pi = await res.json();
      // Only the browser that started this payment knows its client secret.
      if (!res.ok || pi.error || pi.client_secret !== parsed.data.client_secret || pi.metadata?.payment_type !== GROUP_TOUR_PAYMENT_TYPE) {
        return json({ error: 'Receipt not found.' }, 404);
      }
      return json({
        status: pi.status,
        amount_cents: pi.amount,
        name: pi.metadata.customer_name ?? '',
        email: pi.metadata.customer_email ?? '',
        people: Number(pi.metadata.people_count) || null,
        title: pi.metadata.pay_page_title ?? '',
        reference: pi.metadata.booking_ref ?? '',
        paid_at: new Date(pi.created * 1000).toISOString(),
      });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    console.error('[group-pay] error:', err instanceof Error ? err.message : 'Unknown error');
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
