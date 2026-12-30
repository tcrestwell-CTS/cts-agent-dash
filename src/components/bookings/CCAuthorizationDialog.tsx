import { useState, useEffect, useRef } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import {
  CreditCard, Send, Eye, EyeOff, Clock, Shield, Copy, Loader2, Plus, Lock, AlertTriangle,
} from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { useCCAuthorizations, CCAuthorization } from "@/hooks/useCCAuthorizations";
import { useAuth } from "@/contexts/AuthContext";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

interface Recipient {
  id: string;
  label: string;
  name: string;
  email: string;
}

interface CCAuthorizationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookingId: string;
  clientId: string;
  clientName: string;
  bookingAmount: number;
  bookingReference: string;
  relatedBookingIds?: string[];
}

export function CCAuthorizationDialog({
  open, onOpenChange, bookingId, clientId, clientName, bookingAmount, bookingReference, relatedBookingIds,
}: CCAuthorizationDialogProps) {
  const { authorizations, loading, creating, fetchAuthorizations, createAuthorization, decryptCC } = useCCAuthorizations(bookingId, relatedBookingIds);
  const [view, setView] = useState<"list" | "create" | "view-cc">("list");
  const [amount, setAmount] = useState(bookingAmount.toString());
  const [description, setDescription] = useState("");
  
  // View CC state
  const [selectedAuth, setSelectedAuth] = useState<CCAuthorization | null>(null);
  const [password, setPassword] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [ccData, setCcData] = useState<any>(null);
  const [timeLeft, setTimeLeft] = useState(60);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Recipient selection
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [recipientId, setRecipientId] = useState<string>("primary");
  const [customEmail, setCustomEmail] = useState("");

  useEffect(() => {
    if (open) {
      fetchAuthorizations();
      setView("list");
      setAmount(bookingAmount.toString());
      setCcData(null);
      setPassword("");
      setTimeLeft(60);
      setRecipientId("primary");
      setCustomEmail("");

      // Load possible recipients: primary client + companions with emails
      (async () => {
        try {
          const { supabase } = await import("@/integrations/supabase/client");
          const list: Recipient[] = [];
          const { data: client } = await supabase
            .from("clients")
            .select("id, name, first_name, last_name, email")
            .eq("id", clientId)
            .maybeSingle();
          const clientDisplayName =
            client?.name ||
            [client?.first_name, client?.last_name].filter(Boolean).join(" ") ||
            clientName;
          if (client?.email) {
            list.push({
              id: "primary",
              label: `${clientDisplayName} (primary)`,
              name: clientDisplayName,
              email: client.email,
            });
          }
          const { data: companions } = await supabase
            .from("client_companions")
            .select("id, first_name, last_name, email")
            .eq("client_id", clientId);
          (companions || []).forEach((c: any) => {
            if (!c.email) return;
            const cName = [c.first_name, c.last_name].filter(Boolean).join(" ") || "Companion";
            list.push({ id: c.id, label: `${cName} (companion)`, name: cName, email: c.email });
          });
          setRecipients(list);
        } catch (e) {
          console.error("Failed to load CC auth recipients:", e);
        }
      })();
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [open, fetchAuthorizations, bookingAmount]);

  // 60-second countdown timer
  useEffect(() => {
    if (ccData && timeLeft > 0) {
      timerRef.current = setInterval(() => {
        setTimeLeft((prev) => {
          if (prev <= 1) {
            clearInterval(timerRef.current!);
            setCcData(null);
            toast.info("CC information hidden — re-authorize to view again");
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      return () => {
        if (timerRef.current) clearInterval(timerRef.current);
      };
    }
  }, [ccData, timeLeft]);

  const handleCreate = async () => {
    const result = await createAuthorization({
      booking_id: bookingId,
      client_id: clientId,
      authorization_amount: parseFloat(amount),
      authorization_description: description || undefined,
    });
    if (result) {
      setView("list");
      setAmount(bookingAmount.toString());
      setDescription("");
    }
  };

  const handleViewCC = async () => {
    if (!selectedAuth || !password) return;
    setVerifying(true);
    const data = await decryptCC(selectedAuth.id, password);
    setVerifying(false);
    if (data) {
      setCcData(data);
      setTimeLeft(60);
      setPassword("");
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  };

  const billingAddress = ccData ? [
    ccData.billing_street,
    [ccData.billing_city, ccData.billing_state].filter(Boolean).join(", "),
    ccData.billing_zip,
  ].filter(Boolean).join("\n") : "";

  const PRODUCTION_DOMAIN = "https://app.crestwelltravels.com";

  const getAuthLink = (token: string) => {
    return `${PRODUCTION_DOMAIN}/authorize/${token}`;
  };

  const copyAuthLink = (token: string) => {
    navigator.clipboard.writeText(getAuthLink(token));
    toast.success("Authorization link copied to clipboard");
  };

  const [sendingEmail, setSendingEmail] = useState(false);

  const sendAuthLinkEmail = async (auth: CCAuthorization) => {
    setSendingEmail(true);
    try {
      const { supabase } = await import("@/integrations/supabase/client");

      // Resolve the selected recipient
      let toEmail: string | null = null;
      let toName = clientName;
      if (recipientId === "custom") {
        const trimmed = customEmail.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
          toast.error("Enter a valid email address for the custom recipient");
          return;
        }
        toEmail = trimmed;
      } else {
        const selected = recipients.find((r) => r.id === recipientId);
        if (!selected) {
          toast.error("Choose who to send the authorization to");
          return;
        }
        toEmail = selected.email;
        toName = selected.name;
      }
      if (!toEmail) {
        toast.error("Selected recipient has no email on file");
        return;
      }

      const amountFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
        .format(auth.authorization_amount);
      const link = getAuthLink(auth.access_token);

      const customHtml = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
          <h2 style="color: #0D1B2A;">Credit Card Authorization Request</h2>
          <p>Hi ${toName || "there"},</p>
          <p>Please complete your credit card authorization for booking <strong>${bookingReference}</strong> in the amount of <strong>${amountFmt}</strong>.</p>
          ${auth.authorization_description ? `<p style="color:#4b5563;">${auth.authorization_description}</p>` : ""}
          <p style="margin: 24px 0; text-align: center;">
            <a href="${link}" style="background-color: #0D7377; color: white; padding: 14px 32px; text-decoration: none; border-radius: 8px; display: inline-block; font-weight: 600;">Complete CC Authorization</a>
          </p>
          <p style="font-size: 13px; color: #6b7280;">This is a secure, encrypted form. Your card information is protected and only visible to your travel advisor for a limited time.</p>
          <p style="font-size: 12px; color: #9ca3af; word-break: break-all;">If the button doesn't work, copy this link: ${link}</p>
        </div>
      `;

      const { error } = await supabase.functions.invoke("send-email", {
        body: {
          to: toEmail,
          clientId,
          template: "custom",
          subject: `Credit Card Authorization — ${bookingReference}`,
          customHtml,
          data: { clientName: toName || clientName },
        },
      });
      if (error) throw error;
      toast.success(`CC authorization link emailed to ${toName || toEmail}`);
    } catch (err: any) {
      console.error("Failed to send CC auth email:", err);
      toast.error(err?.message || "Failed to send email");
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5" />
            CC Authorization — {bookingReference}
          </DialogTitle>
          <DialogDescription>
            Manage credit card authorizations for {clientName}
          </DialogDescription>
        </DialogHeader>

        {/* List View */}
        {view === "list" && (
          <div className="space-y-4">
            <Button onClick={() => setView("create")} className="w-full gap-2">
              <Plus className="h-4 w-4" /> Request CC Authorization
            </Button>

            <div className="space-y-2">
              <Label>Send authorization to</Label>
              <Select value={recipientId} onValueChange={setRecipientId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose recipient" />
                </SelectTrigger>
                <SelectContent>
                  {recipients.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.label} — {r.email}
                    </SelectItem>
                  ))}
                  <SelectItem value="custom">Someone else (enter email)</SelectItem>
                </SelectContent>
              </Select>
              {recipientId === "custom" && (
                <Input
                  type="email"
                  value={customEmail}
                  onChange={(e) => setCustomEmail(e.target.value)}
                  placeholder="recipient@example.com"
                />
              )}
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : authorizations.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                No CC authorizations for this booking yet.
              </p>
            ) : (
              <div className="space-y-3">
                {authorizations.map((auth) => (
                  <Card key={auth.id}>
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium">
                            ${Number(auth.authorization_amount).toLocaleString()}
                          </p>
                          {auth.authorization_description && (
                            <p className="text-xs text-muted-foreground">{auth.authorization_description}</p>
                          )}
                        </div>
                        <Badge variant={auth.status === "authorized" ? "default" : "secondary"}>
                          {auth.status}
                        </Badge>
                      </div>

                      {auth.status === "authorized" && auth.last_four && (
                        <div className="flex items-center gap-2 text-sm">
                          <CreditCard className="h-4 w-4 text-muted-foreground" />
                          <span>•••• {auth.last_four}</span>
                          <span className="text-muted-foreground">— {auth.cardholder_name}</span>
                        </div>
                      )}

                      {auth.expires_at && (
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          Expires {format(new Date(auth.expires_at), "MMM d, yyyy")}
                        </div>
                      )}

                      <div className="flex gap-2">
                        {auth.status === "pending" && (
                          <>
                            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => copyAuthLink(auth.access_token)}>
                              <Copy className="h-3.5 w-3.5" /> Copy Link
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="gap-1.5"
                              onClick={() => sendAuthLinkEmail(auth)}
                              disabled={sendingEmail}
                            >
                              {sendingEmail ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                              Email to Client
                            </Button>
                          </>
                        )}
                        {auth.status === "authorized" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5"
                            onClick={() => {
                              setSelectedAuth(auth);
                              setCcData(null);
                              setView("view-cc");
                            }}
                          >
                            <Eye className="h-3.5 w-3.5" /> View CC Info
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Create View */}
        {view === "create" && (
          <div className="space-y-4">
            <div>
              <Label>Authorization Amount ($)</Label>
              <Input
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <Label>Description (optional)</Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="e.g., Initial deposit for cruise booking"
                rows={2}
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setView("list")}>
                Cancel
              </Button>
              <Button
                className="flex-1 gap-2"
                onClick={handleCreate}
                disabled={creating || !amount || parseFloat(amount) <= 0}
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {creating ? "Creating..." : "Create & Get Link"}
              </Button>
            </div>
          </div>
        )}

        {/* View CC Info */}
        {view === "view-cc" && selectedAuth && (
          <div className="space-y-4">
            {!ccData ? (
              <>
                <div className="flex items-center gap-2 p-3 bg-warning/10 border border-warning/20 rounded-lg">
                  <Shield className="h-4 w-4 text-warning" />
                  <p className="text-sm text-warning">
                    Re-enter your password to view CC details. Info will be visible for 60 seconds.
                  </p>
                </div>
                <div>
                  <Label>Your Password</Label>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your account password"
                    onKeyDown={(e) => e.key === "Enter" && handleViewCC()}
                  />
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1" onClick={() => setView("list")}>
                    Cancel
                  </Button>
                  <Button
                    className="flex-1 gap-2"
                    onClick={handleViewCC}
                    disabled={verifying || !password}
                  >
                    {verifying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                    {verifying ? "Verifying..." : "Authenticate & View"}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <span className="text-sm font-medium">Auto-hide in {timeLeft}s</span>
                  </div>
                  <div className="h-2 w-24 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-destructive transition-all"
                      style={{ width: `${(timeLeft / 60) * 100}%` }}
                    />
                  </div>
                </div>

                <Card>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs text-muted-foreground">Card Number</Label>
                      <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => copyToClipboard(ccData.card_number, "Card number")}>
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                    <p className="font-mono text-lg tracking-wider">{ccData.card_number.replace(/(.{4})/g, "$1 ").trim()}</p>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs text-muted-foreground">Expiry</Label>
                        <p className="font-mono">{ccData.expiry}</p>
                      </div>
                      <div>
                        <Label className="text-xs text-muted-foreground">CVV</Label>
                        <p className="font-mono">{ccData.cvv}</p>
                      </div>
                    </div>

                    <div>
                      <Label className="text-xs text-muted-foreground">Cardholder</Label>
                      <p className="font-medium">{ccData.cardholder_name}</p>
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <Label className="text-xs text-muted-foreground">Billing Address</Label>
                        {billingAddress && (
                          <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => copyToClipboard(billingAddress, "Billing address")}>
                            <Copy className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                      <p className="text-sm whitespace-pre-line">{billingAddress || "Not provided"}</p>
                    </div>
                  </CardContent>
                </Card>

                <Button variant="outline" className="w-full" onClick={() => { setCcData(null); setView("list"); }}>
                  <EyeOff className="h-4 w-4 mr-2" /> Hide & Return
                </Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
