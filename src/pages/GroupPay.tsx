import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { loadStripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { ArrowLeft, CheckCircle2, Loader2, Printer, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { STRIPE_PUBLISHABLE_KEY } from "@/lib/stripePublishableKey";
import { groupPayTotalCents, isValidGroupPayEmail } from "@/lib/groupPay";

const FN_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/group-pay`;
const CELEBRATION_TOKEN = "cccb3ae4b7d9178092ba9ca5";

type PayConfig = {
  title: string;
  description: string | null;
  trip_name: string;
  price_per_person_cents: number;
  max_people: number;
  test_publishable_key: string | null;
};
type Started = { client_secret: string; payment_intent: string; amount_cents: number; people: number };
type Receipt = { name: string; email: string; people: number | null; amount_cents: number; reference: string; paid_at: string; title: string };

const usd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Something went wrong. Please try again.");
  return data as T;
}

function CardStep({ amountCents, onPaid }: { amountCents: number; onPaid: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    setBusy(true);
    setError("");
    const result = await stripe.confirmPayment({ elements, redirect: "if_required" });
    setBusy(false);
    if (result.error) { setError(result.error.message ?? "Your payment did not go through."); return; }
    if (result.paymentIntent?.status === "succeeded" || result.paymentIntent?.status === "processing") onPaid();
    else setError("Your payment was not completed. Please try again.");
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <PaymentElement options={{ layout: "tabs" }} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" size="lg" className="w-full" disabled={!stripe || busy}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
        Pay {usd(amountCents)}
      </Button>
      <p className="text-center text-xs text-muted-foreground">Secure card payment by Stripe. No card fee is added.</p>
    </form>
  );
}

export default function GroupPay() {
  const { token = "" } = useParams<{ token: string }>();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [people, setPeople] = useState(1);
  const [touched, setTouched] = useState(false);
  const [started, setStarted] = useState<Started | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const config = useQuery({
    queryKey: ["group-pay-config", token],
    queryFn: () => call<PayConfig>({ action: "config", token }),
    enabled: !!token,
    retry: false,
  });

  const stripePromise = useMemo(
    () => (config.data ? loadStripe(config.data.test_publishable_key || STRIPE_PUBLISHABLE_KEY) : null),
    [config.data],
  );

  const start = useMutation({
    mutationFn: () => call<Started>({ action: "create", token, name: name.trim(), email: email.trim(), people }),
    onSuccess: setStarted,
  });

  const nameOk = name.trim().length >= 2;
  const emailOk = isValidGroupPayEmail(email);
  const cfg = config.data;
  const totalCents = cfg ? groupPayTotalCents(cfg.price_per_person_cents, people) : 0;

  const onPaid = async () => {
    if (!started || !cfg) return;
    const fallback: Receipt = {
      name: name.trim(), email: email.trim(), people: started.people, amount_cents: started.amount_cents,
      reference: "", paid_at: new Date().toISOString(), title: cfg.title,
    };
    try {
      setReceipt(await call<Receipt>({ action: "receipt", payment_intent: started.payment_intent, client_secret: started.client_secret }));
    } catch {
      setReceipt(fallback);
    }
  };

  const shell = token === CELEBRATION_TOKEN ? "luxury-celebration min-h-screen bg-background text-foreground" : "min-h-screen bg-background text-foreground";

  return (
    <div className={shell}>
      <main className="mx-auto w-full max-w-lg px-4 py-8 sm:py-12">
        <Link to={`/group/${token}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground print:hidden">
          <ArrowLeft className="h-4 w-4" /> Back to the trip page
        </Link>

        {config.isLoading && (
          <div className="mt-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" /></div>
        )}

        {config.isError && (
          <Card className="mt-6">
            <CardContent className="pt-6">
              <h1 className="text-xl font-semibold">Payment page not available</h1>
              <p className="mt-2 text-sm text-muted-foreground">{(config.error as Error).message}</p>
            </CardContent>
          </Card>
        )}

        {cfg && receipt && (
          <Card className="mt-6">
            <CardContent className="space-y-4 pt-6 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-accent" />
              <h1 className="break-words text-2xl font-semibold">Thank you, {receipt.name}!</h1>
              <p className="text-sm text-muted-foreground">Your payment for the {receipt.title || cfg.title} was received.</p>
              <dl className="mx-auto grid max-w-sm grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border p-4 text-left text-sm">
                <dt className="text-muted-foreground">Amount paid</dt><dd className="text-right font-semibold">{usd(receipt.amount_cents)}</dd>
                <dt className="text-muted-foreground">People</dt><dd className="text-right">{receipt.people ?? "-"}</dd>
                <dt className="text-muted-foreground">Date</dt><dd className="text-right">{new Date(receipt.paid_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}</dd>
                <dt className="text-muted-foreground">Email</dt><dd className="break-all text-right">{receipt.email}</dd>
                {receipt.reference && (<><dt className="text-muted-foreground">Reference</dt><dd className="text-right">{receipt.reference}</dd></>)}
              </dl>
              <p className="text-xs text-muted-foreground">A receipt was also emailed to you by Stripe.</p>
              <Button variant="outline" onClick={() => window.print()} className="print:hidden">
                <Printer className="mr-2 h-4 w-4" /> Print this receipt
              </Button>
            </CardContent>
          </Card>
        )}

        {cfg && !receipt && (
          <Card className="mt-6">
            <CardHeader>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{cfg.trip_name}</p>
              <CardTitle className="break-words text-2xl">{cfg.title}</CardTitle>
              <p className="text-sm font-semibold text-accent">{usd(cfg.price_per_person_cents)} per person</p>
              {cfg.description && <p className="text-sm text-muted-foreground">{cfg.description}</p>}
            </CardHeader>
            <CardContent>
              {!started ? (
                <form
                  className="space-y-4"
                  noValidate
                  onSubmit={(e) => { e.preventDefault(); setTouched(true); if (nameOk && emailOk) start.mutate(); }}
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="pay-name">Your name</Label>
                    <Input id="pay-name" value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} />
                    {touched && !nameOk && <p className="text-xs text-destructive">Enter your name.</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pay-email">Email</Label>
                    <Input id="pay-email" type="email" value={email} maxLength={320} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
                    {touched && !emailOk && <p className="text-xs text-destructive">Enter a valid email address.</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pay-people">Number of people</Label>
                    <Select value={String(people)} onValueChange={(v) => setPeople(Number(v))}>
                      <SelectTrigger id="pay-people"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: cfg.max_people }, (_, i) => i + 1).map((n) => (
                          <SelectItem key={n} value={String(n)}>{n} {n === 1 ? "person" : "people"}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-4 py-3">
                    <span className="text-sm text-muted-foreground">{people} × {usd(cfg.price_per_person_cents)}</span>
                    <span className="text-lg font-semibold" data-testid="pay-total">Total {usd(totalCents)}</span>
                  </div>
                  {start.isError && <p role="alert" className="text-sm text-destructive">{(start.error as Error).message}</p>}
                  <Button type="submit" size="lg" className="w-full" disabled={start.isPending}>
                    {start.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Continue to card payment
                  </Button>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
                    <span className="min-w-0 break-words">{name.trim()} · {started.people} {started.people === 1 ? "person" : "people"}</span>
                    <span className="shrink-0 font-semibold">{usd(started.amount_cents)}</span>
                  </div>
                  <Elements stripe={stripePromise} options={{ clientSecret: started.client_secret, appearance: { theme: "stripe" } }}>
                    <CardStep amountCents={started.amount_cents} onPaid={onPaid} />
                  </Elements>
                  <Button variant="ghost" size="sm" className="w-full" onClick={() => setStarted(null)}>Change details</Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
