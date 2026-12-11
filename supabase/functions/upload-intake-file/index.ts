import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { checkRateLimit, getClientIP, rateLimitResponse } from "../_shared/rate-limiter.ts";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const formData = await req.formData();
    const formId = String(formData.get("form_id") || "");
    const file = formData.get("file");
    if (!/^[0-9a-f-]{36}$/i.test(formId) || !(file instanceof File)) {
      return json({ error: "A form and file are required" }, 400);
    }
    const limited = checkRateLimit(`intake-upload:${getClientIP(req)}:${formId}`, 10, 60);
    if (limited) return rateLimitResponse(limited.retryAfter, corsHeaders);
    if (!ALLOWED_TYPES.has(file.type)) return json({ error: "Only JPG, PNG, WebP, or PDF files are allowed" }, 400);
    if (file.size <= 0 || file.size > 10 * 1024 * 1024) return json({ error: "File must be under 10MB" }, 400);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: form } = await supabase
      .from("intake_forms")
      .select("id")
      .eq("id", formId)
      .eq("is_active", true)
      .maybeSingle();
    if (!form) return json({ error: "This form is not accepting uploads" }, 404);

    const path = `${form.id}/${crypto.randomUUID()}.${EXTENSIONS[file.type]}`;
    const { error } = await supabase.storage.from("form-uploads").upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (error) {
      console.error("Intake file storage failed", error.message);
      return json({ error: "The file could not be uploaded" }, 500);
    }
    return json({ path });
  } catch (error) {
    console.error("Intake upload failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The file could not be uploaded" }, 500);
  }
});
