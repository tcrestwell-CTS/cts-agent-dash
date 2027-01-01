// email-automations-run — daily runner for supplier-triggered email automations.
//
// For each active rule it finds the owner advisor's bookings, payments or trips
// that match today, skips anything already sent for that rule, skips
// do-not-email addresses and clients at the daily limit, then sends through
// send-email and records the result.
//
// It only sends when called by the daily scheduled job AND the admin-only
// "live sending" switch is on. In every other case (switch off, or a signed-in
// admin calling it) it is a dry run: it lists what it would send and writes nothing.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { getRequestUser, hasAnyRole, isInternalCaller } from "../_shared/internal-auth.ts";
import { authenticateCronRequest } from "../_shared/cron-auth.ts";
import {
  addDays, CATCH_UP_DAYS, dailyCapReached, decideSend, FINAL_PAYMENT_TYPES,
  type AutomationEvent, type AutomationTrigger,
} from "../_shared/email-automation-rules.ts";
import {
  type AutomationRule, loadRuleTemplate, loadSenderNames, renderRuleEmail, sendAutomationEmail,
} from "../_shared/email-automation-delivery.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});

const bodySchema = z.object({ dry_run: z.boolean().optional(), rule_id: z.string().uuid().optional() });
const MAX_PER_RULE = 200;
const INACTIVE_TRIP = ["cancelled", "archived"];

const fmtDate = (d: string | null | undefined) => d
  ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
  : "";
const fmtMoney = (n: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(n || 0));

interface Candidate {
  targetType: "booking" | "payment" | "trip";
  targetId: string;
  tripId: string | null;
  bookingId: string | null;
  event: AutomationEvent;
  amount?: number | null;
  dueDate?: string | null;
}

