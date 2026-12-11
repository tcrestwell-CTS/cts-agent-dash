import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, stripe-signature",
};

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400, headers: corsHeaders });

  const configuredSecrets = [
    Deno.env.get("STRIPE_DISPUTE_WEBHOOK_SECRET"),
    Deno.env.get("STRIPE_WEBHOOK_SECRET_CLIENT"),
    Deno.env.get("STRIPE_WEBHOOK_SECRET"),
  ].filter((value): value is string => Boolean(value));
  if (configuredSecrets.length === 0) {
    console.error("Dispute webhook signing is not configured");
    return new Response("Webhook is not configured", { status: 500, headers: corsHeaders });
  }

  const rawBody = await req.text();
  const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY_CLIENT") ?? "", {
    apiVersion: "2025-08-27.basil",
  });
  let event: Stripe.Event | null = null;
  for (const secret of configuredSecrets) {
    try {
      event = await stripe.webhooks.constructEventAsync(rawBody, signature, secret);
      break;
    } catch {
      // Try the next configured endpoint secret without accepting unsigned data.
    }
  }
  if (!event) return new Response("Invalid signature", { status: 400, headers: corsHeaders });

  try {
    if (event.type === "charge.dispute.created") {
      const dispute = event.data.object as Stripe.Dispute;
      const paymentIntentId = typeof dispute.payment_intent === "string"
        ? dispute.payment_intent
        : dispute.payment_intent?.id;
      if (!paymentIntentId || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)) {
        return new Response(JSON.stringify({ received: true, matched: false }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const supabase = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );

      let { data: payment } = await supabase
        .from("trip_payments")
        .select("id, trip_id, user_id, amount, status")
        .eq("stripe_payment_intent_id", paymentIntentId)
        .maybeSingle();

      if (!payment) {
        const { data: checkout } = await supabase
          .from("checkout_payments")
          .select("trip_payment_id")
          .eq("stripe_payment_intent_id", paymentIntentId)
          .not("trip_payment_id", "is", null)
          .maybeSingle();
        if (checkout?.trip_payment_id) {
          const linked = await supabase
            .from("trip_payments")
            .select("id, trip_id, user_id, amount, status")
            .eq("id", checkout.trip_payment_id)
            .maybeSingle();
          payment = linked.data;
        }
      }

      if (payment) {
        await supabase.from("trip_payments").update({ status: "disputed" }).eq("id", payment.id);
        const amount = Number(dispute.amount || 0) / 100;
        const reason = String(dispute.reason || "unknown").slice(0, 100);
        await supabase.from("agent_notifications").insert({
          user_id: payment.user_id,
          type: "chargeback_alert",
          title: "⚠️ Chargeback Alert",
          message: `A dispute has been opened for ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount)}. Reason: ${reason}. Dispute ID: ${dispute.id}`,
          trip_id: payment.trip_id,
          trip_payment_id: payment.id,
        });
        await supabase.from("compliance_audit_log").insert({
          user_id: payment.user_id,
          event_type: "dispute_opened",
          entity_type: "trip_payment",
          entity_id: payment.id,
          metadata: {
            dispute_id: dispute.id,
            charge_id: typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id,
            payment_intent_id: paymentIntentId,
            amount,
            reason,
          },
        });
      } else {
        console.log("No exactly linked payment found for signed dispute");
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Stripe dispute webhook error:", error instanceof Error ? error.message : "Unknown error");
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
