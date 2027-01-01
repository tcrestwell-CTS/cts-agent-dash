// Sending side of email automations, shared by the daily runner and the
// "send test to me" function. Every email goes through the existing send-email
// function, so automations use the same company sender and branding.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { renderAutomationTemplate, splitTemplateSubject } from "./email-automation-rules.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const HMAC_SECRET = Deno.env.get("UNSUBSCRIBE_HMAC_SECRET") ?? "";

export interface AutomationRule {
  id: string;
  user_id: string;
  name: string;
  supplier_id: string | null;
  trigger_type: string;
  offset_days: number;
  template_id: string;
  subject: string;
  is_active: boolean;
  activated_at: string | null;
}

/** The rule's email template, only when the rule's owner is allowed to use it. */
export async function loadRuleTemplate(admin: SupabaseClient, rule: AutomationRule): Promise<string | null> {
  const { data } = await admin
    .from("library_templates")
    .select("content, kind, is_archived, is_shared, created_by")
    .eq("id", rule.template_id)
    .maybeSingle();
  if (!data || data.kind !== "email" || data.is_archived || !data.content) return null;
  if (data.created_by !== rule.user_id && !data.is_shared) return null;
  return splitTemplateSubject(data.content).body;
}

export async function loadSenderNames(admin: SupabaseClient, userId: string): Promise<{ advisor_name: string; agency_name: string }> {
  const [{ data: profile }, { data: branding }] = await Promise.all([
    admin.from("profiles").select("full_name, agency_name").eq("user_id", userId).maybeSingle(),
    admin.from("branding_settings").select("agency_name").eq("user_id", userId).maybeSingle(),
  ]);
  return {
    advisor_name: profile?.full_name || "",
    agency_name: branding?.agency_name || profile?.agency_name || "Crestwell Travel Services",
  };
}

/** Same signed link the campaigns use, marked as coming from an automation. */
async function unsubscribeUrl(email: string, ruleId: string): Promise<string | null> {
  if (!HMAC_SECRET) return null;
  const source = `automation-${ruleId}`;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(HMAC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${email}:${source}`)));
  let bin = "";
  for (let i = 0; i < sig.length; i++) bin += String.fromCharCode(sig[i]);
  const token = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${SUPABASE_URL}/functions/v1/unsubscribe?e=${encodeURIComponent(email)}&c=${source}&t=${token}`;
}

export function renderRuleEmail(
  rule: AutomationRule,
  templateBody: string,
  vars: Record<string, string | null | undefined>,
): { subject: string; body: string; unfilled: string[] } {
  const subject = renderAutomationTemplate(rule.subject, vars, { escape: false });
  const body = renderAutomationTemplate(templateBody, vars);
  return { subject: subject.text, body: body.text, unfilled: [...new Set([...subject.unfilled, ...body.unfilled])] };
}

export async function sendAutomationEmail(input: {
  rule: AutomationRule;
  sendId: string;
  to: string;
  subject: string;
  body: string;
  clientId: string | null;
  isTest: boolean;
}): Promise<{ ok: true; providerId: string | null } | { ok: false; error: string }> {
  let html = input.body;
  if (!input.isTest) {
    const link = await unsubscribeUrl(input.to, input.rule.id);
    if (link) html += `\n\n<a href="${link}">Unsubscribe from these emails</a>`;
  }
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY },
      body: JSON.stringify({
        to: input.to,
        subject: input.subject,
        template: "custom",
        customHtml: html,
        ...(input.clientId ? { clientId: input.clientId } : {}),
        brandingUserId: input.rule.user_id,
        idempotencyKey: `automation-${input.sendId}`,
        metadata: { source: "email-automation", rule_id: input.rule.id, send_id: input.sendId, is_test: input.isTest },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) return { ok: false, error: String(data?.error || `Email service returned ${res.status}`) };
    return { ok: true, providerId: data.id ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Email service unreachable" };
  }
}
