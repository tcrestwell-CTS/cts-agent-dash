// =============================================================================
// travel-club-announcement
// Admin-only. Announces the Virginia Wine Expo weekend to eligible Travel Club
// members. DRY RUN by default: reports the audience and one rendered email and
// sends nothing. A real send needs an admin's signed-in session AND
// { send: true, confirm: "<campaign key>" } plus price, deposit and trip_link.
// Never writes to travel_club_members or trips.
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3.23.8";
import {
  CAMPAIGN_ID, CAMPAIGN_KEY, FINAL_RECIPIENT_STATUSES, FROM_DOMAIN, FROM_EMAIL, FROM_NAME,
  maskEmail, type Member, mergeVarsFor, renderHtml, renderText, REPLY_TO, selectAudience,
  sendParamProblems, SUBJECT, TEXT_TEMPLATE,
} from "./announcement.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FROM = `${FROM_NAME} <${FROM_EMAIL}>`;
const SEND_GAP_MS = 600; // stays under Resend's per-second limit

const BodySchema = z.object({
  send: z.boolean().optional(),
  confirm: z.string().max(100).optional(),
  price: z.string().max(40).optional(),
  deposit: z.string().max(40).optional(),
  trip_link: z.string().max(500).optional(),
  batch_size: z.number().int().min(1).max(25).optional(),
  max_recipients: z.number().int().min(1).max(200).optional(),
}).strict();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function unsubscribeUrl(email: string): Promise<string | null> {
  const secret = Deno.env.get("UNSUBSCRIBE_HMAC_SECRET");
  if (!secret) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${email}:${CAMPAIGN_ID}`)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  const token = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${SUPABASE_URL}/functions/v1/unsubscribe?e=${encodeURIComponent(email)}&c=${CAMPAIGN_ID}&t=${token}`;
}

/** verified: true/false when Resend answers, null when the key cannot list domains. */
async function senderDomainStatus(apiKey: string | undefined): Promise<{ verified: boolean | null; status: string }> {
  if (!apiKey) return { verified: null, status: "RESEND_API_KEY is not set" };
  try {
    const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!res.ok) return { verified: null, status: `could not check (Resend answered ${res.status}; the key may be sending-only)` };
    const body = await res.json();
    const domain = (body?.data ?? []).find((d: { name?: string }) => String(d.name).toLowerCase() === FROM_DOMAIN);
    if (!domain) return { verified: false, status: "not found in this Resend account" };
    return { verified: domain.status === "verified", status: String(domain.status) };
  } catch (err) {
    return { verified: null, status: `could not check (${(err as Error).message})` };
  }
}

