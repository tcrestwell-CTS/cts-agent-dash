import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import type { AutomationTrigger } from "@/lib/emailAutomationRules";

export const AUTOMATION_HISTORY_PAGE_SIZE = 25;

export interface AutomationRuleRow {
  id: string;
  user_id: string;
  name: string;
  supplier_id: string | null;
  trigger_type: AutomationTrigger;
  offset_days: number;
  template_id: string;
  subject: string;
  is_active: boolean;
  activated_at: string | null;
  created_at: string;
  supplier: { id: string; name: string } | null;
  template: { id: string; name: string; content: string | null; is_archived: boolean } | null;
}

export interface AutomationSendRow {
  id: string;
  rule_id: string;
  recipient_email: string;
  subject: string;
  status: string;
  skip_reason: string | null;
  delivery_status: string | null;
  error_message: string | null;
  is_test: boolean;
  created_at: string;
  sent_at: string | null;
  rule: { name: string } | null;
}

export interface AutomationRuleInput {
  name: string;
  supplier_id: string | null;
  trigger_type: AutomationTrigger;
  offset_days: number;
  template_id: string;
  subject: string;
}

const RULES_KEY = ["email-automation-rules"];
const SETTINGS_KEY = ["email-automation-settings"];

export function useAutomationRules() {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...RULES_KEY, user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("email_automation_rules")
        .select("*, supplier:suppliers(id, name), template:library_templates(id, name, content, is_archived)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as unknown as AutomationRuleRow[];
    },
  });
}

export function useAutomationSettings() {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...SETTINGS_KEY, user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("email_automation_settings")
        .select("live_sending, daily_cap_per_client")
        .maybeSingle();
      if (error) throw error;
      return data ?? { live_sending: false, daily_cap_per_client: 2 };
    },
  });
}

export function useUpdateAutomationSettings() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: async (patch: { live_sending?: boolean; daily_cap_per_client?: number }) => {
      const { data, error } = await supabase
        .from("email_automation_settings")
        .update({ ...patch, updated_at: new Date().toISOString(), updated_by: user?.id ?? null })
        .eq("id", true)
        .select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("Only an admin can change this setting");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: SETTINGS_KEY }),
    onError: (e: Error) => toast.error(e.message || "Could not save the setting"),
  });
}

export function useCreateAutomationRule() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: async (input: AutomationRuleInput) => {
      if (!user) throw new Error("Not signed in");
      const { error } = await supabase.from("email_automation_rules").insert({ ...input, user_id: user.id });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: RULES_KEY });
      toast.success("Automation saved. It is off until you turn it on.");
    },
    onError: (e: Error) => toast.error(e.message || "Could not save the automation"),
  });
}

export function useSetAutomationActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      const { data, error } = await supabase
        .from("email_automation_rules").update({ is_active }).eq("id", id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("You cannot change this automation");
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: RULES_KEY });
      toast.success(v.is_active ? "Automation turned on" : "Automation paused");
    },
    onError: (e: Error) => toast.error(e.message || "Could not change the automation"),
  });
}

export function useDeleteAutomationRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("email_automation_rules").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: RULES_KEY });
      qc.invalidateQueries({ queryKey: ["email-automation-sends"] });
      toast.success("Automation deleted");
    },
    onError: (e: Error) => toast.error(e.message || "Could not delete the automation"),
  });
}

export function useSendAutomationTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ruleId: string) => {
      const { data, error } = await supabase.functions.invoke("email-automations-test", { body: { rule_id: ruleId } });
      if (error) {
        let message = "The test email could not be sent";
        try { message = (await (error as { context?: Response }).context?.json())?.error || message; } catch { /* keep default */ }
        throw new Error(message);
      }
      return data as { success: boolean; sent_to: string; unfilled: string[] };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["email-automation-sends"] });
      toast.success(`Test sent to ${data.sent_to}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useAutomationSends(page: number, ruleId: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["email-automation-sends", user?.id, page, ruleId],
    enabled: !!user,
    queryFn: async () => {
      const from = (page - 1) * AUTOMATION_HISTORY_PAGE_SIZE;
      let q = supabase
        .from("email_automation_sends")
        .select("id, rule_id, recipient_email, subject, status, skip_reason, delivery_status, error_message, is_test, created_at, sent_at, rule:email_automation_rules(name)", { count: "exact" })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + AUTOMATION_HISTORY_PAGE_SIZE - 1);
      if (ruleId) q = q.eq("rule_id", ruleId);
      const { data, error, count } = await q;
      if (error) throw error;
      return { rows: (data || []) as unknown as AutomationSendRow[], total: count ?? 0 };
    },
  });
}
