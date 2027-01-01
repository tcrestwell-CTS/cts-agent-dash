import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Loader2, Plus, Send, ShieldCheck, Trash2, Zap } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useIsAdmin } from "@/hooks/useAdmin";
import {
  useAutomationRules, useAutomationSettings, useDeleteAutomationRule, useSendAutomationTest,
  useSetAutomationActive, useUpdateAutomationSettings, type AutomationRuleRow,
} from "@/hooks/useEmailAutomations";
import { AutomationRuleDialog } from "@/components/automations/AutomationRuleDialog";
import { AutomationHistory } from "@/components/automations/AutomationHistory";
import { describeTrigger, findUnsupportedFields, splitTemplateSubject } from "@/lib/emailAutomationRules";

type Confirm = { kind: "on" | "delete"; rule: AutomationRuleRow } | { kind: "live" } | null;

function ruleProblem(rule: AutomationRuleRow): string | null {
  if (!rule.template || rule.template.is_archived || !rule.template.content) return "Its template is missing or archived.";
  const unsupported = findUnsupportedFields(`${rule.subject}\n${splitTemplateSubject(rule.template.content).body}`);
  return unsupported.length
    ? `Its template has fields an automation cannot fill in: ${unsupported.slice(0, 4).join(", ")}${unsupported.length > 4 ? "…" : ""}`
    : null;
}

