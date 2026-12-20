import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Resend } from "https://esm.sh/resend@4.0.0";
import { logPaymentAttempt } from "../_shared/payment-ip-log.ts";
import { resolveEmailSender } from "../_shared/email-sender.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-portal-token, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

async function sendReceiptEmail(
  supabase: any,
  paymentId: string,
  amount: number,
  receiptUrl: string | null,
  paymentType: string,
) {
  try {
    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    if (!RESEND_API_KEY) {
      console.log("RESEND_API_KEY not set, skipping receipt email");
      return;
    }

    const { data: payment } = await supabase
      .from("trip_payments")
      .select("trip_id")
      .eq("id", paymentId)
      .single();
    if (!payment?.trip_id) return;

    const { data: trip } = await supabase
      .from("trips")
      .select("trip_name, destination, client_id, user_id")
      .eq("id", payment.trip_id)
      .single();
    if (!trip?.client_id) return;

    const [clientRes, brandingRes] = await Promise.all([
      supabase.from("clients").select("name, email").eq("id", trip.client_id).single(),
      supabase.from("branding_settings").select("agency_name, primary_color, logo_url, tagline, phone, website, from_email, from_name, email_address").eq("user_id", trip.user_id).maybeSingle(),
    ]);

    const client = clientRes.data;
    if (!client?.email) return;

    const branding = brandingRes.data;
    const agencyName = branding?.agency_name || "Your Travel Agency";
    const primaryColor = branding?.primary_color || "#0D7377";
    const logoUrl = branding?.logo_url || "";
    const tagline = branding?.tagline || "";
    const phone = branding?.phone || "";
    const website = branding?.website || "";
    const { fromEmail, fromName, replyTo } = resolveEmailSender(branding, agencyName);

    let portalBaseUrl = Deno.env.get("PORTAL_BASE_URL") || "https://app.crestwelltravels.com";
    if (!/^https?:\/\//i.test(portalBaseUrl)) portalBaseUrl = `https://${portalBaseUrl}`;
    const portalUrlBase = portalBaseUrl.replace(/\/+$/, "");
    const clientPortalUrl = new URL(portalUrlBase).pathname.includes("/client") ? portalUrlBase : `${portalUrlBase}/client`;

    const logoHtml = logoUrl
      ? `<img src="${logoUrl}" alt="${agencyName}" style="max-height: 60px; margin-bottom: 16px;" />`
      : "";

    const formattedAmount = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
    const formattedType = paymentType === "final_balance" ? "Final Balance" : paymentType.charAt(0).toUpperCase() + paymentType.slice(1);
    const paymentDate = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

    const receiptButtonHtml = receiptUrl
      ? `<div style="text-align: center; margin: 24px 0;">
           <a href="${receiptUrl}" style="background-color: ${primaryColor}; color: white; padding: 12px 32px; text-decoration: none; border-radius: 8px; display: inline-block; font-weight: 600;">View Full Receipt</a>
         </div>`
      : "";

    const emailHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          ${logoHtml}
          <h1 style="color: ${primaryColor}; margin: 0;">${agencyName}</h1>
        </div>
        <h2 style="color: #1f2937;">Payment Receipt ✅</h2>
        <p style="color: #4b5563; line-height: 1.6;">Dear ${client.name || "Valued Client"},</p>
        <p style="color: #4b5563; line-height: 1.6;">Thank you for your payment! Here's your receipt:</p>
        <div style="background-color: #f0fdf4; border: 1px solid #86efac; padding: 20px; border-radius: 8px; margin: 24px 0;">
          <p style="margin: 8px 0; color: #374151;"><strong>Trip:</strong> ${trip.trip_name || "Your Trip"}</p>
          ${trip.destination ? `<p style="margin: 8px 0; color: #374151;"><strong>Destination:</strong> ${trip.destination}</p>` : ""}
          <p style="margin: 8px 0; color: #374151;"><strong>Payment Type:</strong> ${formattedType}</p>
          <p style="margin: 8px 0; color: #374151;"><strong>Date:</strong> ${paymentDate}</p>
          <div style="margin-top: 16px; padding-top: 12px; border-top: 1px solid #86efac;">
            <p style="margin: 0; color: #166534; font-size: 24px; font-weight: bold; text-align: center;">${formattedAmount}</p>
            <p style="margin: 4px 0 0 0; color: #166534; text-align: center; font-size: 14px;">Payment Confirmed</p>
          </div>
        </div>
        ${receiptButtonHtml}
        <p style="color: #4b5563; line-height: 1.6;">You can view your full payment history in your client portal.</p>
        <div style="text-align: center; margin: 24px 0;">
          <a href="${clientPortalUrl}/payments" style="color: ${primaryColor}; text-decoration: underline;">View Payment History</a>
        </div>
        <div style="margin-top: 32px; padding-top: 24px; border-top: 1px solid #e5e7eb; text-align: center; color: #6b7280; font-size: 14px;">
          <p style="margin: 0;">${agencyName}</p>
          ${tagline ? `<p style="margin: 4px 0; font-style: italic;">${tagline}</p>` : ""}
          ${phone ? `<p style="margin: 4px 0;">📞 ${phone}</p>` : ""}
          ${website ? `<p style="margin: 4px 0;"><a href="${website}" style="color: ${primaryColor};">${website}</a></p>` : ""}
          <p style="margin: 8px 0;"><a href="${clientPortalUrl}" style="color: ${primaryColor}; text-decoration: underline;">Access Your Client Portal</a></p>
        </div>
      </div>
    `;

    const resend = new Resend(RESEND_API_KEY);
    await resend.emails.send({
      from: `${fromName} <${fromEmail}>`,
      ...(replyTo ? { reply_to: replyTo } : {}),
      to: [client.email],
      subject: `Payment Receipt – ${formattedAmount} for ${trip.trip_name || "Your Trip"}`,
      html: emailHtml,
    });

    await supabase.from("email_logs").insert({
      user_id: trip.user_id,
      client_id: trip.client_id,
      to_email: client.email,
      subject: `Payment Receipt – ${formattedAmount} for ${trip.trip_name || "Your Trip"}`,
      template: "payment_receipt",
      status: "sent",
    });

      console.log("Receipt email sent");
  } catch (err) {
    console.error("Failed to send receipt email:", err);
  }
}

async function applyPaymentToInstallments(
  supabase: any,
  tripId: string,
  sourcePaymentId: string,
  amount: number,
  paymentDate: string,
) {
  let remaining = Number(amount) || 0;
  if (remaining <= 0) return;

  const { data: installments, error } = await supabase
    .from("trip_payments")
    .select("id, amount, due_date, status")
    .eq("trip_id", tripId)
    .eq("status", "pending")
    .not("due_date", "is", null)
    .neq("id", sourcePaymentId)
    .order("due_date", { ascending: true });

  if (error || !installments?.length) {
    if (error) console.error("applyPaymentToInstallments: failed to load installments", error);
    return;
  }

  for (const installment of installments) {
    if (remaining <= 0.0049) break;
    const installmentAmount = Number(installment.amount) || 0;
    if (installmentAmount <= 0) continue;

    if (remaining + 0.0049 >= installmentAmount) {
      const { error: updateError } = await supabase
        .from("trip_payments")
        .update({ status: "paid", payment_date: paymentDate })
        .eq("id", installment.id);
      if (updateError) {
        console.error("applyPaymentToInstallments: failed to mark paid", updateError);
        break;
      }
      remaining = Math.round((remaining - installmentAmount) * 100) / 100;
    } else {
      const newAmount = Math.round((installmentAmount - remaining) * 100) / 100;
      const { error: updateError } = await supabase
        .from("trip_payments")
        .update({ amount: newAmount })
        .eq("id", installment.id);
      if (updateError) console.error("applyPaymentToInstallments: failed to reduce", updateError);
      break;
    }
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const clientKey = Deno.env.get("STRIPE_SECRET_KEY_CLIENT");
    const legacyKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!clientKey && !legacyKey) throw new Error("STRIPE_SECRET_KEY is not set");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { sessionId } = await req.json();
    if (!sessionId) throw new Error("sessionId is required");

    logPaymentAttempt(req, {
      page: 'verify-stripe-payment',
      outcome: 'attempted',
      metadata: { sessionId },
    });

    // Dual-account: try NEW client account first; on "No such checkout session"
    // retry on the legacy account. The winning client is used for the rest.
    let stripe = new Stripe((clientKey || legacyKey)!, { apiVersion: "2025-08-27.basil" });
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (err: any) {
      const notFound = err?.code === "resource_missing" || /No such checkout/i.test(err?.message || "");
      if (!clientKey || !legacyKey || !notFound) throw err;
      stripe = new Stripe(legacyKey, { apiVersion: "2025-08-27.basil" });
      session = await stripe.checkout.sessions.retrieve(sessionId);
    }

    let receiptUrl: string | null = null;

    if (session.payment_status === "paid") {
      logPaymentAttempt(req, {
        page: 'verify-stripe-payment',
        outcome: 'succeeded',
        amount_cents: typeof session.amount_total === 'number' ? session.amount_total : null,
        currency: session.currency || 'usd',
        customer_email: session.customer_details?.email || null,
        stripe_payment_intent_id: typeof session.payment_intent === 'string' ? session.payment_intent : null,
        trip_id: (session.metadata?.trip_id as string) || null,
        metadata: { sessionId, trip_payment_id: session.metadata?.trip_payment_id || null },
      });
      if (session.payment_intent) {
        try {
          const pi = await stripe.paymentIntents.retrieve(session.payment_intent as string);
          if (pi.latest_charge) {
            const charge = await stripe.charges.retrieve(pi.latest_charge as string);
            receiptUrl = charge.receipt_url || null;
          }
        } catch (e) {
          console.error("Failed to fetch receipt URL:", e);
        }
      }

      const paymentId = session.metadata?.trip_payment_id;
      if (paymentId) {
        const { data: paymentBefore } = await supabase
          .from("trip_payments")
          .select("amount, payment_type, status, payment_method_choice, trip_id, due_date")
          .eq("id", paymentId)
          .single();

        const paymentDate = new Date().toISOString().split("T")[0];

        await supabase
          .from("trip_payments")
          .update({
            status: "paid",
            payment_method: "stripe",
            payment_date: paymentDate,
            details: `Stripe payment ${session.payment_intent}`,
            stripe_payment_intent_id: session.payment_intent as string,
            stripe_receipt_url: receiptUrl,
          })
          .eq("id", paymentId);

        if (paymentBefore?.trip_id && paymentBefore.status !== "paid" && !paymentBefore.due_date) {
          await applyPaymentToInstallments(
            supabase,
            paymentBefore.trip_id,
            paymentId,
            paymentBefore.amount,
            paymentDate,
          );
        }

        // Send receipt email only for newly paid payments
        if (paymentBefore && paymentBefore.status !== "paid") {
          sendReceiptEmail(
            supabase,
            paymentId,
            paymentBefore.amount,
            receiptUrl,
            paymentBefore.payment_type,
          ).catch((e) => console.error("Receipt email background error:", e));

          // Always trigger Stripe Issuing virtual card creation for Stripe payments.
          // If the client explicitly chose Affirm, skip (Affirm VCN is handled client-side).
          // For all other cases (explicit "stripe" choice or no choice set), issue a Stripe VCN.
          if (paymentBefore.payment_method_choice !== "affirm") {
            try {
              const vcRes = await fetch(
                `${Deno.env.get("SUPABASE_URL")}/functions/v1/create-virtual-card`,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                    apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
                  },
                  body: JSON.stringify({ paymentId, method: "stripe" }),
                },
              );
              if (!vcRes.ok) {
                const vcErr = await vcRes.text();
                console.error("Virtual card creation failed:", vcErr);
              } else {
                console.log("Stripe VCN creation triggered for payment", paymentId);
              }
            } catch (vcError) {
              console.error("Virtual card creation error:", vcError);
            }
          }
        }
      }
    }

    return new Response(JSON.stringify({
      status: session.payment_status,
      paid: session.payment_status === "paid",
      receiptUrl,
      // Only verified paid Checkout sessions; no customer data or credentials.
      analyticsPayment: session.payment_status === "paid" && typeof session.payment_intent === "string"
        ? { id: session.payment_intent, status: "succeeded", amount: session.amount_total, currency: session.currency, livemode: session.livemode }
        : null,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
    // (logging of final outcome is done above via webhook; here we audit the verify call)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("verify-stripe-payment error:", message);
    logPaymentAttempt(req, {
      page: 'verify-stripe-payment',
      outcome: 'failed',
      metadata: { error: message },
    });
    return new Response(JSON.stringify({ error: message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});