// deno-lint-ignore no-explicit-any
async function fetchAll<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  // ---- Admin only (dry run included: the report describes member data) ----
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Unauthorized" }, 401);
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) return json({ error: "Unauthorized" }, 401);
  const { data: roleRows, error: roleErr } = await admin
    .from("user_roles").select("role").eq("user_id", userData.user.id).eq("role", "admin");
  if (roleErr || !roleRows?.length) return json({ error: "Forbidden: admin only" }, 403);

  let raw: unknown = {};
  try { const text = await req.text(); raw = text ? JSON.parse(text) : {}; } catch { return json({ error: "Invalid JSON" }, 400); }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) return json({ error: parsed.error.flatten() }, 400);
  const body = parsed.data;
  const params = { price: body.price, deposit: body.deposit, trip_link: body.trip_link };

  try {
    // ---- Audience ----
    const [members, suppressions, logged] = await Promise.all([
      fetchAll<Member>((a, b) => admin.from("travel_club_members")
        .select("id, email, first_name, marketing_consent, status").order("created_at").order("id").range(a, b)),
      fetchAll<{ email: string; reason: string }>((a, b) => admin.from("email_suppressions")
        .select("email, reason").order("email").range(a, b)),
      fetchAll<{ email: string; status: string }>((a, b) => admin.from("campaign_recipients")
        .select("email, status").eq("campaign_id", CAMPAIGN_ID).order("id").range(a, b)),
    ]);
    const audience = selectAudience(members, suppressions);
    const loggedStatus = new Map(logged.map((r) => [r.email.toLowerCase(), r.status]));
    const alreadyHandled = audience.eligible.filter((m) => {
      const s = loggedStatus.get(m.email);
      return s !== undefined && s !== "failed";
    });
    const pending = audience.eligible.filter((m) => !alreadyHandled.includes(m));

    const apiKey = Deno.env.get("RESEND_API_KEY");
    const domain = await senderDomainStatus(apiKey);
    const paramProblems = sendParamProblems(params);

    const report = {
      campaign_key: CAMPAIGN_KEY,
      total_members: audience.total_members,
      eligible_count: audience.eligible.length,
      excluded_count: audience.total_members - audience.eligible.length,
      excluded_by_reason: audience.excluded,
      already_sent_this_campaign: alreadyHandled.length,
      would_send_now: pending.length,
      sender: { from: FROM, reply_to: REPLY_TO, domain: FROM_DOMAIN, domain_verified: domain.verified, domain_status: domain.status },
    };

    // ---- DRY RUN (default) ----
    if (body.send !== true) {
      const sample = audience.eligible[0] ?? { id: "", email: "member@example.com", first_name: null };
      const link = audience.eligible[0] ? await unsubscribeUrl(sample.email) : null;
      const vars = mergeVarsFor(sample, params, link ? link.replace(/t=[^&]+$/, "t=<signed-per-recipient>") : "<signed unsubscribe link, unique per recipient>");
      return json({
        mode: "dry_run",
        nothing_was_sent: true,
        ...report,
        ready_to_send: paramProblems.length === 0 && domain.verified !== false && Boolean(apiKey),
        blocking_problems: [
          ...paramProblems,
          ...(domain.verified === false ? [`sender domain ${FROM_DOMAIN} is not verified in Resend (${domain.status})`] : []),
          ...(apiKey ? [] : ["RESEND_API_KEY is not set"]),
        ],
        sample_recipients_masked: audience.eligible.slice(0, 3).map((m) => maskEmail(m.email)),
        preview: {
          for: `first name "${vars.first_name}"`,
          subject: SUBJECT,
          text: renderText(vars),
          html: renderHtml(vars),
        },
      });
    }

    // ---- REAL SEND ----
    if (body.confirm !== CAMPAIGN_KEY) {
      return json({ error: `Refused: a real send needs confirm: "${CAMPAIGN_KEY}"`, nothing_was_sent: true }, 400);
    }
    if (paramProblems.length) return json({ error: "Refused: fix the merge values first", problems: paramProblems, nothing_was_sent: true }, 400);
    if (!apiKey) return json({ error: "Refused: RESEND_API_KEY is not set", nothing_was_sent: true }, 503);
    if (domain.verified === false) {
      return json({ error: `Refused: sender domain ${FROM_DOMAIN} is not verified in Resend (${domain.status})`, nothing_was_sent: true }, 409);
    }
    if (!Deno.env.get("UNSUBSCRIBE_HMAC_SECRET")) return json({ error: "Refused: unsubscribe links cannot be signed", nothing_was_sent: true }, 503);

    // One campaign row (fixed id). Created as "sending" so the CRM campaign sender cannot re-send it.
    const { error: campErr } = await admin.from("campaigns").upsert({
      id: CAMPAIGN_ID, name: CAMPAIGN_KEY, subject: SUBJECT, from_name: FROM_NAME, from_email: FROM_EMAIL,
      reply_to: REPLY_TO, body_html: "Rendered by the travel-club-announcement function.", body_text: TEXT_TEMPLATE,
      status: "sending", created_by: userData.user.id, total_recipients: audience.eligible.length,
    }, { onConflict: "id", ignoreDuplicates: true });
    if (campErr) throw new Error(`campaign log: ${campErr.message}`);

    const batchSize = body.batch_size ?? 10;
    const todo = pending.slice(0, body.max_recipients ?? 100);
    const results: Array<{ email: string; result: string; detail?: string }> = [];
    let sent = 0, failed = 0, skipped = 0;

    for (let i = 0; i < todo.length; i += batchSize) {
      for (const member of todo.slice(i, i + batchSize)) {
        const masked = maskEmail(member.email);
        // Claim the address first: the unique (campaign, email) row is what stops a double send.
        let claimed = false;
        const { data: inserted, error: insErr } = await admin.from("campaign_recipients")
          .upsert({ campaign_id: CAMPAIGN_ID, email: member.email, contact_source: "manual", status: "queued",
            merge_data: { first_name: member.first_name ?? "", travel_club_member_id: member.id } },
            { onConflict: "campaign_id,email", ignoreDuplicates: true })
          .select("id");
        if (insErr) { failed++; results.push({ email: masked, result: "failed", detail: `log: ${insErr.message}` }); continue; }
        if (inserted?.length) claimed = true;
        else {
          // Already logged: only a previous failure may be retried.
          const { data: retried } = await admin.from("campaign_recipients")
            .update({ status: "queued", error_message: null })
            .eq("campaign_id", CAMPAIGN_ID).eq("email", member.email).eq("status", "failed").select("id");
          claimed = Boolean(retried?.length);
        }
        if (!claimed) { skipped++; results.push({ email: masked, result: "skipped_already_sent" }); continue; }

        // Re-check suppression right before sending (someone may have unsubscribed mid-run).
        const { data: nowSuppressed } = await admin.from("email_suppressions").select("email").eq("email", member.email).maybeSingle();
        if (nowSuppressed) {
          await admin.from("campaign_recipients").update({ status: "suppressed" }).eq("campaign_id", CAMPAIGN_ID).eq("email", member.email);
          skipped++; results.push({ email: masked, result: "skipped_suppressed" }); continue;
        }

        const unsub = (await unsubscribeUrl(member.email))!;
        const vars = mergeVarsFor(member, params, unsub);
        try {
          const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json",
              "Idempotency-Key": `${CAMPAIGN_KEY}/${member.id}`,
            },
            body: JSON.stringify({
              from: FROM, to: [member.email], reply_to: REPLY_TO, subject: SUBJECT,
              text: renderText(vars), html: renderHtml(vars),
              headers: {
                "List-Unsubscribe": `<${unsub}>, <mailto:${REPLY_TO}?subject=unsubscribe>`,
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
              },
              tags: [{ name: "campaign_id", value: CAMPAIGN_ID }],
            }),
          });
          const text = await res.text();
          if (!res.ok) throw new Error(`Resend [${res.status}]: ${text.slice(0, 300)}`);
          let resendId: string | null = null;
          try { resendId = JSON.parse(text)?.id ?? null; } catch { /* keep null */ }
          await admin.from("campaign_recipients")
            .update({ status: "sent", sent_at: new Date().toISOString(), resend_id: resendId })
            .eq("campaign_id", CAMPAIGN_ID).eq("email", member.email);
          sent++; results.push({ email: masked, result: "sent" });
        } catch (err) {
          const message = (err as Error).message?.slice(0, 500) ?? "send failed";
          await admin.from("campaign_recipients").update({ status: "failed", error_message: message })
            .eq("campaign_id", CAMPAIGN_ID).eq("email", member.email);
          failed++; results.push({ email: masked, result: "failed", detail: message });
        }
        await new Promise((resolve) => setTimeout(resolve, SEND_GAP_MS));
      }
    }

    const after = await fetchAll<{ status: string }>((a, b) => admin.from("campaign_recipients")
      .select("status").eq("campaign_id", CAMPAIGN_ID).order("id").range(a, b));
    const totalSent = after.filter((r) => FINAL_RECIPIENT_STATUSES.has(r.status) && r.status !== "suppressed").length;
    const remaining = pending.length - todo.length + failed;
    await admin.from("campaigns").update({
      total_recipients: audience.eligible.length, total_sent: totalSent,
      ...(remaining === 0 && totalSent > 0 ? { status: "sent", sent_at: new Date().toISOString() } : {}),
    }).eq("id", CAMPAIGN_ID);

    return json({
      mode: "send", ...report,
      this_run: { attempted: todo.length, sent, failed, skipped, batch_size: batchSize },
      remaining_to_send: remaining,
      results,
    });
  } catch (err) {
    console.error("travel-club-announcement error:", err);
    return json({ error: (err as Error).message }, 500);
  }
});
