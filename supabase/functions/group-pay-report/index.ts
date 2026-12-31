// group-pay-report — daily organizer email for group pay pages.
//
// Runs once a day from a scheduled job. For each active pay page whose
// organizer email is set, emails who has paid, the total collected, and which
// yes-RSVPs have not paid. A page with no organizer email sends nothing.
//
// Admins can call it with { dry_run: true, page_id } to read the report
// without sending anything.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@3.23.8';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { getRequestUser, hasAnyRole, isInternalCaller } from '../_shared/internal-auth.ts';
import { authenticateCronRequest } from '../_shared/cron-auth.ts';
import { resolveAgentBranding } from '../_shared/agent-branding.ts';
import { deliverGroupEmail } from '../_shared/group-emails.ts';
import { buildReport, loadTourData, normalizeEmail } from '../_shared/group-pay.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

const bodySchema = z.object({
  dry_run: z.boolean().optional(),
  page_id: z.string().uuid().optional(),
});

function easternDate(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  // The daily scheduled job, an internal caller, or a signed-in admin.
  const scheduled = isInternalCaller(req) || authenticateCronRequest(req) === null;
  if (!scheduled) {
    const user = await getRequestUser(req);
    if (!user) return json({ error: 'Unauthorized' }, 401);
    if (!(await hasAnyRole(user.id, ['admin']))) return json({ error: 'Forbidden' }, 403);
  }

  let raw: unknown = {};
  try { raw = await req.json(); } catch { /* empty body from the scheduler */ }
  const parsed = bodySchema.safeParse(raw ?? {});
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
  // Only the scheduled job sends. A signed-in admin can only read the report.
  const dryRun = !scheduled || parsed.data.dry_run === true;

  let query = admin
    .from('group_pay_pages')
    .select('id, trip_id, title, rsvp_section_id, organizer_email, active, trips!inner(trip_name, user_id)')
    .eq('active', true);
  if (parsed.data.page_id) query = query.eq('id', parsed.data.page_id);
  const { data: pages, error } = await query;
  if (error) return json({ error: 'Could not load pay pages' }, 500);

  const date = easternDate();
  const results: Record<string, unknown>[] = [];
  for (const page of pages ?? []) {
    // deno-lint-ignore no-explicit-any
    const trip = (page as any).trips;
    const { payments, rsvps } = await loadTourData(admin, page);
    const report = buildReport({ title: page.title, tripName: trip.trip_name, payments, rsvps, reportDate: date });

    if (dryRun) {
      results.push({ page_id: page.id, status: 'preview', subject: report.subject, html: report.html, total: report.total, payments, unpaid: report.unpaid });
      continue;
    }
    const to = normalizeEmail(page.organizer_email);
    if (!to) { results.push({ page_id: page.id, status: 'skipped', reason: 'No organizer email set' }); continue; }

    const key = `group-pay-report-${page.id}-${date}`;
    const { data: prior } = await admin.from('email_logs').select('id').eq('idempotency_key', key).eq('status', 'sent').maybeSingle();
    if (prior) { results.push({ page_id: page.id, status: 'skipped', reason: 'Already sent today' }); continue; }

    const brand = await resolveAgentBranding(admin, trip.user_id);
    const sent = await deliverGroupEmail(
      { audience: 'client', to, subject: report.subject, html: report.html },
      Deno.env.get('RESEND_API_KEY'), brand.from, brand.replyTo, key,
    );
    const { error: logErr } = await admin.from('email_logs').insert({
      user_id: trip.user_id, to_email: to, subject: report.subject, template: 'group_pay_report',
      status: sent.status, error_message: sent.error, provider_message_id: sent.id,
      sent_at: new Date().toISOString(), idempotency_key: key, attempt_count: 1,
      metadata: { group_pay_page_id: page.id, trip_id: page.trip_id, total: report.total, payments: payments.length, unpaid: report.unpaid.length },
    });
    if (logErr) console.error('[group-pay-report] email log failed:', logErr.message);
    results.push({ page_id: page.id, status: sent.status });
  }
  return json({ date, results });
});
