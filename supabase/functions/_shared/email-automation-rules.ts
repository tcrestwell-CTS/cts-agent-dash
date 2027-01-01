// Pure rules for supplier-triggered email automations: when a rule sends, how a
// template is filled in, and how delivery status moves forward.
//
// src/lib/emailAutomationRules.ts is a byte-identical copy (enforced by test),
// so the Automations page and the daily runner can never disagree.

export type AutomationTrigger =
  | "booking_confirmed"
  | "deposit_paid"
  | "final_payment_due"
  | "before_departure"
  | "after_return";

export const AUTOMATION_TRIGGERS: Record<AutomationTrigger, { label: string; usesDays: boolean; daysLabel: string }> = {
  booking_confirmed: { label: "Booking confirmed", usesDays: false, daysLabel: "" },
  deposit_paid: { label: "Deposit paid", usesDays: false, daysLabel: "" },
  final_payment_due: { label: "Final payment due", usesDays: true, daysLabel: "days before the due date" },
  before_departure: { label: "Days before departure", usesDays: true, daysLabel: "days before departure" },
  after_return: { label: "Days after return", usesDays: true, daysLabel: "days after return" },
};

export const AUTOMATION_TRIGGER_KEYS = Object.keys(AUTOMATION_TRIGGERS) as AutomationTrigger[];

/** A missed daily run is caught up for this many days, never longer. */
export const CATCH_UP_DAYS = 2;

export const FINAL_PAYMENT_TYPES = ["final", "final_balance", "final_payment", "balance_due"];

/** Adds whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function describeTrigger(trigger: AutomationTrigger, offsetDays: number): string {
  const days = `${offsetDays} day${offsetDays === 1 ? "" : "s"}`;
  switch (trigger) {
    case "booking_confirmed": return "When a booking is confirmed";
    case "deposit_paid": return "When a deposit is paid";
    case "final_payment_due": return offsetDays === 0 ? "On the final payment due date" : `${days} before the final payment is due`;
    case "before_departure": return offsetDays === 0 ? "On the departure date" : `${days} before departure`;
    case "after_return": return offsetDays === 0 ? "On the return date" : `${days} after return`;
  }
}

export interface AutomationRuleTiming {
  trigger_type: AutomationTrigger;
  offset_days: number;
  is_active: boolean;
  /** When the rule was last switched on. */
  activated_at: string | null;
}

export interface AutomationEvent {
  /** The date the rule counts from: confirmed, paid, due, departure or return date. */
  date: string | null;
  /** Exact moment of the event, for "booking confirmed" and "deposit paid". */
  timestamp?: string | null;
}

export type SendDecision = { send: true; sendDate: string } | { send: false; reason: string };

/**
 * Decides whether a rule emails for one event today. A rule never acts on
 * anything from before it was switched on, and never more than CATCH_UP_DAYS late.
 */
export function decideSend(rule: AutomationRuleTiming, event: AutomationEvent, today: string): SendDecision {
  if (!rule.is_active || !rule.activated_at) return { send: false, reason: "rule_off" };
  if (!event.date) return { send: false, reason: "no_date" };
  const eventDate = event.date.slice(0, 10);
  const activatedDay = rule.activated_at.slice(0, 10);
  let sendDate: string;

  switch (rule.trigger_type) {
    case "booking_confirmed":
    case "deposit_paid":
      if (!event.timestamp || new Date(event.timestamp).getTime() < new Date(rule.activated_at).getTime()) {
        return { send: false, reason: "before_rule_was_on" };
      }
      sendDate = eventDate;
      break;
    case "final_payment_due":
    case "before_departure":
      if (eventDate < today) return { send: false, reason: "date_passed" };
      sendDate = addDays(eventDate, -rule.offset_days);
      break;
    case "after_return":
      sendDate = addDays(eventDate, rule.offset_days);
      break;
    default:
      return { send: false, reason: "unknown_trigger" };
  }

  if (sendDate > today) return { send: false, reason: "not_yet" };
  if (sendDate < activatedDay) return { send: false, reason: "before_rule_was_on" };
  if (sendDate < addDays(today, -CATCH_UP_DAYS)) return { send: false, reason: "too_late" };
  return { send: true, sendDate };
}

/** True when the client already got the daily limit of automation emails. */
export function dailyCapReached(sentToday: number, cap: number): boolean {
  return sentToday >= Math.max(1, cap);
}

