import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { requireInternalOrUser } from "../_shared/internal-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  const authorization = await requireInternalOrUser(req, corsHeaders);
  if (authorization instanceof Response) return authorization;
  if (!authorization.user) return json({ success: false, error: "Unauthorized" }, 401);

  try {
    const body = await req.json();
    const webhookUrl = typeof body?.webhook_url === "string" ? body.webhook_url : "";
    const httpMethod = typeof body?.http_method === "string" ? body.http_method : "POST";
    if (!["GET", "POST"].includes(httpMethod)) return json({ success: false, error: "Unsupported method" }, 400);

    const target = new URL(webhookUrl);
    if (target.protocol !== "https:" || target.username || target.password || isBlockedHostname(target.hostname)) {
      return json({ success: false, error: "A public HTTPS webhook URL is required" }, 400);
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    );
    const { data: config, error: configError } = await admin
      .from("webhook_configurations")
      .select("id")
      .eq("user_id", authorization.user.id)
      .eq("webhook_url", target.toString())
      .eq("http_method", httpMethod)
      .maybeSingle();
    if (configError || !config) {
      return json({ success: false, error: "Save this webhook configuration before testing it" }, 403);
    }

    const samplePayload = {
      lead_id: "abc123",
      name: "John Smith",
      email: "john@example.com",
      phone: "(555) 123-4567",
      location: "Phoenix, AZ",
      budget: "$45k - $60k",
      project_type: "Full Kitchen Remodel",
      timeline: "1-3 Months",
      test: true,
      sent_at: new Date().toISOString(),
    };
    const response = await fetch(target, {
      method: httpMethod,
      headers: { "Content-Type": "application/json" },
      body: httpMethod === "POST" ? JSON.stringify(samplePayload) : undefined,
      redirect: "error",
    });
    return json({ success: response.ok, status: response.status, statusText: response.statusText });
  } catch {
    return json({ success: false, error: "The webhook test could not be completed" }, 400);
  }
});
