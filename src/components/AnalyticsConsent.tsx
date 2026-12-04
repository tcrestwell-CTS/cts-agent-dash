import { useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { needsAnswer, onConsentChange, readChoice, saveChoices } from "@/lib/consent";
import { syncAnalyticsRoute } from "@/lib/analytics";

export function AnalyticsConsent() {
  const { pathname } = useLocation();
  const policy = pathname === "/privacy";
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const gpc = (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
  useEffect(() => { syncAnalyticsRoute(); }, [pathname]);

  useEffect(() => {
    let active = true;
    const check = () => { void needsAnswer(["analytics"]).then((answer) => { if (active) setOpen(answer); }); };
    check();
    const unsub = onConsentChange(check);
    return () => { active = false; unsub(); };
  }, []);

  useEffect(() => {
    const app = document.getElementById("app-experience");
    if (app) app.inert = open && !policy;
    return () => { if (app) app.inert = false; };
  }, [open, policy]);

  useEffect(() => {
    if (!open || !policy || !panel.current) return;
    const element = panel.current;
    const original = document.body.style.paddingBottom;
    const resize = () => { document.body.style.paddingBottom = `${element.offsetHeight}px`; };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => { observer.disconnect(); document.body.style.paddingBottom = original; };
  }, [open, policy, settings]);

  const choose = (granted: boolean) => {
    saveChoices({ analytics: granted ? "granted" : "denied" });
    setOpen(false);
    setSettings(false);
  };
  const showSettings = () => {
    setAnalytics(readChoice("analytics") === "granted");
    setSettings(true);
    setOpen(true);
  };
  const content = <>
    <h2 id="analytics-consent-title" className="text-xl font-semibold">{settings ? "Cookie settings" : "Your privacy choices"}</h2>
    <p id="analytics-consent-description" className="text-sm text-muted-foreground leading-relaxed">
      We count visits without identifying you. If you accept, we also measure clicks and other actions.
      Google Analytics uses cookies to measure visits, reservations and payments. This helps us improve the site.
      {" "}<Link to="/privacy" className="underline text-primary">Privacy policy</Link>
    </p>
    {settings && <div className="space-y-4">
      <div className="flex items-center justify-between gap-4"><span className="text-sm">Necessary</span><span className="text-sm text-muted-foreground">Always on</span></div>
      <div className="flex items-center justify-between gap-4"><label htmlFor="analytics-consent" className="text-sm">Analytics, provided by Lovable and Google</label><Switch id="analytics-consent" checked={!gpc && analytics} onCheckedChange={setAnalytics} disabled={gpc} /></div>
      {gpc && <p className="text-sm text-muted-foreground">Your browser’s privacy signal keeps optional analytics off.</p>}
      <Button onClick={() => choose(analytics)} className="w-full">Save choices</Button>
    </div>}
    {!settings && <>
      <div className="grid grid-cols-2 gap-3"><Button variant="outline" onClick={() => choose(false)}>Reject all</Button><Button variant="outline" onClick={() => choose(true)}>Accept all</Button></div>
      <Button variant="ghost" onClick={showSettings}>Cookie settings</Button>
    </>}
  </>;

  return <>
    {!open && <Button variant="link" size="sm" className="fixed bottom-1 right-3 z-40 bg-background text-muted-foreground" onClick={showSettings}>Cookie settings</Button>}
    {open && policy ? <div ref={panel} className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-background p-5 shadow-lg"><div className="mx-auto max-w-xl space-y-4">{content}</div></div> :
      <DialogPrimitive.Root open={open}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-foreground/60" />
          <DialogPrimitive.Content aria-describedby="analytics-consent-description" aria-labelledby="analytics-consent-title" onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-lg space-y-4">
            <DialogPrimitive.Title className="sr-only">Privacy choices</DialogPrimitive.Title>
            {content}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>}
  </>;
}

export function AnalyticsPrivacy() {
  return <article className="mx-auto max-w-3xl px-5 py-12 space-y-6">
    <h1 className="text-3xl font-semibold">Privacy and analytics</h1>
    <p>Crestwell Travel Services uses Google Analytics 4 to understand visits, successful travel inquiries, trip registrations and successful online payments. Google receives page and campaign information, cookie-based browser identifiers, and non-personal event details such as a trip identifier, transaction identifier, amount and currency. We do not send traveler names, email addresses, card information or secure payment-link payloads as analytics event details.</p>
    <p>Optional analytics waits for acceptance in the EU/EEA, United Kingdom, Switzerland, Canada, and when the visitor’s region cannot be determined. Elsewhere analytics can run unless rejected. Global Privacy Control keeps optional analytics off. Use Cookie settings to change your choice at any time; rejecting stops new optional events, not previously collected information. Advertising storage, Google signals and advertising personalization are not enabled by this configuration.</p>
    <p>Lovable counts visits without identifying visitors before an optional analytics choice. Optional click and action measurement follows the analytics choice. Hosting, sign-in and payment services may use necessary storage to keep the service working. Rejecting analytics does not stop reservations, payments or emails.</p>
    <p>Consent choices are saved on this app’s domain: acceptances last up to one year and refusals are offered for review after 183 days. A previous refusal does not automatically enable tracking. The public website has its own consent settings, which must be configured separately.</p>
    <p>Google’s privacy information is available at <a className="text-primary underline" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a>. For privacy questions, contact your Crestwell travel advisor.</p>
  </article>;
}