export interface TemplateField { key: string; label: string; brackets: string[] }

/** Fields a template may use, as {{key}} or as one of the [Bracket] labels. */
export const TEMPLATE_FIELDS: TemplateField[] = [
  { key: "client_name", label: "Client first name", brackets: ["Client First Name", "Client Name", "First Name"] },
  { key: "trip_name", label: "Trip name", brackets: ["Trip Name", "Trip"] },
  { key: "destination", label: "Destination", brackets: ["Destination", "Trip / Destination"] },
  { key: "depart_date", label: "Departure date", brackets: ["Departure Date"] },
  { key: "return_date", label: "Return date", brackets: ["Return Date"] },
  { key: "travel_dates", label: "Travel dates", brackets: ["Travel Dates"] },
  { key: "supplier_name", label: "Supplier", brackets: ["Supplier", "Supplier Name"] },
  { key: "confirmation_number", label: "Confirmation number", brackets: ["Confirmation Number"] },
  { key: "amount_due", label: "Amount due", brackets: ["Amount Due"] },
  { key: "due_date", label: "Payment due date", brackets: ["Due Date"] },
  { key: "advisor_name", label: "Advisor name", brackets: ["Advisor Name"] },
  { key: "agency_name", label: "Agency name", brackets: ["Agency Name"] },
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Splits a leading "Subject: ..." line off a Template Library email template. */
export function splitTemplateSubject(content: string): { subject: string | null; body: string } {
  const match = /^\s*Subject:[ \t]*(.+?)[ \t]*\r?\n/i.exec(content || "");
  if (!match) return { subject: null, body: (content || "").trim() };
  return { subject: match[1].trim(), body: content.slice(match[0].length).trim() };
}

/**
 * Fills a template. `unfilled` lists every field that is still a placeholder
 * afterwards; an email with unfilled fields must not go to a client.
 */
export function renderAutomationTemplate(
  text: string,
  vars: Record<string, string | null | undefined>,
  options: { escape?: boolean } = {},
): { text: string; unfilled: string[] } {
  const escape = options.escape !== false;
  const value = (key: string): string | null => {
    const v = String(vars[key] ?? "").trim();
    return v ? (escape ? escapeHtml(v) : v) : null;
  };
  const byBracket = new Map<string, string>();
  for (const field of TEMPLATE_FIELDS) {
    for (const b of field.brackets) byBracket.set(b.toLowerCase(), field.key);
  }

  let out = (text || "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key: string) => value(key) ?? whole);
  out = out.replace(/\[([^\[\]\n]{1,80})\]/g, (whole, label: string) => {
    const key = byBracket.get(label.trim().toLowerCase());
    return key ? value(key) ?? whole : whole;
  });

  const unfilled = new Set<string>();
  for (const m of out.matchAll(/\{\{\s*[\w.]+\s*\}\}/g)) unfilled.add(m[0]);
  for (const m of out.matchAll(/\[[A-Za-z][^\[\]\n]{1,80}\]/g)) unfilled.add(m[0]);
  return { text: out, unfilled: [...unfilled] };
}

/** Placeholders a template uses that an automation cannot fill in. */
export function findUnsupportedFields(text: string): string[] {
  const all: Record<string, string> = {};
  for (const field of TEMPLATE_FIELDS) all[field.key] = "x";
  return renderAutomationTemplate(text, all).unfilled;
}

export type DeliveryStatus = "delivered" | "opened" | "clicked" | "bounced" | "complained";

const DELIVERY_EVENTS: Record<string, DeliveryStatus> = {
  "email.delivered": "delivered",
  "email.opened": "opened",
  "email.clicked": "clicked",
  "email.bounced": "bounced",
  "email.complained": "complained",
};
const DELIVERY_ORDER: DeliveryStatus[] = ["delivered", "opened", "clicked"];

/** Delivery status only moves forward; a bounce or complaint always wins. */
export function nextDeliveryStatus(current: string | null | undefined, eventType: string): DeliveryStatus | null {
  const next = DELIVERY_EVENTS[eventType];
  if (!next) return null;
  if (next === "bounced" || next === "complained") return next;
  if (current === "bounced" || current === "complained") return null;
  const cur = DELIVERY_ORDER.indexOf(current as DeliveryStatus);
  return DELIVERY_ORDER.indexOf(next) > cur ? next : null;
}
