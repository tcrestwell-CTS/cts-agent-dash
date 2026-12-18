import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import DOMPurify from "dompurify";
import { BedDouble, CalendarDays, Check, ChevronRight, Hotel, MapPin, Ticket, Users, Wine } from "lucide-react";
import crestwellLogo from "@/assets/CTN-Logo.png";
import { money } from "@/lib/hawaiiProposal";
import { parseLocalDate } from "@/lib/utils";
import { eventSelectionTotals, groupEventPackages, type EventGroupProposalConfig, type EventOption } from "@/lib/eventGroupProposal";

const fmt = (d: string | null, o: Intl.DateTimeFormatOptions) => (d ? parseLocalDate(d).toLocaleDateString("en-US", o) : "");

function dateRange(start: string | null, end: string | null) {
  if (!start) return "";
  if (!end) return fmt(start, { month: "long", day: "numeric", year: "numeric" });
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${fmt(start, { month: "long", day: "numeric" })}–${fmt(end, sameMonth ? { day: "numeric" } : { month: "long", day: "numeric" })}, ${end.slice(0, 4)}`;
}

function dayLabel(start: string | null, day: number) {
  if (!start) return `Day ${day}`;
  const d = parseLocalDate(start);
  d.setDate(d.getDate() + day - 1);
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

export function EventGroupProposal({ token, data }: { token: string; data: any }) {
  const trip = data.trip;
  const content = trip.group_landing_content || {};
  const config = content.proposal_config as EventGroupProposalConfig;
  const title = trip.group_landing_headline || trip.trip_name;
  const packages = useMemo(() => groupEventPackages((data.cabinOptions || []) as EventOption[]), [data.cabinOptions]);
  const occupancies = useMemo(() => Array.from(new Set(packages.flatMap((p) => p.options.map((o) => o.category_name)))), [packages]);
  const [packageName, setPackageName] = useState("");
  const [optionId, setOptionId] = useState("");
  const pkg = packages.find((p) => p.name === packageName);
  const option = pkg?.options.find((o) => o.id === optionId);
  const totals = option ? eventSelectionTotals(option) : null;
  const dates = dateRange(trip.depart_date, trip.return_date);
  const noun = config.optionsNoun || "ticket level";
  const days = (data.itineraryHighlights || []).reduce((acc: Record<number, any[]>, item: any) => {
    (acc[item.day_number] ||= []).push(item);
    return acc;
  }, {});
  const inclusions: string[] = content.inclusions || [];
  const sections: { id: string; title: string; content: string }[] = content.additional_sections || [];
  const contact = data.advisor?.phone || data.branding?.phone;
  const email = data.branding?.email_address;

  const pickPackage = (name: string) => {
    setPackageName(name);
    const next = packages.find((p) => p.name === name);
    const sameOccupancy = next?.options.find((o) => o.category_name === option?.category_name);
    setOptionId(sameOccupancy?.id || "");
  };

  return <main className="min-h-screen bg-background text-foreground hawaii-proposal">
    <Helmet>
      <title>{title} | Crestwell Travel Services</title>
      <meta name="description" content={`${config.intro}`.slice(0, 155)} />
      <meta property="og:title" content={`${title} | Crestwell Travel Services`} />
      <meta property="og:description" content={`${config.intro}`.slice(0, 155)} />
      <meta property="og:type" content="website" />
      <meta name="robots" content="noindex" />
    </Helmet>

    <header className="relative min-h-[560px] md:min-h-[660px] overflow-hidden flex items-end bg-primary">
      {trip.cover_image_url && <img src={trip.cover_image_url} alt={title} loading="eager" decoding="async" fetchPriority="high" className="absolute inset-0 h-full w-full object-cover" />}
      <div className="absolute inset-0 bg-primary/55" />
      <div className="relative w-full max-w-7xl mx-auto px-5 md:px-10 pb-12 md:pb-16 text-primary-foreground">
        <img src={data.branding?.logo_url || crestwellLogo} alt="Crestwell Travel Services" className="h-20 md:h-28 w-auto object-contain object-left mb-8" />
        <p className="text-xs md:text-sm font-semibold uppercase tracking-[0.2em] text-accent">{config.kicker}</p>
        <h1 className="font-display text-4xl sm:text-5xl md:text-7xl font-semibold mt-3 break-words">{title}</h1>
        <p className="max-w-2xl text-lg md:text-xl mt-4 text-primary-foreground/90 leading-relaxed">{config.intro}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-2 mt-7 text-sm font-medium">
          <span className="flex items-center gap-2"><Hotel className="h-4 w-4 text-accent shrink-0" /> {config.hotel.name}</span>
          {dates && <span className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-accent shrink-0" /> {dates}</span>}
          <span className="flex items-center gap-2"><Ticket className="h-4 w-4 text-accent shrink-0" /> {packages.length} {noun}s to choose from</span>
        </div>
      </div>
    </header>

    <section className="max-w-7xl mx-auto px-5 md:px-10 py-14 md:py-20">
      <p className="section-kicker">The weekend</p>
      <h2 className="font-display text-3xl md:text-5xl text-primary mt-2">{config.hotel.name}</h2>
      <p className="flex items-center gap-2 text-muted-foreground mt-3"><MapPin className="h-4 w-4 text-accent shrink-0" /> {config.hotel.location}</p>
      {trip.group_landing_description && <div className="text-muted-foreground mt-4 max-w-3xl leading-relaxed space-y-3" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(trip.group_landing_description) }} />}
      <ul className="flex flex-wrap gap-2 mt-6">{config.highlights.map((h) => <li key={h} className="text-sm border border-border rounded-full px-4 py-1.5 bg-card">{h}</li>)}</ul>

      {packages.length > 0 && <>
        <div className="mt-10 overflow-x-auto border border-border rounded-lg bg-card">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-primary text-primary-foreground"><tr>
              <th className="p-4 text-left capitalize">{noun}</th>
              {occupancies.map((name) => <th key={name} className="p-4 text-right"><span className="block">{name}</span><span className="text-xs font-normal text-primary-foreground/70">per person</span></th>)}
            </tr></thead>
            <tbody>{packages.map((p) => <tr key={p.name} className="border-t border-border align-top">
              <td className="p-4"><span className="font-semibold">{p.name}</span>{p.badge && <span className="ml-2 text-[10px] uppercase font-bold text-accent">{p.badge}</span>}<span className="block text-xs text-muted-foreground mt-1 max-w-md">{p.description}</span></td>
              {occupancies.map((name) => { const o = p.options.find((x) => x.category_name === name); return <td key={name} className="p-4 text-right tabular-nums">{o ? <><strong>{money(Number(o.price_per_person))}</strong>{o.sold_out && <span className="block text-xs text-muted-foreground">Sold out</span>}</> : <span className="text-muted-foreground">—</span>}</td>; })}
            </tr>)}</tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground mt-3">Prices are per person in USD for the full weekend and are not guaranteed until your advisor confirms the room and tickets.</p>
      </>}
    </section>

    {packages.length > 0 && <section className="bg-card border-y border-border">
      <div className="max-w-7xl mx-auto px-5 md:px-10 py-14 md:py-20">
        <p className="section-kicker">Compare your options</p>
        <h2 className="font-display text-3xl md:text-5xl text-primary mt-2">Build your weekend.</h2>
        <div className="grid lg:grid-cols-[minmax(0,1fr)_360px] gap-10 mt-10 items-start">
          <div className="space-y-10">
            <fieldset><legend className="proposal-step-title"><span>1</span>Choose your {noun}</legend>
              <div className="grid sm:grid-cols-3 gap-3 mt-4">{packages.map((p) => <button type="button" key={p.name} onClick={() => pickPackage(p.name)} aria-pressed={packageName === p.name} className={`proposal-choice items-start ${packageName === p.name ? "proposal-choice-active" : ""}`}><Wine className="h-5 w-5 shrink-0" /><span className="min-w-0"><strong>{p.name}</strong>{p.badge && <small className="text-accent font-semibold">{p.badge}</small>}<small>{p.description}</small><small>from {money(Math.min(...p.options.map((o) => Number(o.price_per_person))))} per person</small></span></button>)}</div>
              {!!pkg?.features.length && <div className="mt-4 border border-border rounded-lg bg-background p-4"><p className="text-xs uppercase font-bold tracking-[0.15em] text-accent">Included with {pkg.name}</p><ul className="flex flex-wrap gap-x-5 gap-y-1.5 mt-2 text-sm text-muted-foreground">{pkg.features.map((f) => <li key={f} className="flex items-start gap-1.5"><Check className="h-3.5 w-3.5 text-accent shrink-0 mt-1" />{f}</li>)}</ul></div>}
            </fieldset>
            <fieldset><legend className="proposal-step-title"><span>2</span>Choose your room</legend>
              {!pkg ? <p className="proposal-empty">Choose a {noun} first.</p> : <div className="grid sm:grid-cols-2 gap-3 mt-4">{pkg.options.map((o) => <button type="button" key={o.id} onClick={() => setOptionId(o.id)} aria-pressed={optionId === o.id} disabled={!!o.sold_out} className={`proposal-choice items-start disabled:opacity-60 ${optionId === o.id ? "proposal-choice-active" : ""}`}>{eventSelectionTotals(o).guests > 1 ? <Users className="h-5 w-5 shrink-0" /> : <BedDouble className="h-5 w-5 shrink-0" />}<span className="min-w-0"><strong>{o.category_name}</strong><small>{o.sold_out ? "Sold out" : `${money(Number(o.price_per_person))} per person`}</small></span></button>)}</div>}
            </fieldset>
          </div>
          <aside className="lg:sticky lg:top-6 border border-border bg-background rounded-lg p-6">
            <p className="text-xs uppercase font-bold tracking-[0.15em] text-accent">Your selection</p>
            <div className="space-y-3 mt-5 text-sm">
              <Line label="Dates" value={dates} />
              <Line label={noun.charAt(0).toUpperCase() + noun.slice(1)} value={pkg?.name} />
              <Line label="Room" value={option?.category_name} />
              <Line label="Price per person" value={totals ? money(totals.perPerson) : undefined} />
              <Line label="Deposit per person" value={option && Number(option.deposit_amount) > 0 ? money(Number(option.deposit_amount)) : undefined} />
            </div>
            <div className="border-t-2 border-accent mt-5 pt-5 flex justify-between gap-4"><span className="font-semibold">Room estimate</span><strong className="font-display text-2xl text-primary tabular-nums">{totals ? money(totals.roomTotal) : "—"}</strong></div>
            <p className="text-xs text-muted-foreground mt-2">{totals ? `For ${totals.guests} guest${totals.guests === 1 ? "" : "s"} in one room. Final pricing is confirmed by your advisor.` : `Choose a ${noun} and a room to see the estimate.`}</p>
          </aside>
        </div>
      </div>
    </section>}

    <section className="max-w-7xl mx-auto px-5 md:px-10 py-14 md:py-20 grid lg:grid-cols-2 gap-12">
      {Object.keys(days).length > 0 && <div>
        <p className="section-kicker">Day by day</p>
        <h2 className="font-display text-3xl md:text-4xl text-primary mt-2">Your weekend at a glance</h2>
        <ol className="mt-8 space-y-8">{Object.keys(days).map(Number).sort((a, b) => a - b).map((day) => <li key={day} className="border-l-2 border-accent pl-5">
          <p className="text-xs uppercase font-bold tracking-[0.15em] text-accent">{dayLabel(trip.depart_date, day)}</p>
          <ul className="mt-3 space-y-4">{days[day].map((item: any) => <li key={item.title}><h3 className="font-semibold text-primary">{item.title}</h3>{item.location && <p className="flex items-start gap-1.5 text-xs text-muted-foreground mt-1"><MapPin className="h-3.5 w-3.5 text-accent shrink-0 mt-0.5" />{item.location}</p>}{item.description && <p className="text-sm text-muted-foreground mt-1 leading-relaxed">{item.description}</p>}</li>)}</ul>
        </li>)}</ol>
        <a href={`/shared/${token}`} target="_blank" rel="noopener noreferrer" className="mt-8 inline-flex items-center gap-1 text-sm font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">View the full trip itinerary<ChevronRight className="h-4 w-4" /></a>
      </div>}
      <div className="space-y-8">
        {inclusions.length > 0 && <div className="border border-border rounded-lg bg-card p-6">
          <p className="section-kicker">What's included</p>
          <ul className="mt-4 space-y-2.5 text-sm">{inclusions.map((i) => <li key={i} className="flex items-start gap-2"><Check className="h-4 w-4 text-accent shrink-0 mt-0.5" />{i}</li>)}</ul>
        </div>}
        {sections.map((s) => <div key={s.id} className="border border-border rounded-lg bg-card p-6">
          <p className="section-kicker">{s.title}</p>
          <p className="mt-3 text-sm text-muted-foreground leading-relaxed whitespace-pre-line">{s.content}</p>
        </div>)}
      </div>
    </section>

    <section className="bg-primary text-primary-foreground">
      <div className="max-w-5xl mx-auto px-5 md:px-10 py-14 md:py-20">
        {trip.booking_flow_enabled ? <>
          <h2 className="font-display text-4xl md:text-5xl">Reserve your weekend.</h2>
          <p className="text-primary-foreground/75 mt-4 max-w-2xl">Choose your {noun} and room, then secure your spot with a deposit.</p>
          <a href={`/group/${token}/book`} className="mt-8 inline-flex items-center rounded-md bg-accent text-accent-foreground hover:bg-accent/90 min-h-12 px-8 py-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Start my reservation<ChevronRight className="ml-2 h-5 w-5" /></a>
        </> : <>
          <h2 className="font-display text-4xl md:text-5xl">Reservations open soon.</h2>
          <p className="text-primary-foreground/75 mt-4 max-w-2xl">Booking for this weekend is not open yet. Your Crestwell advisor confirms rooms, tickets and final pricing before anything is booked or charged.</p>
          {(contact || email) && <p className="mt-6 text-sm text-primary-foreground/90">Questions? {contact && <a href={`tel:${contact}`} className="font-semibold underline underline-offset-2">{contact}</a>}{contact && email && " · "}{email && <a href={`mailto:${email}`} className="font-semibold underline underline-offset-2 break-all">{email}</a>}</p>}
        </>}
        {trip.group_terms && <div className="bg-primary-foreground/10 border border-primary-foreground/20 rounded-md p-5 mt-10">
          <p className="text-xs uppercase font-bold tracking-[0.15em] text-accent">Terms</p>
          <p className="text-sm leading-relaxed text-primary-foreground/90 mt-2 whitespace-pre-line">{trip.group_terms}</p>
        </div>}
      </div>
    </section>
  </main>;
}

function Line({ label, value }: { label: string; value?: string }) {
  return <div className="flex justify-between gap-4 border-b border-border pb-3"><span className="text-muted-foreground">{label}</span><strong className="text-right">{value || "—"}</strong></div>;
}
