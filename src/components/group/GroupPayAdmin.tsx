import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail, Send } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useIsAdmin } from "@/hooks/useAdmin";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isValidGroupPayEmail } from "@/lib/groupPay";

type Recipient = { name: string; email: string; party_size: number; last_sent_at: string | null };
type Preview = { recipients: Recipient[]; subject: string; html: string; pay_url: string; from: string };
type SendResult = { email: string; status: string; error: string | null };

async function invokeInvite<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("group-pay-invite", { body });
  if (error) {
    let message = "The request failed.";
    try { message = (await (error as { context?: Response }).context?.json())?.error || message; } catch { /* keep default */ }
    throw new Error(message);
  }
  return data as T;
}

export function InviteDialog({ pageId, open, onOpenChange }: { pageId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [batchId] = useState(() => crypto.randomUUID());
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<SendResult[] | null>(null);

  const preview = useQuery({
    queryKey: ["group-pay-invite-preview", pageId, batchId],
    queryFn: () => invokeInvite<Preview>({ action: "preview", page_id: pageId }),
    enabled: open,
    retry: false,
  });
  const selected = (preview.data?.recipients ?? []).filter((r) => !excluded.has(r.email));

  const send = useMutation({
    mutationFn: () => invokeInvite<{ results: SendResult[] }>({
      action: "send", page_id: pageId, confirm: true, batch_id: batchId, emails: selected.map((r) => r.email),
    }),
    onSuccess: (data) => {
      setResults(data.results);
      const sent = data.results.filter((r) => r.status === "sent").length;
      toast.success(`${sent} of ${data.results.length} emails sent`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Send pay link to RSVP'd guests</DialogTitle>
          <DialogDescription>
            Only guests who RSVP'd yes and have not paid are listed. Nothing is sent until you confirm below.
          </DialogDescription>
        </DialogHeader>

        {preview.isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {preview.isError && <p role="alert" className="text-sm text-destructive">{(preview.error as Error).message}</p>}

        {results && (
          <ul className="space-y-1 text-sm">
            {results.map((r) => (
              <li key={r.email} className="flex justify-between gap-3">
                <span className="break-all">{r.email}</span>
                <span className={r.status === "sent" ? "text-emerald-700" : "text-destructive"}>
                  {r.status === "sent" ? "Sent" : r.status === "already_sent" ? "Already sent" : `Failed${r.error ? `: ${r.error}` : ""}`}
                </span>
              </li>
            ))}
          </ul>
        )}

        {preview.data && !results && (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-medium">Recipients ({selected.length} of {preview.data.recipients.length})</p>
              {preview.data.recipients.length === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">Every guest who RSVP'd yes has paid. There is no one to email.</p>
              ) : (
                <ul className="mt-2 space-y-2 rounded-md border p-3 text-sm">
                  {preview.data.recipients.map((r) => (
                    <li key={r.email} className="flex items-start gap-2">
                      <Checkbox
                        id={`rcpt-${r.email}`}
                        checked={!excluded.has(r.email)}
                        onCheckedChange={(v) => {
                          setConfirmed(false);
                          setExcluded((prev) => { const next = new Set(prev); if (v) next.delete(r.email); else next.add(r.email); return next; });
                        }}
                      />
                      <label htmlFor={`rcpt-${r.email}`} className="min-w-0 flex-1">
                        <span className="font-medium">{r.name}</span> <span className="break-all text-muted-foreground">({r.email})</span>
                        <span className="block text-xs text-muted-foreground">
                          Party of {r.party_size}{r.last_sent_at ? ` · last sent ${new Date(r.last_sent_at).toLocaleDateString()}` : ""}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="text-sm font-medium">Email preview</p>
              <p className="text-xs text-muted-foreground">From {preview.data.from} · Subject: {preview.data.subject}</p>
              <iframe title="Email preview" sandbox="" srcDoc={preview.data.html} className="mt-2 h-72 w-full rounded-md border bg-white" />
            </div>
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <Checkbox id="confirm-send" checked={confirmed} disabled={selected.length === 0} onCheckedChange={(v) => setConfirmed(v === true)} />
              <label htmlFor="confirm-send">I have reviewed the list. Send this email to {selected.length} guest{selected.length === 1 ? "" : "s"} now.</label>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{results ? "Close" : "Cancel"}</Button>
          {!results && (
            <Button onClick={() => send.mutate()} disabled={!confirmed || selected.length === 0 || send.isPending}>
              {send.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              Send {selected.length} email{selected.length === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Owner-only settings for a group pay page: organizer email and the pay-link send. */
export function GroupPayAdminCard({ tripId }: { tripId: string }) {
  const { data: isAdmin } = useIsAdmin();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string | null>(null);
  const [dialogKey, setDialogKey] = useState(0);
  const [open, setOpen] = useState(false);

  const page = useQuery({
    queryKey: ["group-pay-page", tripId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("group_pay_pages")
        .select("id, title, price_per_person_cents, organizer_email, active")
        .eq("trip_id", tripId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!isAdmin && !!tripId,
  });

  const save = useMutation({
    mutationFn: async (value: string) => {
      const { error } = await supabase.from("group_pay_pages").update({ organizer_email: value || null }).eq("id", page.data!.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Organizer email saved");
      setEmail(null);
      queryClient.invalidateQueries({ queryKey: ["group-pay-page", tripId] });
    },
    onError: () => toast.error("Could not save the organizer email"),
  });

  if (!isAdmin || !page.data) return null;
  const current = email ?? page.data.organizer_email ?? "";
  const valid = current.trim() === "" || isValidGroupPayEmail(current);

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">Tour payments</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {page.data.title}: ${(page.data.price_per_person_cents / 100).toFixed(2)} per person, paid by card on the public pay page.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="organizer-email" className="text-sm">Daily summary email goes to</Label>
          <Input id="organizer-email" type="email" placeholder="Leave empty to send no summary" value={current} onChange={(e) => setEmail(e.target.value)} />
          {!valid && <p className="text-xs text-destructive">Enter a valid email address or leave it empty.</p>}
          <p className="text-xs text-muted-foreground">
            {page.data.organizer_email ? "A summary is emailed once a day." : "No summary is sent until an address is saved."}
          </p>
          <Button size="sm" variant="outline" disabled={!valid || email === null || save.isPending} onClick={() => save.mutate(current.trim().toLowerCase())}>
            <Mail className="mr-1.5 h-4 w-4" /> Save
          </Button>
        </div>
        <Button size="sm" className="w-full whitespace-normal h-auto py-2" onClick={() => { setDialogKey((k) => k + 1); setOpen(true); }}>
          <Send className="mr-1.5 h-4 w-4 shrink-0" /> Send pay link to RSVP'd guests
        </Button>
        {open && <InviteDialog key={dialogKey} pageId={page.data.id} open={open} onOpenChange={setOpen} />}
      </CardContent>
    </Card>
  );
}
