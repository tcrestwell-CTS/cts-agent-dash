import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { Resend } from "https://esm.sh/resend@4.0.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { checkRateLimit, getClientIP, rateLimitResponse } from "../_shared/rate-limiter.ts";
import { verify_turnstile } from "../_shared/turnstile.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Rate limit: 3 OTP requests per minute per IP
  const ip = getClientIP(req);
  const rl = checkRateLimit(`signup-otp:${ip}`, 3, 60);
  if (rl) return rateLimitResponse(rl.retryAfter, corsHeaders);

  try {
    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    if (!RESEND_API_KEY) {
      throw new Error("Email service not configured");
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const requestBody = await req.json();
    const { email, action, code: inputCode } = requestBody;

    // Bot check on the step that sends an email; code verification is already bound to the emailed code.
    if (action !== "verify") {
      const blocked = await verify_turnstile(req, requestBody, "sign_up_code", corsHeaders);
      if (blocked) return blocked;
    }

    if (!email) {
      return new Response(JSON.stringify({ error: "Email is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const emailLower = email.toLowerCase().trim();

    if (action === "verify") {
      if (typeof inputCode !== "string" || !/^\d{6}$/.test(inputCode)) {
        return new Response(JSON.stringify({ error: "Valid 6-digit code is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: codeRecord } = await supabase
        .from("signup_verification_codes")
        .select("id, expires_at, verified")
        .eq("email", emailLower)
        .eq("code", inputCode)
        .eq("verified", false)
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!codeRecord) {
        return new Response(JSON.stringify({ error: "Invalid verification code" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (codeRecord.verified || new Date(codeRecord.expires_at) <= new Date()) {
        return new Response(JSON.stringify({ error: "Verification code has expired" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: invitation } = await supabase
        .from("invitations")
        .select("id, token, expires_at")
        .eq("email", emailLower)
        .eq("status", "pending")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (!invitation) {
        return new Response(JSON.stringify({ error: "No valid invitation found for this email" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Only the request that atomically consumes the code receives the role-bearing token.
      const { data: consumed } = await supabase
        .from("signup_verification_codes")
        .update({ verified: true })
        .eq("id", codeRecord.id)
        .eq("verified", false)
        .select("id")
        .maybeSingle();
      if (!consumed) {
        return new Response(JSON.stringify({ error: "Verification code has already been used" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ success: true, verified: true, invitation_token: invitation.token }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check that there's a valid invitation for this email
    const { data: invitation } = await supabase
      .from("invitations")
      .select("id, token, status, expires_at")
      .eq("email", emailLower)
      .eq("status", "pending")
      .maybeSingle();

    if (!invitation || new Date(invitation.expires_at) <= new Date()) {
      return new Response(
        JSON.stringify({ error: "No valid invitation found for this email" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Public issuance must never revoke another request's still-valid code.
    // Verification accepts any unexpired, unconsumed code for this inbox.

    // Generate a cryptographically random 6-digit code.
    const random = new Uint32Array(1);
    crypto.getRandomValues(random);
    const code = (100000 + (random[0] % 900000)).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 minutes

    // Store the code
    const { error: insertError } = await supabase
      .from("signup_verification_codes")
      .insert({
        email: emailLower,
        code,
        expires_at: expiresAt,
      });

    if (insertError) {
      console.error("Error storing code:", insertError);
      throw new Error("Failed to generate verification code");
    }

    // Send the code via Resend
    const resend = new Resend(RESEND_API_KEY);
    const { error: emailError } = await resend.emails.send({
      from: "Crestwell Travel Services <send@crestwellgetaways.com>",
      to: emailLower,
      subject: "Your Verification Code - Crestwell Travel Services",
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
          <div style="text-align: center; margin-bottom: 32px;">
            <h1 style="color: #0D7377; margin: 0;">Crestwell Travel Services</h1>
          </div>
          <h2 style="color: #1f2937;">Your Verification Code</h2>
          <p style="color: #4b5563; line-height: 1.6;">Use the following code to verify your email and complete your account setup:</p>
          <div style="text-align: center; margin: 32px 0;">
            <div style="display: inline-block; background-color: #f3f4f6; padding: 16px 40px; border-radius: 8px; letter-spacing: 8px; font-size: 32px; font-weight: 700; color: #0D7377;">
              ${code}
            </div>
          </div>
          <p style="color: #6b7280; font-size: 14px; line-height: 1.6;">This code will expire in 10 minutes. If you didn't request this, please ignore this email.</p>
          <div style="margin-top: 32px; padding-top: 24px; border-top: 1px solid #e5e7eb; text-align: center; color: #6b7280; font-size: 14px;">
            <p style="margin: 0;">Crestwell Travel Services</p>
          </div>
        </div>
      `,
    });

    if (emailError) {
      console.error("Error sending email:", emailError);
      throw new Error("Failed to send verification code");
    }

    return new Response(
      JSON.stringify({ success: true, message: "Verification code sent" }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error in send-signup-otp:", error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "Internal server error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
