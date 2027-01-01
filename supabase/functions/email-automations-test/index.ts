// email-automations-test — "Send test to me".
//
// Sends one automation's email to the signed-in advisor's own address with
// sample trip details. The recipient is always taken from the sign-in, never
// from the request, so a test can never reach a client.
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { getRequestUser, hasAnyRole } from "../_shared/internal-auth.ts";
import { addDays } from "../_shared/email-automation-rules.ts";
import {
  type AutomationRule, loadRuleTemplate, loadSenderNames, renderRuleEmail, sendAutomationEmail,
} from "../_shared/email-automation-delivery.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});

const bodySchema = z.object({ rule_id: z.string().uuid() });
const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const user = await getRequestUser(req);
  if (!user?.email) return json({ error: "Unauthorized" }, 401);

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rule } = await admin.from("email_automation_rules").select("*").eq("id", parsed.data.rule_id).maybeSingle();
  if (!rule) return json({ error: "Automation not found" }, 404);
  const isStaff = await hasAnyRole(user.id, ["admin", "office_admin"]);
  if (rule.user_id !== user.id && !isStaff) return json({ error: "Automation not found" }, 404);
  if (!isStaff && !(await hasAnyRole(user.id, ["user"]))) return json({ error: "Advisor access required" }, 403);

  const templateBody = await loadRuleTemplate(admin, rule as AutomationRule);
  if (!templateBody) return json({ error: "This automation's template is missing, archived or not shared with its owner." }, 400);

  const today = new Date().toISOString().slice(0, 10);
  const depart = addDays(today, 30);
  const names = await loadSenderNames(admin, rule.user_id);
  let supplierName = "Sample Supplier";
  if (rule.supplier_id) {
    const { data: supplier } = await admin.from("suppliers").select("name").eq("id", rule.supplier_id).maybeSingle();
    if (supplier?.name) supplierName = supplier.name;
  }
  const email = renderRuleEmail(rule as AutomationRule, templateBody, {
    client_name: "Sample Client",
    trip_name: "Sample Trip",
    destination: "Sample Destination",
    depart_date: fmtDate(depart),
    return_date: fmtDate(addDays(depart, 7)),
    travel_dates: `${fmtDate(depart)} to ${fmtDate(addDays(depart, 7))}`,
    supplier_name: supplierName,
    confirmation_number: "SAMPLE123",
    amount_due: "$1,000.00",
    due_date: fmtDate(addDays(today, 14)),
    ...names,
  });
  const subject = `[TEST] ${email.subject}`.slice(0, 200);
  const to = user.email.toLowerCase();

  const { data: row, error: insertError } = await admin.from("email_automation_sends").insert({
    rule_id: rule.id, user_id: rule.user_id, target_type: "test", target_id: rule.id,
    recipient_email: to, subject, status: "pending", is_test: true,
  }).select("id").single();
  if (insertError || !row) return json({ error: "Could not record the test" }, 500);

  const result = await sendAutomationEmail({ rule: rule as AutomationRule, sendId: row.id, to, subject, body: email.body, clientId: null, isTest: true });
  await admin.from("email_automation_sends").update(result.ok
    ? { status: "sent", provider_message_id: result.providerId, sent_at: new Date().toISOString() }
    : { status: "failed", error_message: result.error }).eq("id", row.id);

  if (!result.ok) return json({ error: "The test email could not be sent.", detail: result.error }, 502);
  return json({ success: true, sent_to: to, unfilled: email.unfilled });
});
