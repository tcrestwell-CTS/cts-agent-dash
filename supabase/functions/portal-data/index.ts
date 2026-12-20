// Portal data edge function – client portal API
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Resend } from "https://esm.sh/resend@4.0.0";
import { resolveBrandRow } from "../_shared/agent-branding.ts";
import { resolveEmailSender } from "../_shared/email-sender.ts";
import { escapeHtml } from "../_shared/rentalEmail.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-portal-token",
};

async function validatePortalToken(supabase: any, token: string) {
  const { data: session } = await supabase
    .from("client_portal_sessions")
    .select("client_id, email, expires_at, verified_at, portal_access_version")
    .eq("token", token)
    .gt("expires_at", new Date().toISOString())
    .not("verified_at", "is", null)
    .maybeSingle();

  return session;
}

const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const url = new URL(req.url);
    const resource = url.searchParams.get("resource");

    // ── Health check endpoint (no auth required) ──────────────────────────────
    if (resource === "health") {
      const startMs = Date.now();
      const checks: Record<string, { ok: boolean; latency_ms?: number; error?: string }> = {};

      // 1. Database connectivity – lightweight ping via count query
      try {
        const dbStart = Date.now();
        const { error: dbErr } = await supabase
          .from("client_portal_sessions")
          .select("id", { count: "exact", head: true });
        checks.database = dbErr
          ? { ok: false, error: dbErr.message }
          : { ok: true, latency_ms: Date.now() - dbStart };
      } catch (e: any) {
        checks.database = { ok: false, error: e?.message ?? "unknown" };
      }

      // 2. Session table readable (validates service-role key scope)
      try {
        const tblStart = Date.now();
        const { error: tblErr } = await supabase
          .from("clients")
          .select("id", { count: "exact", head: true });
        checks.clients_table = tblErr
          ? { ok: false, error: tblErr.message }
          : { ok: true, latency_ms: Date.now() - tblStart };
      } catch (e: any) {
        checks.clients_table = { ok: false, error: e?.message ?? "unknown" };
      }

      // 3. Env vars present
      const envVars = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
      const missingEnv = envVars.filter((v) => !Deno.env.get(v));
      checks.env = missingEnv.length === 0
        ? { ok: true }
        : { ok: false, error: `Missing: ${missingEnv.join(", ")}` };

      const allOk = Object.values(checks).every((c) => c.ok);
      const status = allOk ? "healthy" : "degraded";

      return new Response(
        JSON.stringify({
          status,
          function: "portal-data",
          timestamp: new Date().toISOString(),
          total_latency_ms: Date.now() - startMs,
          checks,
        }),
        {
          status: allOk ? 200 : 503,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // ── Auth-gated resources (dual auth: JWT or legacy portal token) ─────────
    let clientId: string | null = null;
    let presentedAccessVersion: number | null = null;

    // 1. Try Supabase Auth JWT first
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const jwt = authHeader.substring(7);
      try {
        const { data: { user }, error: userErr } = await supabase.auth.getUser(jwt);
        if (user && !userErr) {
          const { data: cp } = await supabase
            .from("client_profiles")
            .select("client_id, portal_access_version")
            .eq("auth_user_id", user.id)
            .maybeSingle();
          if (cp) {
            clientId = cp.client_id;
            presentedAccessVersion = cp.portal_access_version;
          }
        }
      } catch (e) {
        console.error("JWT auth error:", e);
      }
    }

    // 2. Fall back to legacy portal token
    if (!clientId) {
      const portalToken = req.headers.get("x-portal-token");
      if (portalToken) {
        const session = await validatePortalToken(supabase, portalToken);
        if (session) {
          clientId = session.client_id;
          presentedAccessVersion = session.portal_access_version;
        }
      }
    }

    if (clientId) {
      const { data: accessClient } = await supabase
        .from("clients").select("portal_access_version").eq("id", clientId).maybeSingle();
      if (!accessClient || presentedAccessVersion !== accessClient.portal_access_version) clientId = null;
    }
    if (!clientId) {
      return new Response(JSON.stringify({ error: "Portal access has been reset. Please verify your email again." }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Helper: find ALL client IDs sharing the same email (handles duplicate client records)
    async function getAllClientIds(): Promise<string[]> {
      const { data: client } = await supabase
        .from("clients")
        .select("email")
        .eq("id", clientId)
        .single();

      if (!client?.email) return [clientId] as string[];

      const { data: siblings } = await supabase
        .from("clients")
        .select("id")
        .eq("email", client.email);

      if (!siblings?.length) return [clientId] as string[];

      return [...new Set(siblings.map((c: any) => c.id))];
    }

    // Helper: find trips where this client is a travel companion (via email match)
    async function getCompanionTripIds(): Promise<string[]> {
      const { data: client } = await supabase
        .from("clients")
        .select("email")
        .eq("id", clientId)
        .single();

      if (!client?.email) return [];

      const tripIdSet = new Set<string>();
      const allClientIds = await getAllClientIds();

      // 1) Booking-level companion linkage (legacy path)
      const { data: companions } = await supabase
        .from("client_companions")
        .select("id")
        .eq("email", client.email);

      if (companions?.length) {
        const companionIds = companions.map((c: any) => c.id);
        const { data: travelerLinks } = await supabase
          .from("booking_travelers")
          .select("booking_id")
          .in("companion_id", companionIds);

        if (travelerLinks?.length) {
          const bookingIds = travelerLinks.map((t: any) => t.booking_id);
          const { data: bookings } = await supabase
            .from("bookings")
            .select("trip_id")
            .in("id", bookingIds)
            .not("trip_id", "is", null);
          (bookings || []).forEach((b: any) => b.trip_id && tripIdSet.add(b.trip_id));
        }
      }

      // 2) Trip-level traveler linkage (by linked_client_id sibling or email)
      const { data: tripTravelers } = await supabase
        .from("trip_travelers")
        .select("trip_id, linked_client_id, email")
        .or(
          `linked_client_id.in.(${allClientIds.join(",")}),email.eq.${client.email}`
        );
      (tripTravelers || []).forEach((t: any) => t.trip_id && tripIdSet.add(t.trip_id));

      return [...tripIdSet];
    }

    if (resource === "dashboard") {
      // Get all client IDs for this email (handles duplicates)
      const allClientIds = await getAllClientIds();

      // Get client info + own trips + recent payments + agent profile
      const [clientRes, tripsRes, companionTripIds, paymentsRes, messagesRes] = await Promise.all([
        supabase.from("clients").select("id, name, first_name, last_name, email, user_id").eq("id", clientId).single(),
        supabase.from("trips").select("id, trip_name, destination, depart_date, return_date, status, total_gross_sales").in("client_id", allClientIds).neq("status", "archived").neq("status", "cancelled").order("depart_date", { ascending: false }),
        getCompanionTripIds(),
        supabase.from("trip_payments").select("id, amount, payment_date, status, payment_type, trip_id, due_date").eq("status", "pending").order("due_date", { ascending: true }).limit(5),
        supabase.from("portal_messages").select("id, message, sender_type, created_at, read_at").eq("client_id", clientId).order("created_at", { ascending: false }).limit(5),
      ]);

      // Fetch companion trips that aren't already in the own-trips list
      const ownTripIds = new Set((tripsRes.data || []).map((t: any) => t.id));
      const extraTripIds = companionTripIds.filter((id: string) => !ownTripIds.has(id));
      let companionTrips: any[] = [];
      if (extraTripIds.length > 0) {
        const { data } = await supabase
          .from("trips")
          .select("id, trip_name, destination, depart_date, return_date, status, total_gross_sales")
          .in("id", extraTripIds)
          .neq("status", "archived")
          .neq("status", "cancelled");
        companionTrips = data || [];
      }

      const allTrips = [...(tripsRes.data || []), ...companionTrips].sort(
        (a: any, b: any) => new Date(b.depart_date || 0).getTime() - new Date(a.depart_date || 0).getTime()
      );

      // Filter payments to only those for this client's trips
      const tripIds = allTrips.map((t: any) => t.id);
      const clientPayments = (paymentsRes.data || []).filter((p: any) => tripIds.includes(p.trip_id));

      // Fetch agent profile + branding for the client's assigned agent
      let agent = null;
      let branding = null;
      if (clientRes.data?.user_id) {
        const [agentRes, brandingRes, agentAuthRes] = await Promise.all([
          supabase
            .from("profiles")
            .select("full_name, avatar_url, phone, job_title, clia_number, ccra_number, asta_number, embarc_number")
            .eq("user_id", clientRes.data.user_id)
            .single(),
          resolveBrandRow(supabase, clientRes.data.user_id).then((data) => ({ data })),
          // Agent email lives in auth.users, not profiles — same lookup
          // pattern already used elsewhere in this file for agent emails
          // (e.g. approve-itinerary, notify-payment-method).
          supabase.auth.admin.getUserById(clientRes.data.user_id),
        ]);
        agent = agentRes.data
          ? { ...agentRes.data, email: agentAuthRes.data?.user?.email ?? null }
          : null;
        branding = brandingRes.data;
      }

      return new Response(JSON.stringify({
        client: clientRes.data,
        agent,
        branding,
        trips: allTrips,
        upcoming_payments: clientPayments,
        recent_messages: messagesRes.data || [],
        unread_messages: (messagesRes.data || []).filter((m: any) => m.sender_type === "agent" && !m.read_at).length,
      }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "trips") {
      const allClientIds = await getAllClientIds();
      const [ownTripsRes, companionTripIds2] = await Promise.all([
        supabase
          .from("trips")
          .select("id, trip_name, destination, depart_date, return_date, status, total_gross_sales, notes, trip_type, cover_image_url")
          .in("client_id", allClientIds)
          .neq("status", "archived")
          .neq("status", "cancelled")
          .order("depart_date", { ascending: false }),
        getCompanionTripIds(),
      ]);

      const ownIds = new Set((ownTripsRes.data || []).map((t: any) => t.id));
      const extraIds = companionTripIds2.filter((id: string) => !ownIds.has(id));
      let extraTrips: any[] = [];
      if (extraIds.length > 0) {
        const { data } = await supabase
          .from("trips")
          .select("id, trip_name, destination, depart_date, return_date, status, total_gross_sales, notes, trip_type, cover_image_url")
          .in("id", extraIds)
          .neq("status", "archived")
          .neq("status", "cancelled");
        extraTrips = data || [];
      }

      const allTrips2 = [...(ownTripsRes.data || []), ...extraTrips].sort(
        (a: any, b: any) => new Date(b.depart_date || 0).getTime() - new Date(a.depart_date || 0).getTime()
      );

      return new Response(JSON.stringify({ trips: allTrips2 }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "trip-detail") {
      const tripId = url.searchParams.get("tripId");
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Check if client owns the trip OR is a companion on it
      const [allClientIds, companionTripIds3] = await Promise.all([
        getAllClientIds(),
        getCompanionTripIds(),
      ]);
      const isCompanion = companionTripIds3.includes(tripId);

      const [tripRes, bookingsRes, paymentsRes, itineraryRes, itinerariesRes, optionBlocksRes, clientRes] = await Promise.all([
        supabase.from("trips").select("*").eq("id", tripId).single(),
        supabase.from("bookings").select("id, confirmation_number, status, total_price, gross_sales, supplier_id, client_selection_locked_at, suppliers(name, supplier_type)").eq("trip_id", tripId).neq("status", "cancelled").neq("status", "archived"),
        supabase.from("trip_payments").select("id, amount, payment_date, due_date, status, payment_type, details, notes, payment_method, stripe_receipt_url, payer_name, payer_email, payer_traveler_id").eq("trip_id", tripId),
        supabase.from("itinerary_items").select("id, day_number, title, description, category, start_time, end_time, location, item_date, notes, sort_order, itinerary_id, option_block_id, image_url, thumbnail_url, gallery_urls").eq("trip_id", tripId).order("day_number", { ascending: true }).order("sort_order", { ascending: true }),
        supabase.from("itineraries").select("id, name, overview, cover_image_url, depart_date, return_date, sort_order").eq("trip_id", tripId).order("sort_order", { ascending: true }),
        supabase.from("option_blocks").select("id, day_number, title, sort_order, itinerary_id").eq("trip_id", tripId).order("sort_order", { ascending: true }),
        supabase.from("clients").select("name, first_name, last_name, email, phone, address_line_1, address_city, address_state, address_zip_code, address_country").eq("id", clientId).single(),
      ]);

      // Fetch the selected cabin/stateroom option (if any) for this trip
      let selectedCabin: any = null;
      if (tripRes.data?.selected_cabin_option_id) {
        const { data: cabinRow } = await supabase
          .from("trip_cabin_options")
          .select("id, category_name, description, price_per_person, deposit_amount, capacity, image_url")
          .eq("id", tripRes.data.selected_cabin_option_id)
          .maybeSingle();
        selectedCabin = cabinRow || null;
      }

      // Fetch pricing lines (client-facing sell prices only) for all bookings
      // Map supplier_type to portal booking_type
      const supplierTypeToBookingType = (st: string | null): string => {
        if (!st) return "other";
        const map: Record<string, string> = {
          airline: "flight", hotel: "hotel", cruise: "cruise",
          car_rental: "car_rental", tour_operator: "tour", insurance: "insurance",
          transfer: "transfer", dmc: "tour",
        };
        return map[st.toLowerCase()] || "other";
      };

      // Transform bookings to portal shape
      const rawBookings = bookingsRes.data || [];
      const tripData = tripRes.data;
      const portalBookings = rawBookings.map((b: any) => ({
        id: b.id,
        booking_reference: b.confirmation_number,
        booking_type: supplierTypeToBookingType(b.suppliers?.supplier_type),
        destination: tripData?.destination || "",
        depart_date: tripData?.depart_date,
        return_date: tripData?.return_date,
        status: b.status,
        total_amount: b.gross_sales || b.total_price || 0,
        travelers: 1,
        trip_name: b.suppliers?.name || tripData?.trip_name || "",
        supplier_id: b.supplier_id,
        gross_sales: b.gross_sales,
        client_selection_locked_at: b.client_selection_locked_at || null,
      }));

      const bookingIds = rawBookings.map((b: any) => b.id);
      let pricingLines: any[] = [];
      if (bookingIds.length > 0) {
        const { data: marginLines } = await supabase
          .from("booking_margin_lines")
          .select("id, booking_id, description, line_type, unit_sell, quantity, total_sell, is_pass_through, sort_order, is_internal, is_optional, deposit_amount")
          .in("booking_id", bookingIds)
          .order("sort_order", { ascending: true });
        const visibleLines: any[] = [];
        const internalTotalsByBooking: Record<string, number> = {};

        (marginLines || []).forEach((l: any) => {
          const parentBooking = portalBookings.find((b: any) => b.id === l.booking_id);
          if (l.is_internal) {
            internalTotalsByBooking[l.booking_id] =
              (internalTotalsByBooking[l.booking_id] || 0) + Number(l.total_sell || 0);
            return;
          }
          visibleLines.push({
            id: l.id,
            booking_id: l.booking_id,
            booking_name: parentBooking?.trip_name || "",
            description: l.description,
            line_type: l.line_type,
            unit_price: l.unit_sell,
            quantity: l.quantity,
            total_price: l.total_sell,
            is_addon: l.is_pass_through || l.line_type === 'addon',
            sort_order: l.sort_order,
            travelers: parentBooking?.travelers || 1,
            is_optional: l.is_optional || false,
            deposit_amount: Number(l.deposit_amount || 0),
          });
        });

        Object.entries(internalTotalsByBooking).forEach(([bookingId, total]) => {
          const parentBooking = portalBookings.find((b: any) => b.id === bookingId);
          visibleLines.unshift({
            id: `internal-rollup-${bookingId}`,
            booking_id: bookingId,
            booking_name: parentBooking?.trip_name || "",
            description: "Package",
            line_type: "package",
            unit_price: total,
            quantity: 1,
            total_price: total,
            is_addon: false,
            sort_order: -1,
            travelers: parentBooking?.travelers || 1,
            is_optional: false,
          });
        });

        pricingLines = visibleLines;
      }

      // Verify the client has access (either owner, sibling client record, or companion)
      if (!tripRes.data || (!allClientIds.includes(tripRes.data.client_id) && !isCompanion)) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let payments = paymentsRes.data || [];

      // Note: itinerary approval no longer auto-creates a full-trip payment record.
      // Each booking handles its own payment or CC authorization separately.

      return new Response(JSON.stringify({
        trip: tripRes.data,
        client: clientRes.data || null,
        bookings: portalBookings,
        payments,
        itinerary: (() => {
          const items = itineraryRes.data || [];
          const approvedId = tripRes.data?.approved_itinerary_id;
          if (!approvedId) return items;
          const filtered = items.filter((i: any) => i.itinerary_id === approvedId);
          return filtered.length > 0 ? filtered : items;
        })(),
        itineraries: (() => {
          const list = itinerariesRes.data || [];
          const approvedId = tripRes.data?.approved_itinerary_id;
          if (!approvedId) return list;
          const chosen = list.filter((i: any) => i.id === approvedId);
          return chosen.length > 0 ? chosen : list;
        })(),
        optionBlocks: (() => {
          const blocks = optionBlocksRes.data || [];
          const approvedId = tripRes.data?.approved_itinerary_id;
          if (!approvedId) return blocks;
          // option_blocks may not have itinerary_id selected; fall back to all
          const filtered = blocks.filter((b: any) =>
            b.itinerary_id ? b.itinerary_id === approvedId : true
          );
          return filtered;
        })(),
        pricingLines,
        selectedCabin,
      }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "approve-itinerary") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { tripId, itineraryId } = await req.json();
      if (!tripId || !itineraryId) {
        return new Response(JSON.stringify({ error: "tripId and itineraryId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify client owns the trip (check all sibling client IDs)
      const allClientIds = await getAllClientIds();

      const { data: tripCheck } = await supabase
        .from("trips")
        .select("id, client_id, user_id, total_gross_sales, deposit_required, deposit_amount, deposit_override, payment_mode, depart_date")
        .eq("id", tripId)
        .single();

      if (!tripCheck || !allClientIds.includes(tripCheck.client_id)) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Update trip with approved itinerary
      const { error: updateError } = await supabase
        .from("trips")
        .update({
          approved_itinerary_id: itineraryId,
          itinerary_approved_at: new Date().toISOString(),
          itinerary_approved_by_client_id: clientId,
        })
        .eq("id", tripId);

      if (updateError) throw updateError;

      // Stamp quote funnel: approved_at on the latest sent/viewed quote for this trip
      try {
        const { data: latestQuote } = await supabase
          .from("quotes")
          .select("id, approved_at")
          .eq("trip_id", tripId)
          .not("sent_at", "is", null)
          .order("sent_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (latestQuote && !latestQuote.approved_at) {
          await supabase
            .from("quotes")
            .update({ approved_at: new Date().toISOString(), status: "approved" })
            .eq("id", latestQuote.id);
        }
      } catch (_) {
        // non-fatal
      }

      // Note: approval no longer creates trip-level payment placeholders.
      // Each booking handles its own payment or CC authorization independently.

      // Send notification message to agent
      const { data: itinData } = await supabase
        .from("itineraries")
        .select("name")
        .eq("id", itineraryId)
        .single();

      const { data: clientData } = await supabase
        .from("clients")
        .select("name")
        .eq("id", clientId)
        .single();

      await supabase.from("portal_messages").insert({
        client_id: clientId,
        agent_user_id: tripCheck.user_id,
        sender_type: "client",
        message: `✅ ${clientData?.name || "Client"} has approved itinerary "${itinData?.name || "Unknown"}" for this trip.`,
      });

      // Insert agent notification so it appears in the bell icon
      await supabase.from("agent_notifications").insert({
        user_id: tripCheck.user_id,
        type: "itinerary_approved",
        title: "Itinerary Approved",
        message: `${clientData?.name || "Client"} approved "${itinData?.name || "Itinerary"}" for their trip.`,
        trip_id: tripId,
      });

      // Send email alert to the agent
      try {
        const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
        if (RESEND_API_KEY) {
          const resend = new Resend(RESEND_API_KEY);

          // Get agent email from auth.users (fall back to profiles)
          const { data: agentUser } = await supabase.auth.admin.getUserById(tripCheck.user_id);
          let agentEmail = agentUser?.user?.email as string | undefined;
          if (!agentEmail) {
            const { data: agentProfile } = await supabase
              .from("profiles")
              .select("email, storefront_email")
              .eq("id", tripCheck.user_id)
              .maybeSingle();
            agentEmail = agentProfile?.email || agentProfile?.storefront_email || undefined;
          }

          // Get branding for styled email
          const branding = await resolveBrandRow(supabase, tripCheck.user_id);

          // Get trip name
          const { data: tripData } = await supabase
            .from("trips")
            .select("trip_name")
            .eq("id", tripId)
            .single();

          const agencyName = branding?.agency_name || "Crestwell Travel Services";
          const primaryColor = branding?.primary_color || "#0D7377";
          const logoUrl = branding?.logo_url || "";
          const { fromEmail, fromName, replyTo } = resolveEmailSender(branding, agencyName);
          const clientName = clientData?.name || "Your client";
          const itineraryName = itinData?.name || "an itinerary";
          const tripName = tripData?.trip_name || "their trip";

          let portalBaseUrl = Deno.env.get("PORTAL_BASE_URL") || "https://app.crestwelltravels.com";
          if (!/^https?:\/\//i.test(portalBaseUrl)) portalBaseUrl = `https://${portalBaseUrl}`;
          const dashboardUrl = portalBaseUrl.replace(/\/client.*$/, "").replace(/\/+$/, "");

          const logoHtml = logoUrl
            ? `<img src="${logoUrl}" alt="${agencyName}" style="max-height: 60px; margin-bottom: 16px;" />`
            : "";

          if (agentEmail) {
            const html = `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
                <div style="text-align: center; margin-bottom: 32px;">
                  ${logoHtml}
                </div>
                <h2 style="color: ${primaryColor}; margin-bottom: 8px;">✅ Itinerary Approved!</h2>
                <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                  Great news! <strong>${clientName}</strong> has approved the itinerary <strong>"${itineraryName}"</strong> for <strong>${tripName}</strong>.
                </p>
                <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                  You can now proceed with confirming bookings and next steps for this trip.
                </p>
                <div style="text-align: center; margin: 32px 0;">
                  <a href="${dashboardUrl}/trips/${tripId}" style="background-color: ${primaryColor}; color: #ffffff; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; display: inline-block;">
                    View Trip Details
                  </a>
                </div>
                <div style="margin-top: 32px; padding-top: 24px; border-top: 1px solid #e5e7eb; text-align: center; color: #6b7280; font-size: 14px;">
                  <p style="margin: 0;">${agencyName}</p>
                </div>
              </div>
            `;

            const subject = `✅ ${clientName} approved "${itineraryName}" — ${tripName}`;
            const sendRes = await resend.emails.send({
              from: `${fromName} <${fromEmail}>`,
              ...(replyTo ? { reply_to: replyTo } : {}),
              to: [agentEmail],
              subject,
              html,
            });

            await supabase.from("email_logs").insert({
              user_id: tripCheck.user_id,
              client_id: clientId,
              to_email: agentEmail,
              subject,
              template: "itinerary_approved_agent",
              status: sendRes?.error ? "failed" : "sent",
              error_message: sendRes?.error ? String(sendRes.error.message || sendRes.error) : null,
              provider_message_id: sendRes?.data?.id || null,
              metadata: { trip_id: tripId, itinerary_id: itineraryId, source: "portal-data" },
            });

            console.log("Itinerary approval notification:", sendRes?.error ? "failed" : "sent");
          }
        } else {
          console.warn("RESEND_API_KEY missing — agent approval email not sent");
        }
      } catch (emailErr) {
        // Don't fail the approval if email fails
        console.error("Failed to send itinerary approval email:", emailErr);
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "invoices") {
      const allClientIds = await getAllClientIds();
      const { data: invoices } = await supabase
        .from("invoices")
        .select("id, invoice_number, invoice_date, total_amount, amount_paid, amount_remaining, status, trip_name")
        .in("client_id", allClientIds)
        .order("invoice_date", { ascending: false });

      return new Response(JSON.stringify({ invoices: invoices || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "invoice-detail") {
      const invoiceId = url.searchParams.get("invoiceId");
      if (!invoiceId) {
        return new Response(JSON.stringify({ error: "invoiceId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const allClientIds = await getAllClientIds();
      const { data: invoice } = await supabase
        .from("invoices")
        .select("id, invoice_number, invoice_date, total_amount, amount_paid, amount_remaining, status, trip_name, client_name, trip_id, created_at, user_id")
        .eq("id", invoiceId)
        .in("client_id", allClientIds)
        .single();

      if (!invoice) {
        return new Response(JSON.stringify({ error: "Invoice not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Fetch client info
      const { data: clientData } = await supabase
        .from("clients")
        .select("name, email, phone")
        .eq("id", clientId)
        .single();

      // Fetch branding from the agent who owns the invoice
      const branding = await resolveBrandRow(supabase, invoice.user_id);

      // Fetch trip dates/destination if linked
      let tripInfo: any = null;
      let payments: any[] = [];
      let lineItems: any[] = [];
      if (invoice.trip_id) {
        const [tripRes, paymentsRes, bookingsRes] = await Promise.all([
          supabase.from("trips").select("destination, depart_date, return_date").eq("id", invoice.trip_id).single(),
          supabase.from("trip_payments")
            .select("id, amount, payment_date, due_date, status, payment_type, details, notes, payment_method, stripe_session_id, stripe_receipt_url")
            .eq("trip_id", invoice.trip_id)
            .order("due_date", { ascending: true, nullsFirst: false }),
          supabase.from("bookings")
            .select("id, trip_name, destination, status, confirmation_number, supplier_confirmation_number, gross_sales, total_price, suppliers:supplier_id(name, supplier_type)")
            .eq("trip_id", invoice.trip_id),
        ]);
        tripInfo = tripRes.data;
        payments = paymentsRes.data || [];
        const bookings = (bookingsRes.data || []).filter((b: any) => b.status !== "cancelled");
        const bookingIds = bookings.map((b: any) => b.id);
        let marginByBooking: Record<string, any[]> = {};
        if (bookingIds.length > 0) {
          const { data: marginRows } = await supabase
            .from("booking_margin_lines")
            .select("booking_id, description, quantity, unit_sell, total_sell, is_pass_through, sort_order, is_internal")
            .in("booking_id", bookingIds)
            .order("sort_order", { ascending: true });
          (marginRows || []).forEach((row: any) => {
            if (row.is_internal) return;
            if (!marginByBooking[row.booking_id]) marginByBooking[row.booking_id] = [];
            marginByBooking[row.booking_id].push(row);
          });
        }
        lineItems = bookings.map((b: any) => ({
          description: b.suppliers?.name
            ? `${b.suppliers.name}${b.destination ? ` — ${b.destination}` : ""}`
            : b.trip_name || b.destination || "Booking",
          reference: b.supplier_confirmation_number || b.confirmation_number || undefined,
          supplier: b.suppliers?.supplier_type || undefined,
          status: b.status ? b.status.charAt(0).toUpperCase() + b.status.slice(1) : undefined,
          amount: Number(b.gross_sales || b.total_price || 0),
          subItems: (marginByBooking[b.id] || []).map((l: any) => ({
            description: l.description || "Item",
            quantity: Number(l.quantity || 1),
            unitPrice: Number(l.unit_sell || 0),
            amount: Number(l.total_sell || 0),
            isPassThrough: !!l.is_pass_through,
          })),
        }));
      }

      return new Response(JSON.stringify({
        invoice,
        payments,
        line_items: lineItems,
        client_email: clientData?.email,
        client_phone: clientData?.phone,
        destination: tripInfo?.destination,
        depart_date: tripInfo?.depart_date,
        return_date: tripInfo?.return_date,
        branding: branding || null,
      }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "messages") {
      if (req.method === "POST") {
        const { message } = await req.json();
        if (!message?.trim()) {
          return new Response(JSON.stringify({ error: "Message required" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get client's agent and name
        const { data: client } = await supabase
          .from("clients")
          .select("user_id, name")
          .eq("id", clientId)
          .single();

        if (!client) {
          return new Response(JSON.stringify({ error: "Client not found" }), {
            status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { data: newMsg, error } = await supabase
          .from("portal_messages")
          .insert({
            client_id: clientId,
            agent_user_id: client.user_id,
            sender_type: "client",
            message: message.trim(),
          })
          .select()
          .single();

        if (error) {
          console.error("Message insert error:", error);
          throw error;
        }

        // Dashboard notification for agent
        const truncatedMsg = message.trim().length > 100 ? message.trim().slice(0, 100) + "…" : message.trim();
        await supabase.from("agent_notifications").insert({
          user_id: client.user_id,
          type: "client_message",
          title: `New Message from ${client.name}`,
          message: truncatedMsg,
        });

        // Email notification to agent
        try {
          const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
          if (RESEND_API_KEY) {
            const resend = new Resend(RESEND_API_KEY);
            const { data: agentUser } = await supabase.auth.admin.getUserById(client.user_id);
            const agentEmail = agentUser?.user?.email;
            if (agentEmail) {
              await resend.emails.send({
                from: "Crestwell Travel <notify@notify.crestwellgetaways.com>",
                to: [agentEmail],
                subject: `New Portal Message from ${client.name}`,
                html: `
                  <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;">
                    <h2 style="color:#1a1a2e;">New Client Message</h2>
                    <p><strong>${escapeHtml(client.name)}</strong> sent you a message via the client portal:</p>
                    <div style="background:#f4f4f5;border-radius:8px;padding:16px;margin:16px 0;">
                      <p style="margin:0;white-space:pre-wrap;">${escapeHtml(message.trim())}</p>
                    </div>
                    <p style="color:#6b7280;font-size:14px;">Log in to your dashboard to reply.</p>
                  </div>
                `,
              });
            }
          }
        } catch (emailErr) {
          console.error("Client message email notification failed:", emailErr);
        }

        return new Response(JSON.stringify({ message: newMsg }), {
          status: 201, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // GET messages
      const { data: messages } = await supabase
        .from("portal_messages")
        .select("id, message, sender_type, created_at, read_at")
        .eq("client_id", clientId)
        .order("created_at", { ascending: true });

      // Mark agent messages as read
      await supabase
        .from("portal_messages")
        .update({ read_at: new Date().toISOString() })
        .eq("client_id", clientId)
        .eq("sender_type", "agent")
        .is("read_at", null);

      return new Response(JSON.stringify({ messages: messages || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "cc-authorizations") {
      // Get CC authorizations for this client
      const tripId = url.searchParams.get("tripId");

      let query = supabase
        .from("cc_authorizations")
        .select(`
          id, booking_id, authorization_amount, authorization_description,
          status, authorized_at, expires_at, access_token, created_at, last_four
        `)
        .eq("client_id", clientId)
        .order("created_at", { ascending: false });

      if (tripId) {
        // Filter by bookings belonging to this trip
        const { data: tripBookings } = await supabase
          .from("bookings")
          .select("id")
          .eq("trip_id", tripId);
        const bookingIds = (tripBookings || []).map((b: any) => b.id);
        if (bookingIds.length > 0) {
          query = query.in("booking_id", bookingIds);
        } else {
          return new Response(JSON.stringify({ authorizations: [] }), {
            status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      const { data } = await query;

      // Enrich with booking info
      const bookingIds = [...new Set((data || []).map((a: any) => a.booking_id))];
      let bookingsMap: Record<string, any> = {};
      if (bookingIds.length > 0) {
        const { data: bookings } = await supabase
          .from("bookings")
          .select("id, booking_reference:confirmation_number, destination, trip_name")
          .in("id", bookingIds);
        for (const b of bookings || []) {
          bookingsMap[b.id] = b;
        }
      }

      const enriched = (data || []).map((a: any) => ({
        ...a,
        booking: bookingsMap[a.booking_id] || null,
      }));

      return new Response(JSON.stringify({ authorizations: enriched }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "payments") {
      // Get all trips for this client (own + companion)
      const allClientIds = await getAllClientIds();
      const [clientRes, ownTripsRes, companionTripIds4] = await Promise.all([
        supabase.from("clients").select("name, first_name, last_name, email, phone, address_line_1, address_city, address_state, address_zip_code, address_country").eq("id", clientId).single(),
        supabase.from("trips").select("id, trip_name, allow_card_payment").in("client_id", allClientIds),
        getCompanionTripIds(),
      ]);

      const allTripIds = [
        ...(ownTripsRes.data || []).map((t: any) => t.id),
        ...companionTripIds4,
      ];

      if (allTripIds.length === 0) {
        return new Response(JSON.stringify({ payments: [], client: clientRes.data || null }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Build trip name map
      const cardAllowedMap: Record<string, boolean> = {};
      const tripNameMap: Record<string, string> = {};
      for (const t of ownTripsRes.data || []) {
        tripNameMap[t.id] = t.trip_name; cardAllowedMap[t.id] = t.allow_card_payment !== false;
      }
      // Fetch companion trip names
      const missingIds = companionTripIds4.filter((id: string) => !tripNameMap[id]);
      if (missingIds.length > 0) {
        const { data: extraTrips } = await supabase
          .from("trips")
          .select("id, trip_name, allow_card_payment")
          .in("id", missingIds);
        for (const t of extraTrips || []) {
          tripNameMap[t.id] = t.trip_name; cardAllowedMap[t.id] = t.allow_card_payment !== false;
        }
      }

      const { data: payments } = await supabase
        .from("trip_payments")
        .select("id, amount, payment_date, due_date, status, payment_type, payment_method, payment_method_choice, details, notes, trip_id, stripe_payment_url, stripe_receipt_url, payer_name, payer_email, payer_traveler_id")
        .in("trip_id", allTripIds)
        .order("payment_date", { ascending: false });

      const enrichedPayments = (payments || []).map((p: any) => ({
        ...p,
        trip_name: tripNameMap[p.trip_id] || "Trip",
        allow_card_payment: cardAllowedMap[p.trip_id] !== false,
      }));

      // Outstanding balances: trips priced above what is already paid or scheduled.
      // This lets the portal offer a payment option even when the advisor has not
      // built a payment schedule yet.
      const { data: balanceTrips } = await supabase
        .from("trips")
        .select("id, trip_name, total_gross_sales, departure_date, itinerary_approved_at, budget_confirmed")
        .in("id", allTripIds);

      const balances = (balanceTrips || []).map((t: any) => {
        const tripPays = (payments || []).filter((p: any) => p.trip_id === t.id);
        const paid = tripPays
          .filter((p: any) => p.status === "paid")
          .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
        const scheduled = tripPays
          .filter((p: any) => ["pending", "authorized"].includes(p.status))
          .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
        const total = Number(t.total_gross_sales || 0);
        const outstanding = Math.max(0, Math.round((total - paid - scheduled) * 100) / 100);
        return {
          trip_id: t.id,
          trip_name: t.trip_name || tripNameMap[t.id] || "Trip",
          total,
          paid,
          scheduled,
          outstanding,
          departure_date: t.departure_date,
          unlocked: !!t.itinerary_approved_at || !!t.budget_confirmed,
        };
      }).filter((b: any) => b.outstanding > 0);

      return new Response(JSON.stringify({ payments: enrichedPayments, balances, client: clientRes.data || null }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "pay-balance") {
      // Creates a pending payment record for a trip's remaining balance so the
      // client can check out even when no payment schedule exists yet.
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { tripId, amount } = await req.json();
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: balTrip } = await supabase
        .from("trips")
        .select("id, trip_name, client_id, user_id, total_gross_sales, departure_date")
        .eq("id", tripId)
        .maybeSingle();

      const hasAccess = balTrip?.client_id === clientId;

      if (!hasAccess) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: existingPays } = await supabase
        .from("trip_payments")
        .select("id, amount, status")
        .eq("trip_id", tripId);

      const alreadyCovered = (existingPays || [])
        .filter((p: any) => ["paid", "pending", "authorized"].includes(p.status))
        .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
      const remaining =
        Math.round((Number(balTrip.total_gross_sales || 0) - alreadyCovered) * 100) / 100;

      const requested = Number(amount || 0);
      const payAmount = requested > 0 ? Math.min(requested, remaining) : remaining;

      if (!(payAmount > 0)) {
        return new Response(JSON.stringify({ error: "No balance due" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: created, error: payErr } = await supabase
        .from("trip_payments")
        .insert({
          trip_id: tripId,
          user_id: balTrip.user_id,
          amount: payAmount,
          status: "pending",
          payment_type: payAmount >= remaining ? "final_balance" : "payment",
          due_date: balTrip.departure_date || null,
          details: "Client-initiated balance payment",
        })
        .select("id, amount, payment_type, due_date, trip_id")
        .single();

      if (payErr) {
        console.error("pay-balance insert error:", payErr);
        throw payErr;
      }

      return new Response(
        JSON.stringify({ payment: { ...created, trip_name: balTrip.trip_name || "Trip" } }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );

    } else if (resource === "doc-checklist") {
      if (req.method === "POST") {
        const { tripId, itemKey, isChecked } = await req.json();
        if (!tripId || !itemKey) {
          return new Response(JSON.stringify({ error: "tripId and itemKey required" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { error } = await supabase
          .from("client_document_checklist")
          .upsert(
            {
              client_id: clientId,
              trip_id: tripId,
              item_key: itemKey,
              is_checked: !!isChecked,
              checked_at: isChecked ? new Date().toISOString() : null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "client_id,trip_id,item_key" }
          );

        if (error) {
          console.error("Checklist upsert error:", error);
          throw error;
        }

        return new Response(JSON.stringify({ success: true }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // GET checklist
      const tripId = url.searchParams.get("tripId");
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: items } = await supabase
        .from("client_document_checklist")
        .select("item_key, is_checked, checked_at")
        .eq("client_id", clientId)
        .eq("trip_id", tripId);

      return new Response(JSON.stringify({ items: items || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "agent-docs") {
      // Agent-uploaded travel documents that the client can download.
      const tripId = url.searchParams.get("tripId");
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify this trip belongs to one of the client's records (incl. siblings)
      const allClientIds = await getAllClientIds();
      const { data: trip } = await supabase
        .from("trips")
        .select("id, client_id")
        .eq("id", tripId)
        .maybeSingle();
      if (!trip || !trip.client_id || !allClientIds.includes(trip.client_id)) {
        return new Response(JSON.stringify({ error: "Not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: docs } = await supabase
        .from("client_document_uploads")
        .select("id, label, description, file_name, mime_type, file_size, storage_path, created_at")
        .eq("trip_id", tripId)
        .not("uploaded_by", "is", null)
        .order("created_at", { ascending: false });

      const enriched = await Promise.all((docs || []).map(async (d: any) => {
        const { data: signed } = await supabase
          .storage
          .from("client-documents")
          .createSignedUrl(d.storage_path, 60 * 60);
        return { ...d, url: signed?.signedUrl || null };
      }));

      return new Response(JSON.stringify({ docs: enriched }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "select-option") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { tripId, optionBlockId, selectedItemId } = await req.json();
      if (!tripId || !optionBlockId || !selectedItemId) {
        return new Response(JSON.stringify({ error: "tripId, optionBlockId, and selectedItemId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify client has access to this trip
      const allClientIds = await getAllClientIds();
      const { data: tripCheck } = await supabase
        .from("trips")
        .select("id, client_id, user_id, trip_name")
        .eq("id", tripId)
        .single();

      if (!tripCheck || !allClientIds.includes(tripCheck.client_id)) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Both the option block and item must belong to the authorized trip.
      const { data: blockCheck } = await supabase
        .from("option_blocks")
        .select("id")
        .eq("id", optionBlockId)
        .eq("trip_id", tripId)
        .maybeSingle();

      if (!blockCheck) {
        return new Response(JSON.stringify({ error: "Invalid option selection" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify the item belongs to the option block and the same trip.
      const { data: itemCheck } = await supabase
        .from("itinerary_items")
        .select("id, title, option_block_id")
        .eq("id", selectedItemId)
        .eq("option_block_id", optionBlockId)
        .eq("trip_id", tripId)
        .single();

      if (!itemCheck) {
        return new Response(JSON.stringify({ error: "Invalid option selection" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Upsert the selection
      const { error: upsertError } = await supabase
        .from("client_option_selections")
        .upsert({
          client_id: clientId,
          trip_id: tripId,
          option_block_id: optionBlockId,
          selected_item_id: selectedItemId,
          agent_confirmed: false,
          agent_confirmed_at: null,
          updated_at: new Date().toISOString(),
        }, { onConflict: "client_id,trip_id,option_block_id" });

      if (upsertError) {
        console.error("Option selection upsert error:", upsertError);
        throw upsertError;
      }

      // Get block title for the notification
      const { data: blockData } = await supabase
        .from("option_blocks")
        .select("title")
        .eq("id", optionBlockId)
        .single();

      const { data: clientData } = await supabase
        .from("clients")
        .select("name")
        .eq("id", clientId)
        .single();

      // Notify agent via portal message
      await supabase.from("portal_messages").insert({
        client_id: clientId,
        agent_user_id: tripCheck.user_id,
        sender_type: "client",
        message: `🎯 ${clientData?.name || "Client"} selected "${itemCheck.title}" for "${blockData?.title || "option"}" on ${tripCheck.trip_name}. Awaiting your confirmation.`,
      });

      // Agent notification bell
      await supabase.from("agent_notifications").insert({
        user_id: tripCheck.user_id,
        type: "option_selected",
        title: "Option Selected",
        message: `${clientData?.name || "Client"} chose "${itemCheck.title}" for "${blockData?.title || "option"}" — needs confirmation.`,
        trip_id: tripId,
      });

      return new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "option-selections") {
      // GET saved selections for a trip
      const tripId = url.searchParams.get("tripId");
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: selections } = await supabase
        .from("client_option_selections")
        .select("option_block_id, selected_item_id, agent_confirmed, agent_confirmed_at")
        .eq("client_id", clientId)
        .eq("trip_id", tripId);

      return new Response(JSON.stringify({ selections: selections || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "line-selections") {
      const tripId = url.searchParams.get("tripId");
      if (!tripId) {
        return new Response(JSON.stringify({ error: "tripId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const allClientIds = await getAllClientIds();
      const { data: tripCheck } = await supabase
        .from("trips").select("id, client_id").eq("id", tripId).single();
      if (!tripCheck || !allClientIds.includes(tripCheck.client_id)) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: selections } = await supabase
        .from("client_line_selections")
        .select("booking_id, margin_line_id, selected, locked_at")
        .eq("trip_id", tripId);

      return new Response(JSON.stringify({ selections: selections || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "save-line-selections") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { bookingId, selections } = await req.json();
      if (!bookingId || !Array.isArray(selections)) {
        return new Response(JSON.stringify({ error: "bookingId and selections required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const allClientIds = await getAllClientIds();
      const { data: bookingRow } = await supabase
        .from("bookings")
        .select("id, trip_id, client_selection_locked_at, trips!inner(id, client_id, user_id)")
        .eq("id", bookingId)
        .single();
      if (!bookingRow || !allClientIds.includes((bookingRow as any).trips.client_id)) {
        return new Response(JSON.stringify({ error: "Booking not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (bookingRow.client_selection_locked_at) {
        return new Response(JSON.stringify({ error: "Selection is locked" }), {
          status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Validate every line belongs to the booking and is optional
      const lineIds = selections.map((s: any) => s.marginLineId).filter(Boolean);
      if (lineIds.length === 0) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: validLines } = await supabase
        .from("booking_margin_lines")
        .select("id, is_optional")
        .eq("booking_id", bookingId)
        .in("id", lineIds);
      const allowedIds = new Set(
        (validLines || []).filter((l: any) => l.is_optional).map((l: any) => l.id)
      );

      const rows = selections
        .filter((s: any) => allowedIds.has(s.marginLineId))
        .map((s: any) => ({
          trip_id: bookingRow.trip_id,
          booking_id: bookingId,
          margin_line_id: s.marginLineId,
          client_id: clientId,
          selected: !!s.selected,
          updated_at: new Date().toISOString(),
        }));

      if (rows.length > 0) {
        const { error: upsertErr } = await supabase
          .from("client_line_selections")
          .upsert(rows, { onConflict: "booking_id,margin_line_id" });
        if (upsertErr) {
          console.error("Line selection upsert error:", upsertErr);
          return new Response(JSON.stringify({ error: upsertErr.message }), {
            status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "approve-line-selections") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { bookingId } = await req.json();
      if (!bookingId) {
        return new Response(JSON.stringify({ error: "bookingId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const allClientIds = await getAllClientIds();
      const { data: bookingRow } = await supabase
        .from("bookings")
        .select("id, trip_id, client_selection_locked_at, trips!inner(id, client_id, user_id, trip_name)")
        .eq("id", bookingId)
        .single();
      if (!bookingRow || !allClientIds.includes((bookingRow as any).trips.client_id)) {
        return new Response(JSON.stringify({ error: "Booking not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (bookingRow.client_selection_locked_at) {
        return new Response(JSON.stringify({ success: true, alreadyLocked: true }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const nowIso = new Date().toISOString();

      await supabase
        .from("client_line_selections")
        .update({ locked_at: nowIso })
        .eq("booking_id", bookingId);

      await supabase
        .from("bookings")
        .update({ client_selection_locked_at: nowIso })
        .eq("id", bookingId);

      // Build summary of chosen optional lines for the notification
      const { data: lines } = await supabase
        .from("booking_margin_lines")
        .select("id, description, unit_sell, quantity, is_optional, is_internal")
        .eq("booking_id", bookingId);
      const { data: sels } = await supabase
        .from("client_line_selections")
        .select("margin_line_id, selected")
        .eq("booking_id", bookingId);
      const selectedMap = new Map((sels || []).map((s: any) => [s.margin_line_id, s.selected]));
      const chosenOptional = (lines || []).filter(
        (l: any) => l.is_optional && !l.is_internal && selectedMap.get(l.id)
      );
      const requiredVisible = (lines || []).filter(
        (l: any) => !l.is_optional && !l.is_internal
      );
      const selectedTotal = [...requiredVisible, ...chosenOptional].reduce(
        (sum: number, l: any) => sum + Number(l.quantity || 1) * Number(l.unit_sell || 0),
        0
      );

      const { data: clientData } = await supabase
        .from("clients").select("name").eq("id", clientId).single();

      const tripsRel = (bookingRow as any).trips;
      const chosenList = chosenOptional.length
        ? chosenOptional.map((l: any) => `• ${l.description}`).join("\n")
        : "(no optional add-ons)";

      await supabase.from("agent_notifications").insert({
        user_id: tripsRel.user_id,
        type: "client_selection_approved",
        title: "Client locked in booking options",
        message: `${clientData?.name || "Client"} approved their selection for "${tripsRel.trip_name}" — new total $${selectedTotal.toFixed(2)}.\nOptional add-ons chosen:\n${chosenList}`,
        trip_id: bookingRow.trip_id,
      });

      return new Response(JSON.stringify({ success: true, selectedTotal }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "notify-payment-method") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { tripId, paymentId, method } = await req.json();
      if (!tripId || !["stripe", "affirm", "cc_to_agent"].includes(method)) {
        return new Response(JSON.stringify({ error: "tripId and a valid payment method required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify client access
      const allClientIds = await getAllClientIds();
      const { data: tripCheck } = await supabase
        .from("trips")
        .select("id, client_id, user_id, trip_name")
        .eq("id", tripId)
        .single();

      if (!tripCheck || !allClientIds.includes(tripCheck.client_id)) {
        return new Response(JSON.stringify({ error: "Trip not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: clientData } = await supabase
        .from("clients")
        .select("name, email")
        .eq("id", clientId)
        .single();

      const clientName = clientData?.name || "Client";
      const tripName = tripCheck.trip_name || "a trip";

      // Get payment amount if paymentId provided
      let paymentAmount = 0;
      if (paymentId) {
        const { data: paymentData } = await supabase
          .from("trip_payments")
          .select("amount")
          .eq("id", paymentId)
          .eq("trip_id", tripId)
          .maybeSingle();
        if (!paymentData) {
          return new Response(JSON.stringify({ error: "Payment not found for this trip" }), {
            status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        paymentAmount = paymentData.amount || 0;
      }

      const methodLabels: Record<string, string> = {
        stripe: "Pay with Card (Stripe)",
        affirm: "Pay with Affirm",
        cc_to_agent: "Send Card Info to Agent",
      };
      const methodLabel = methodLabels[method];
      const amountStr = paymentAmount > 0 ? ` ($${Number(paymentAmount).toLocaleString()})` : "";

      // 1. Dashboard notification
      await supabase.from("agent_notifications").insert({
        user_id: tripCheck.user_id,
        type: "payment_method_selected",
        title: "Payment Method Selected",
        message: `${clientName} chose "${methodLabel}"${amountStr} for ${tripName}.`,
        trip_id: tripId,
      });

      // 2. Portal message
      await supabase.from("portal_messages").insert({
        client_id: clientId,
        agent_user_id: tripCheck.user_id,
        sender_type: "client",
        message: `💳 ${clientName} selected "${methodLabel}"${amountStr} for ${tripName}.`,
      });

      // 3. If CC-to-agent, auto-create a CC authorization and return access_token
      let ccAccessToken: string | null = null;
      if (method === "cc_to_agent") {
        // Reuse a still-open form for this trip's bookings; otherwise create a fresh fillable one
        const { data: tripBookings } = await supabase
          .from("bookings")
          .select("id")
          .eq("trip_id", tripId)
          .order("created_at", { ascending: true });
        const bookingIds = (tripBookings || []).map((b: any) => b.id);

        if (bookingIds.length > 0) {
          const nowIso = new Date().toISOString();
          const { data: existingAuth } = await supabase
            .from("cc_authorizations")
            .select("id, access_token")
            .in("booking_id", bookingIds)
            .eq("client_id", tripCheck.client_id)
            .eq("status", "pending")
            .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (existingAuth) {
            ccAccessToken = existingAuth.access_token;
          } else {
            const { data: newAuth, error: authErr } = await supabase
              .from("cc_authorizations")
              .insert({
                booking_id: bookingIds[0],
                client_id: tripCheck.client_id,
                user_id: tripCheck.user_id,
                authorization_amount: paymentAmount || 0,
                authorization_description: `Payment for ${tripName}`,
                status: "pending",
              })
              .select("access_token")
              .single();
            if (authErr) console.error("cc auth create failed:", authErr);
            ccAccessToken = newAuth?.access_token || null;
          }
        }

        // Still create a workflow task for the agent
        await supabase.from("workflow_tasks").insert({
          trip_id: tripId,
          user_id: tripCheck.user_id,
          title: `CC Authorization from ${clientName}`,
          description: `${clientName} is submitting their card info for ${tripName}${amountStr}.`,
          task_type: "cc_authorization_request",
          status: "pending",
        } as any);
      }

      // 4. Email notification to agent
      try {
        const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
        if (RESEND_API_KEY) {
          const resend = new Resend(RESEND_API_KEY);
          const { data: agentUser } = await supabase.auth.admin.getUserById(tripCheck.user_id);
          const agentEmail = agentUser?.user?.email;

          const branding = await resolveBrandRow(supabase, tripCheck.user_id);

          const agencyName = branding?.agency_name || "Crestwell Travel Services";
          const primaryColor = branding?.primary_color || "#0D7377";
          const logoUrl = branding?.logo_url || "";
          const { fromEmail, fromName, replyTo } = resolveEmailSender(branding, agencyName);

          let portalBaseUrl = Deno.env.get("PORTAL_BASE_URL") || "https://app.crestwelltravels.com";
          if (!/^https?:\/\//i.test(portalBaseUrl)) portalBaseUrl = `https://${portalBaseUrl}`;
          const dashboardUrl = portalBaseUrl.replace(/\/client.*$/, "").replace(/\/+$/, "");

          const safeClientName = escapeHtml(String(clientName));
          const safeTripName = escapeHtml(String(tripName));
          const safeAgencyName = escapeHtml(String(agencyName));
          const safeLogoUrl = /^https:\/\//i.test(logoUrl) ? escapeHtml(logoUrl) : "";
          const safeColor = /^#[0-9a-f]{6}$/i.test(primaryColor) ? primaryColor : "#0D7377";
          const logoHtml = safeLogoUrl
            ? `<img src="${safeLogoUrl}" alt="${safeAgencyName}" style="max-height: 60px; margin-bottom: 16px;" />`
            : "";

          const ccNote = method === "cc_to_agent"
            ? `<p style="color: #374151; font-size: 16px; line-height: 1.6; margin-top: 16px;">
                 <strong>Action Required:</strong> ${safeClientName} is waiting for you to send a secure CC authorization form. A workflow task has been created for you.
               </p>`
            : "";

          if (agentEmail) {
            const html = `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
                <div style="text-align: center; margin-bottom: 32px;">
                  ${logoHtml}
                </div>
                <h2 style="color: ${safeColor}; margin-bottom: 8px;">💳 Payment Method Selected</h2>
                <p style="color: #374151; font-size: 16px; line-height: 1.6;">
                  <strong>${safeClientName}</strong> has selected <strong>${methodLabel}</strong>${amountStr} for <strong>${safeTripName}</strong>.
                </p>
                ${ccNote}
                <div style="text-align: center; margin: 32px 0;">
                  <a href="${dashboardUrl}/trips/${tripId}" style="background-color: ${safeColor}; color: #ffffff; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; display: inline-block;">
                    View Trip Details
                  </a>
                </div>
                <div style="margin-top: 32px; padding-top: 24px; border-top: 1px solid #e5e7eb; text-align: center; color: #6b7280; font-size: 14px;">
                  <p style="margin: 0;">${agencyName}</p>
                </div>
              </div>
            `;

            await resend.emails.send({
              from: `${fromName} <${fromEmail}>`,
              ...(replyTo ? { reply_to: replyTo } : {}),
              to: [agentEmail],
              subject: `💳 ${clientName} chose "${methodLabel}" — ${tripName}`,
              html,
            });
          }
        }
      } catch (emailErr) {
        console.error("Failed to send payment method email:", emailErr);
      }

      return new Response(JSON.stringify({ success: true, ccAccessToken }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "notifications") {
      if (req.method === "POST") {
        // Mark one or all notifications read
        const { notificationId, markAllRead } = await req.json().catch(() => ({}));
        if (markAllRead) {
          await supabase
            .from("client_notifications")
            .update({ read_at: new Date().toISOString() })
            .eq("client_id", clientId)
            .is("read_at", null);
        } else if (notificationId) {
          await supabase
            .from("client_notifications")
            .update({ read_at: new Date().toISOString() })
            .eq("id", notificationId)
            .eq("client_id", clientId);
        } else {
          return new Response(JSON.stringify({ error: "notificationId or markAllRead required" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: notifications } = await supabase
        .from("client_notifications")
        .select("id, type, title, body, trip_id, created_at, read_at")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false })
        .limit(50);

      return new Response(JSON.stringify({ notifications: notifications || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "register-push-token") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { token, platform } = await req.json().catch(() => ({}));
      if (!token) {
        return new Response(JSON.stringify({ error: "token required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Upsert on the token itself (unique constraint) — if the same device
      // token shows up again (reinstall, re-login), refresh which client and
      // update last_seen_at rather than erroring or duplicating.
      const { error: upsertError } = await supabase
        .from("client_push_tokens")
        .upsert(
          { client_id: clientId, token, platform: platform ?? null, last_seen_at: new Date().toISOString() },
          { onConflict: "token" },
        );

      if (upsertError) {
        console.error("register-push-token upsert error:", upsertError);
        return new Response(JSON.stringify({ error: "Failed to register token" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "profile") {
      // Return the client's editable profile data
      const { data: client, error: clientErr } = await supabase
        .from("clients")
        .select(
          "id, name, first_name, last_name, preferred_first_name, email, phone, secondary_email, secondary_phone, birthday, address_line_1, address_line_2, address_city, address_state, address_zip_code, address_country, passport_info, passport_number, passport_full_name, passport_nationality, passport_issuing_country, passport_date_of_birth, passport_sex, passport_expiry, known_traveler_number, redress_number, food_drink_allergies, activities_interests, flight_seating_preference, flight_bulkhead_preference, lodging_floor_preference, lodging_elevator_preference, cruise_cabin_floor_preference, cruise_cabin_location_preference, loyalty_programs"
        )
        .eq("id", clientId)
        .maybeSingle();

      if (clientErr || !client) {
        return new Response(JSON.stringify({ error: "Profile not found" }), {
          status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ profile: client }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "update-profile") {
      const body = await req.json().catch(() => ({}));
      const ALLOWED = [
        "first_name", "last_name", "preferred_first_name",
        "phone", "secondary_phone", "secondary_email",
        "birthday",
        "address_line_1", "address_line_2", "address_city",
        "address_state", "address_zip_code", "address_country",
        "passport_info", "known_traveler_number", "redress_number",
        "passport_number", "passport_full_name", "passport_nationality",
        "passport_issuing_country", "passport_date_of_birth", "passport_sex",
        "passport_expiry",
        "food_drink_allergies", "activities_interests",
        "flight_seating_preference", "flight_bulkhead_preference",
        "lodging_floor_preference", "lodging_elevator_preference",
        "cruise_cabin_floor_preference", "cruise_cabin_location_preference",
        "loyalty_programs",
      ];

      const update: Record<string, unknown> = {};
      for (const key of ALLOWED) {
        if (key in body) {
          const v = body[key];
          // Normalize: empty string -> null; trim strings; cap length
          if (v === "" || v === undefined) {
            update[key] = null;
          } else if (typeof v === "string") {
            const trimmed = v.trim();
            update[key] = trimmed.length === 0 ? null : trimmed.slice(0, 500);
          } else {
            update[key] = v;
          }
        }
      }

      // Derive display name when first/last provided
      if ("first_name" in update || "last_name" in update) {
        const { data: existing } = await supabase
          .from("clients")
          .select("first_name, last_name")
          .eq("id", clientId)
          .maybeSingle();
        const fn = ("first_name" in update ? update.first_name : existing?.first_name) as string | null | undefined;
        const ln = ("last_name"  in update ? update.last_name  : existing?.last_name)  as string | null | undefined;
        const composed = [fn, ln].filter(Boolean).join(" ").trim();
        if (composed) (update as any).name = composed;
      }

      if (Object.keys(update).length === 0) {
        return new Response(JSON.stringify({ error: "No valid fields to update" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      (update as any).updated_at = new Date().toISOString();

      const { error: updErr } = await supabase
        .from("clients")
        .update(update)
        .eq("id", clientId);

      if (updErr) {
        console.error("Profile update error:", updErr);
        return new Response(JSON.stringify({ error: "Failed to update profile" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "excursion-search") {
      // Proxy Viator search so the portal never needs supplier credentials
      const body = await req.json().catch(() => ({}));
      const destination = String(body?.destination || "caribbean").slice(0, 60);
      const count = Math.min(Math.max(Number(body?.count) || 12, 1), 30);

      const res = await fetch(
        `${Deno.env.get("SUPABASE_URL")}/functions/v1/viator-api`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
            Authorization: `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") ?? ""}`,
          },
          body: JSON.stringify({ action: "search", destination, count }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return new Response(JSON.stringify({ error: "Excursion search unavailable" }), {
          status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ products: data.products || [], totalCount: data.totalCount || 0 }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "excursion-requests") {
      const allClientIds = await getAllClientIds();
      const { data: requests } = await supabase
        .from("excursion_requests")
        .select("*")
        .in("client_id", allClientIds)
        .order("created_at", { ascending: false });

      return new Response(JSON.stringify({ requests: requests || [] }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else if (resource === "request-excursion") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const body = await req.json().catch(() => ({}));
      const productCode = typeof body?.productCode === "string" ? body.productCode.trim() : "";
      if (!productCode) {
        return new Response(JSON.stringify({ error: "An excursion is required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const travelers = Math.min(Math.max(Number(body?.travelers) || 2, 1), 20);
      const pricePerPerson = Number(body?.pricePerPerson) > 0 ? Number(body.pricePerPerson) : null;
      const estimatedTotal = pricePerPerson ? Number((pricePerPerson * travelers).toFixed(2)) : null;
      const COMMISSION_RATE = 0.08; // Viator affiliate commission
      const estimatedCommission = estimatedTotal
        ? Number((estimatedTotal * COMMISSION_RATE).toFixed(2))
        : null;

      // Resolve the owning agent from the trip (falls back to the client owner)
      let tripId: string | null = typeof body?.tripId === "string" ? body.tripId : null;
      let agentUserId: string | null = null;

      if (tripId) {
        const allClientIds = await getAllClientIds();
        const { data: trip } = await supabase
          .from("trips")
          .select("id, user_id, client_id")
          .eq("id", tripId)
          .maybeSingle();
        if (!trip || !allClientIds.includes(trip.client_id)) {
          tripId = null;
        } else {
          agentUserId = trip.user_id;
        }
      }
      if (!agentUserId) {
        const { data: clientRow } = await supabase
          .from("clients")
          .select("user_id")
          .eq("id", clientId)
          .maybeSingle();
        agentUserId = clientRow?.user_id ?? null;
      }

      const clean = (v: unknown, max = 300) =>
        typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

      const { data: inserted, error: insErr } = await supabase
        .from("excursion_requests")
        .insert({
          client_id: clientId,
          trip_id: tripId,
          agent_user_id: agentUserId,
          product_code: productCode.slice(0, 60),
          product_title: clean(body?.productTitle),
          destination: clean(body?.destination, 60),
          product_url: clean(body?.productUrl, 1000),
          image_url: clean(body?.imageUrl, 1000),
          travel_date: clean(body?.travelDate, 10),
          travelers,
          price_per_person: pricePerPerson,
          estimated_total: estimatedTotal,
          estimated_commission: estimatedCommission,
          client_notes: clean(body?.notes, 1000),
        })
        .select("id")
        .single();

      if (insErr) {
        console.error("Excursion request insert error:", insErr);
        return new Response(JSON.stringify({ error: "Could not submit that request" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Notify the agent in-app
      if (agentUserId) {
        const { data: clientInfo } = await supabase
          .from("clients")
          .select("name")
          .eq("id", clientId)
          .maybeSingle();
        await supabase.from("agent_notifications").insert({
          user_id: agentUserId,
          type: "excursion_request",
          title: "New excursion request",
          message: `${clientInfo?.name || "A client"} requested "${clean(body?.productTitle) || productCode}"${body?.travelDate ? ` for ${clean(body?.travelDate, 10)}` : ""}.`,
          trip_id: tripId,
        });
      }

      return new Response(JSON.stringify({ success: true, id: inserted.id }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } else {
      return new Response(JSON.stringify({ error: "Invalid resource" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  } catch (error) {
    console.error("Portal data error:", error instanceof Error ? error.message : error, error instanceof Error ? error.stack : "");
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
};

serve(handler);