export default function Automations() {
  const { user } = useAuth();
  const { data: isAdmin } = useIsAdmin();
  const { data: rules = [], isLoading, isError } = useAutomationRules();
  const { data: settings } = useAutomationSettings();
  const updateSettings = useUpdateAutomationSettings();
  const setActive = useSetAutomationActive();
  const remove = useDeleteAutomationRule();
  const sendTest = useSendAutomationTest();

  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "history" ? "history" : "rules";
  const page = Math.max(1, Number.parseInt(params.get("page") || "1", 10) || 1);
  const historyRule = params.get("rule");
  const patchParams = (patch: Record<string, string | null>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [cap, setCap] = useState<string | null>(null);

  const live = settings?.live_sending === true;
  const capValue = cap ?? String(settings?.daily_cap_per_client ?? 2);

  const toggle = (rule: AutomationRuleRow, on: boolean) => {
    if (!on) { setActive.mutate({ id: rule.id, is_active: false }); return; }
    const problem = ruleProblem(rule);
    if (problem) { toast.error(`This automation cannot be turned on. ${problem}`); return; }
    setConfirm({ kind: "on", rule });
  };

  const saveCap = () => {
    const n = Number(capValue);
    if (!Number.isInteger(n) || n < 1 || n > 10) { toast.error("Enter a whole number from 1 to 10"); return; }
    updateSettings.mutate({ daily_cap_per_client: n }, { onSuccess: () => { setCap(null); toast.success("Daily limit saved"); } });
  };

  const runConfirm = () => {
    if (!confirm) return;
    if (confirm.kind === "on") setActive.mutate({ id: confirm.rule.id, is_active: true });
    if (confirm.kind === "delete") remove.mutate(confirm.rule.id);
    if (confirm.kind === "live") updateSettings.mutate({ live_sending: true }, { onSuccess: () => toast.success("Live sending is on") });
    setConfirm(null);
  };

  return (
    <DashboardLayout>
      <div className="p-4 sm:p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10.5px] font-semibold uppercase tracking-[.13em] text-muted-foreground">Crestwell Travel Services</p>
            <h1 className="flex items-center gap-2 text-[18px] font-semibold tracking-[-0.025em] text-foreground">
              <Zap className="h-[17px] w-[17px]" /> Automations
            </h1>
            <p className="text-sm text-muted-foreground">Set an email up once and it goes to your clients on its own, from the company address.</p>
          </div>
          <Button onClick={() => setDialogOpen(true)}><Plus className="mr-1 h-4 w-4" /> New automation</Button>
        </div>

        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  Live sending
                  <Badge className={live ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}>{live ? "On" : "Off"}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {live
                    ? "Automations that are turned on email clients once a day."
                    : "No automation emails go to clients while this is off, even for automations that are turned on. Only an admin can turn it on."}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Each client gets at most {settings?.daily_cap_per_client ?? 2} automation email{(settings?.daily_cap_per_client ?? 2) === 1 ? "" : "s"} a day. Clients on the do-not-email list are always skipped.
                </p>
              </div>
            </div>
            {isAdmin && (
              <div className="flex flex-wrap items-end gap-4">
                <div className="space-y-1">
                  <Label htmlFor="automation-cap" className="text-xs">Daily limit per client</Label>
                  <div className="flex gap-2">
                    <Input id="automation-cap" type="number" min={1} max={10} className="w-20" value={capValue} onChange={(e) => setCap(e.target.value)} />
                    <Button variant="outline" onClick={saveCap} disabled={cap === null || updateSettings.isPending}>Save</Button>
                  </div>
                </div>
                <div className="flex items-center gap-2 pb-2">
                  <Switch
                    id="automation-live"
                    checked={live}
                    disabled={updateSettings.isPending}
                    onCheckedChange={(on) => (on ? setConfirm({ kind: "live" }) : updateSettings.mutate({ live_sending: false }, { onSuccess: () => toast.success("Live sending is off") }))}
                  />
                  <Label htmlFor="automation-live">Live sending</Label>
                </div>
              </div>
            )}
          </div>
        </Card>

        <Tabs value={tab} onValueChange={(v) => patchParams({ tab: v === "history" ? "history" : null, page: null })}>
          <TabsList>
            <TabsTrigger value="rules">Automations</TabsTrigger>
            <TabsTrigger value="history">Sent emails</TabsTrigger>
          </TabsList>

          <TabsContent value="rules">
            <Card className="overflow-x-auto">
              {isLoading ? (
                <div className="flex justify-center p-12"><Loader2 className="animate-spin" /></div>
              ) : isError ? (
                <div className="p-12 text-center text-sm text-destructive">Automations could not be loaded.</div>
              ) : rules.length === 0 ? (
                <div className="p-12 text-center text-sm text-muted-foreground">
                  No automations yet. Click <strong>New automation</strong> to create one from a template.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Automation</TableHead>
                      <TableHead>Sends</TableHead>
                      <TableHead>Supplier</TableHead>
                      <TableHead>Template</TableHead>
                      <TableHead>On</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rules.map((rule) => {
                      const problem = ruleProblem(rule);
                      return (
                        <TableRow key={rule.id}>
                          <TableCell className="min-w-[12rem]">
                            <p className="font-medium">{rule.name}</p>
                            <p className="text-xs text-muted-foreground">{rule.subject}</p>
                            {rule.user_id !== user?.id && <Badge variant="outline" className="mt-1">Another advisor's</Badge>}
                            {problem && <p className="mt-1 text-xs text-destructive">{problem}</p>}
                          </TableCell>
                          <TableCell className="min-w-[10rem]">{describeTrigger(rule.trigger_type, rule.offset_days)}</TableCell>
                          <TableCell>{rule.supplier_id ? rule.supplier?.name || "Supplier" : "Any supplier"}</TableCell>
                          <TableCell>{rule.template?.name || "Unavailable"}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Switch
                                checked={rule.is_active}
                                disabled={setActive.isPending}
                                onCheckedChange={(on) => toggle(rule, on)}
                                aria-label={`${rule.is_active ? "Pause" : "Turn on"} ${rule.name}`}
                              />
                              <span className="text-sm text-muted-foreground">{rule.is_active ? "On" : "Off"}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button variant="outline" size="sm" disabled={sendTest.isPending} onClick={() => sendTest.mutate(rule.id)}>
                                <Send className="mr-1 h-3.5 w-3.5" /> Send test to me
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => patchParams({ tab: "history", rule: rule.id, page: null })}>Sent</Button>
                              <Button variant="ghost" size="icon" aria-label={`Delete ${rule.name}`} onClick={() => setConfirm({ kind: "delete", rule })}>
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Card>
          </TabsContent>

          <TabsContent value="history">
            <AutomationHistory
              rules={rules}
              page={page}
              ruleId={historyRule}
              onPageChange={(p) => patchParams({ page: p > 1 ? String(p) : null })}
              onRuleChange={(id) => patchParams({ rule: id, page: null })}
            />
          </TabsContent>
        </Tabs>
      </div>

      <AutomationRuleDialog open={dialogOpen} onOpenChange={setDialogOpen} />

      <AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "on" && `Turn on “${confirm.rule.name}”?`}
              {confirm?.kind === "delete" && `Delete “${confirm.rule.name}”?`}
              {confirm?.kind === "live" && "Turn on live sending?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "on" && (live
                ? "From now on, matching clients get this email automatically. Bookings and payments from before now are not emailed."
                : "It will start matching from now, but no client is emailed until an admin turns on live sending.")}
              {confirm?.kind === "delete" && "The automation and its sent-email history are removed. This cannot be undone."}
              {confirm?.kind === "live" && "Every automation that is turned on will start emailing real clients on the next daily run."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={runConfirm}>
              {confirm?.kind === "delete" ? "Delete" : "Turn on"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DashboardLayout>
  );
}