/** Rows that could match a rule today. Ownership and timing are re-checked per row. */
async function findCandidates(admin: SupabaseClient, rule: AutomationRule, today: string): Promise<Candidate[]> {
  const earliest = addDays(today, -CATCH_UP_DAYS);
  const trigger = rule.trigger_type as AutomationTrigger;

  if (trigger === "booking_confirmed") {
    let q = admin.from("bookings")
      .select("id, trip_id, confirmed_at")
      .eq("user_id", rule.user_id).eq("status", "confirmed")
      .gte("confirmed_at", rule.activated_at!).gte("confirmed_at", `${earliest}T00:00:00Z`)
      .order("confirmed_at").limit(MAX_PER_RULE);
    if (rule.supplier_id) q = q.eq("supplier_id", rule.supplier_id);
    const { data, error } = await q;
    if (error) throw error;
    return (data || []).map((b) => ({
      targetType: "booking", targetId: b.id, tripId: b.trip_id, bookingId: b.id,
      event: { date: b.confirmed_at, timestamp: b.confirmed_at },
    }));
  }

  if (trigger === "deposit_paid") {
    const { data, error } = await admin.from("trip_payments")
      .select("id, trip_id, booking_id, amount, payment_date, due_date, updated_at")
      .eq("payment_type", "deposit").eq("status", "paid")
      .gte("updated_at", rule.activated_at!).gte("payment_date", earliest)
      .order("payment_date").limit(MAX_PER_RULE * 5);
    if (error) throw error;
    return (data || []).map((p) => ({
      targetType: "payment", targetId: p.id, tripId: p.trip_id, bookingId: p.booking_id,
      event: { date: p.payment_date, timestamp: p.updated_at }, amount: p.amount, dueDate: p.due_date,
    }));
  }

  if (trigger === "final_payment_due") {
    const { data, error } = await admin.from("trip_payments")
      .select("id, trip_id, booking_id, amount, due_date")
      .in("payment_type", FINAL_PAYMENT_TYPES).eq("status", "pending")
      .gte("due_date", addDays(earliest, rule.offset_days)).lte("due_date", addDays(today, rule.offset_days))
      .order("due_date").limit(MAX_PER_RULE * 5);
    if (error) throw error;
    return (data || []).map((p) => ({
      targetType: "payment", targetId: p.id, tripId: p.trip_id, bookingId: p.booking_id,
      event: { date: p.due_date }, amount: p.amount, dueDate: p.due_date,
    }));
  }

  const column = trigger === "before_departure" ? "depart_date" : "return_date";
  const from = trigger === "before_departure" ? addDays(earliest, rule.offset_days) : addDays(earliest, -rule.offset_days);
  const to = trigger === "before_departure" ? addDays(today, rule.offset_days) : addDays(today, -rule.offset_days);
  const { data, error } = await admin.from("trips")
    .select(`id, ${column}`)
    .eq("user_id", rule.user_id).gte(column, from).lte(column, to)
    .order(column).limit(MAX_PER_RULE);
  if (error) throw error;
  return ((data || []) as unknown as Array<Record<string, string>>).map((t) => ({
    targetType: "trip", targetId: t.id, tripId: t.id, bookingId: null, event: { date: t[column] },
  }));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // The daily scheduled job, an internal caller, or a signed-in admin (dry run only).
  const scheduled = isInternalCaller(req) || authenticateCronRequest(req) === null;
  if (!scheduled) {
    const user = await getRequestUser(req);
    if (!user) return json({ error: "Unauthorized" }, 401);
    if (!(await hasAnyRole(user.id, ["admin"]))) return json({ error: "Forbidden" }, 403);
  }

  let raw: unknown = {};
  try { raw = await req.json(); } catch { /* empty body from the scheduler */ }
  const parsed = bodySchema.safeParse(raw ?? {});
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);

  const { data: settings } = await admin.from("email_automation_settings").select("live_sending, daily_cap_per_client").maybeSingle();
  const live = settings?.live_sending === true;
  const cap = settings?.daily_cap_per_client ?? 2;
  const dryRun = !scheduled || parsed.data.dry_run === true || !live;

  const today = new Date().toISOString().slice(0, 10);
  let ruleQuery = admin.from("email_automation_rules").select("*").eq("is_active", true).not("activated_at", "is", null);
  if (parsed.data.rule_id) ruleQuery = ruleQuery.eq("id", parsed.data.rule_id);
  const { data: rules, error: rulesError } = await ruleQuery;
  if (rulesError) return json({ error: "Could not load automations" }, 500);

  const summary = { sent: 0, failed: 0, skipped: 0, would_send: 0, already_sent: 0, held_for_daily_limit: 0 };
  const results: Array<Record<string, unknown>> = [];
  const sentThisRun = new Map<string, number>();

  for (const rule of (rules || []) as AutomationRule[]) {
    try {
      const templateBody = await loadRuleTemplate(admin, rule);
      if (!templateBody) { results.push({ rule_id: rule.id, problem: "template_unavailable" }); continue; }

      const candidates = await findCandidates(admin, rule, today);
      if (!candidates.length) continue;

      const { data: done } = await admin.from("email_automation_sends")
        .select("target_type, target_id").eq("rule_id", rule.id).eq("is_test", false)
        .in("target_id", candidates.map((c) => c.targetId));
      const alreadySent = new Set((done || []).map((d) => `${d.target_type}:${d.target_id}`));
      const names = await loadSenderNames(admin, rule.user_id);
      let handled = 0;

      for (const c of candidates) {
        if (handled >= MAX_PER_RULE) break;
        if (alreadySent.has(`${c.targetType}:${c.targetId}`)) { summary.already_sent++; continue; }
        if (!decideSend({ ...rule, trigger_type: rule.trigger_type as AutomationTrigger }, c.event, today).send) continue;
        if (!c.tripId) continue;

        // The rule only acts on its owner's own, active trips.
        const { data: trip } = await admin.from("trips")
          .select("id, user_id, client_id, trip_name, destination, depart_date, return_date, status")
          .eq("id", c.tripId).maybeSingle();
        if (!trip || trip.user_id !== rule.user_id || !trip.client_id || INACTIVE_TRIP.includes(trip.status)) continue;

        const { data: tripBookings } = await admin.from("bookings")
          .select("id, supplier_id, confirmation_number, status").eq("trip_id", trip.id).neq("status", "cancelled");
        const linked = c.bookingId ? (tripBookings || []).find((b) => b.id === c.bookingId) : null;
        if (c.bookingId && c.targetType === "booking" && !linked) continue;
        const booking = linked
          ?? (rule.supplier_id ? (tripBookings || []).find((b) => b.supplier_id === rule.supplier_id) : (tripBookings || [])[0])
          ?? null;
        if (rule.supplier_id && booking?.supplier_id !== rule.supplier_id) continue;

        const { data: client } = await admin.from("clients")
          .select("id, name, email, first_name, preferred_first_name").eq("id", trip.client_id).maybeSingle();
        const to = String(client?.email || "").trim().toLowerCase();
        if (!client || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) continue;
        handled++;

        let supplierName = "";
        if (booking?.supplier_id) {
          const { data: supplier } = await admin.from("suppliers").select("name").eq("id", booking.supplier_id).maybeSingle();
          supplierName = supplier?.name || "";
        }
        const email = renderRuleEmail(rule, templateBody, {
          client_name: client.preferred_first_name || client.first_name || client.name,
          trip_name: trip.trip_name,
          destination: trip.destination,
          depart_date: fmtDate(trip.depart_date),
          return_date: fmtDate(trip.return_date),
          travel_dates: trip.depart_date && trip.return_date ? `${fmtDate(trip.depart_date)} to ${fmtDate(trip.return_date)}` : "",
          supplier_name: supplierName,
          confirmation_number: booking?.confirmation_number,
          amount_due: c.amount != null ? fmtMoney(c.amount) : "",
          due_date: fmtDate(c.dueDate),
          ...names,
        });
        const base = {
          rule_id: rule.id, user_id: rule.user_id, target_type: c.targetType, target_id: c.targetId,
          trip_id: trip.id, client_id: client.id, recipient_email: to, subject: email.subject.slice(0, 200),
        };

        const { data: suppressed } = await admin.from("email_suppressions").select("email").eq("email", to).maybeSingle();
        const skipReason = suppressed ? "do_not_email" : email.unfilled.length ? "template_has_unfilled_fields" : null;

        if (!skipReason) {
          const { count } = await admin.from("email_automation_sends")
            .select("id", { count: "exact", head: true })
            .eq("recipient_email", to).eq("status", "sent").eq("is_test", false).gte("sent_at", `${today}T00:00:00Z`);
          if (dailyCapReached((count ?? 0) + (sentThisRun.get(to) ?? 0), cap)) {
            // Not recorded, so tomorrow's run can still send it within the catch-up window.
            summary.held_for_daily_limit++;
            results.push({ rule_id: rule.id, target: c.targetId, recipient: to, held: "daily_limit" });
            continue;
          }
        }

        if (dryRun) {
          if (skipReason) { summary.skipped++; results.push({ rule_id: rule.id, target: c.targetId, recipient: to, would_skip: skipReason }); }
          else {
            summary.would_send++;
            sentThisRun.set(to, (sentThisRun.get(to) ?? 0) + 1);
            results.push({ rule_id: rule.id, target: c.targetId, recipient: to, subject: base.subject, would_send: true });
          }
          continue;
        }

        // Claim first: the database refuses a second row for the same rule and target.
        const { data: row, error: claimError } = await admin.from("email_automation_sends")
          .insert({ ...base, status: skipReason ? "skipped" : "pending", skip_reason: skipReason })
          .select("id").single();
        if (claimError || !row) { summary.already_sent++; continue; }
        if (skipReason) { summary.skipped++; continue; }

        const result = await sendAutomationEmail({
          rule, sendId: row.id, to, subject: base.subject, body: email.body, clientId: client.id, isTest: false,
        });
        await admin.from("email_automation_sends").update(result.ok
          ? { status: "sent", provider_message_id: result.providerId, sent_at: new Date().toISOString() }
          : { status: "failed", error_message: result.error }).eq("id", row.id);
        if (result.ok) { summary.sent++; sentThisRun.set(to, (sentThisRun.get(to) ?? 0) + 1); }
        else summary.failed++;
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      console.error("automation rule failed", rule.id, e);
      results.push({ rule_id: rule.id, problem: "rule_failed" });
    }
  }

  return json({ ok: true, dry_run: dryRun, live_sending: live, date: today, rules: (rules || []).length, ...summary, results });
});
