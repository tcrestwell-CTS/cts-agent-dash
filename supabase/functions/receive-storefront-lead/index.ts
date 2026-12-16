import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { checkRateLimit, getClientIP, rateLimitResponse } from "../_shared/rate-limiter.ts";
import { verify_turnstile } from "../_shared/turnstile.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const limited = checkRateLimit(`storefront-lead:${getClientIP(req)}`, 5, 60);
  if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);

  try {
    const body = await req.json().catch(() => ({}));
    const blocked = await verify_turnstile(req, body, "storefront_inquiry", corsHeaders);
    if (blocked) return blocked;
    const slug = text(body.storefront_slug, 120).toLowerCase();
    const firstName = text(body.first_name, 100);
    const lastName = text(body.last_name, 100);
    const email = text(body.email, 320).toLowerCase();
    if (!slug || !firstName || !lastName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Name, email, and a valid storefront are required" }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);
    const { data: agent } = await supabase
      .from("profiles")
      .select("user_id, storefront_slug")
      .eq("storefront_slug", slug)
      .eq("storefront_enabled", true)
      .maybeSingle();
    if (!agent) return json({ error: "This storefront is not accepting requests" }, 404);

    const { data: inserted, error } = await supabase.from("quote_requests").insert({
      first_name: firstName,
      last_name: lastName,
      email,
      phone: text(body.phone, 40) || null,
      trip_type: text(body.trip_type, 120) || "Other",
      destination: text(body.destination, 200) || null,
      departure_date: /^\d{4}-\d{2}-\d{2}$/.test(body.departure_date) ? body.departure_date : null,
      travelers_adults: Math.max(1, Math.min(30, Number(body.travelers_adults) || 1)),
      travelers_children: Math.max(0, Math.min(30, Number(body.travelers_children) || 0)),
      message: text(body.message, 5000) || null,
      lead_source: "agent_storefront",
      funnel_slug: agent.storefront_slug,
      assigned_agent_id: agent.user_id,
      assigned_at: new Date().toISOString(),
      status: "new",
    }).select("id").single();
    if (error || !inserted) {
      console.error("Storefront lead insert failed", error?.message);
      return json({ error: "We couldn't send your request" }, 500);
    }

    for (const functionName of ["qualify-lead", "notify-lead-assigned"]) {
      fetch(`${supabaseUrl}/functions/v1/${functionName}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ lead_id: inserted.id }),
      }).catch(() => console.error(`${functionName} dispatch failed`));
    }
    return json({ received: true });
  } catch (error) {
    console.error("Storefront lead failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "We couldn't send your request" }, 500);
  }
});
