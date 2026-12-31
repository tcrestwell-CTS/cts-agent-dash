// group-pay-invite — owner-only "Send pay link to RSVP'd guests".
//
//   preview { page_id }                         → who would get it, and the email
//   send    { page_id, confirm: true, batch_id, emails: [...] }
//
// Nothing is sent without confirm = true and an explicit recipient list, and
// every address must still be an unpaid yes-RSVP when the send runs. Each send
// is written to the email log. This function is never called automatically.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@3.23.8';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { getRequestUser, hasAnyRole } from '../_shared/internal-auth.ts';
import { resolveAgentBranding } from '../_shared/agent-branding.ts';
import { deliverGroupEmail } from '../_shared/group-emails.ts';
import { APP_BASE_URL, buildInvite, loadTourData, normalizeEmail, payUrl, unpaidRsvps } from '../_shared/group-pay.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

const previewSchema = z.object({ action: z.literal('preview'), page_id: z.string().uuid() });
const sendSchema = z.object({
  action: z.literal('send'),
  page_id: z.string().uuid(),
  confirm: z.literal(true),
  batch_id: z.string().uuid(),
  emails: z.array(z.string().trim().toLowerCase().email().max(320)).min(1).max(200),
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const user = await getRequestUser(req);
  if (!user) return json({ error: 'Unauthorized' }, 401);
  if (!(await hasAnyRole(user.id, ['admin']))) return json({ error: 'Only the owner can send pay links.' }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Invalid request' }, 400); }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const pageId = typeof body?.page_id === 'string' ? body.page_id : '';
  if (!z.string().uuid().safeParse(pageId).success) return json({ error: 'Invalid page' }, 400);

  const { data: page } = await admin
    .from('group_pay_pages')
    .select('id, trip_id, title, price_per_person_cents, rsvp_section_id, qr_image_path, active, trips!inner(trip_name, user_id, share_token)')
    .eq('id', pageId)
    .maybeSingle();
  if (!page || !page.active) return json({ error: 'Pay page not found' }, 404);
  // deno-lint-ignore no-explicit-any
  const trip = (page as any).trips;
  if (!trip.share_token) return json({ error: 'This trip has no public link yet.' }, 409);

  const { payments, rsvps } = await loadTourData(admin, page);
  const unpaid = unpaidRsvps(rsvps, payments);
  const brand = await resolveAgentBranding(admin, trip.user_id);
  const link = payUrl(trip.share_token);
  const qrUrl = page.qr_image_path ? `${APP_BASE_URL}${page.qr_image_path}` : null;
  const invite = (guestName: string) => buildInvite({
    guestName, title: page.title, tripName: trip.trip_name, pricePerPersonCents: page.price_per_person_cents,
    link, qrUrl, agencyName: brand.agencyName,
  });

  if (body.action === 'preview') {
    if (!previewSchema.safeParse(body).success) return json({ error: 'Invalid request' }, 400);
    const { data: logs } = await admin
      .from('email_logs')
      .select('to_email, sent_at')
      .eq('template', 'group_pay_invite')
      .eq('status', 'sent')
      .contains('metadata', { group_pay_page_id: page.id })
      .order('sent_at', { ascending: false });
    const lastSent = new Map<string, string>();
    for (const l of logs ?? []) if (!lastSent.has(l.to_email)) lastSent.set(l.to_email, l.sent_at);
    const sample = invite(unpaid[0]?.name || 'Guest');
    return json({
      recipients: unpaid.map((r) => ({ name: r.name, email: r.email, party_size: r.party_size, last_sent_at: lastSent.get(r.email) ?? null })),
      subject: sample.subject,
      html: sample.html,
      pay_url: link,
      from: brand.from,
    });
  }

  if (body.action === 'send') {
    const parsed = sendSchema.safeParse(body);
    if (!parsed.success) return json({ error: 'Confirm the recipient list before sending.', fields: parsed.error.flatten().fieldErrors }, 400);
    const allowed = new Map(unpaid.map((r) => [r.email, r]));
    const requested = Array.from(new Set(parsed.data.emails.map(normalizeEmail).filter(Boolean)));
    const notAllowed = requested.filter((e) => !allowed.has(e));
    if (notAllowed.length) {
      return json({ error: 'The guest list changed. Review the list again before sending.', not_allowed: notAllowed }, 409);
    }

    const results: { email: string; status: string; error: string | null }[] = [];
    for (const email of requested) {
      const guest = allowed.get(email)!;
      const key = `group-pay-invite-${page.id}-${parsed.data.batch_id}-${email}`;
      const { data: prior } = await admin.from('email_logs').select('id').eq('idempotency_key', key).eq('status', 'sent').maybeSingle();
      if (prior) { results.push({ email, status: 'already_sent', error: null }); continue; }
      const message = invite(guest.name);
      const sent = await deliverGroupEmail(
        { audience: 'client', to: email, subject: message.subject, html: message.html },
        Deno.env.get('RESEND_API_KEY'), brand.from, brand.replyTo, key,
      );
      const { error: logErr } = await admin.from('email_logs').insert({
        user_id: trip.user_id, to_email: email, subject: message.subject, template: 'group_pay_invite',
        status: sent.status, error_message: sent.error, provider_message_id: sent.id,
        sent_at: new Date().toISOString(), idempotency_key: key, attempt_count: 1,
        metadata: { group_pay_page_id: page.id, trip_id: page.trip_id, batch_id: parsed.data.batch_id, sent_by: user.id, guest_name: guest.name },
      });
      if (logErr) console.error('[group-pay-invite] email log failed:', logErr.message);
      results.push({ email, status: sent.status, error: sent.error });
    }
    return json({ results });
  }

  return json({ error: 'Unknown action' }, 400);
});
