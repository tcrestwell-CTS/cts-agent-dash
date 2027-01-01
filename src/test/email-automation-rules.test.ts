import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import {
  dailyCapReached, decideSend, findUnsupportedFields, nextDeliveryStatus, renderAutomationTemplate,
  splitTemplateSubject, type AutomationRuleTiming,
} from "@/lib/emailAutomationRules";

const rule = (patch: Partial<AutomationRuleTiming>): AutomationRuleTiming => ({
  trigger_type: "before_departure", offset_days: 7, is_active: true, activated_at: "2027-01-01T12:00:00Z", ...patch,
});
const TODAY = "2027-03-10";

describe("email automation rules", () => {
  it("keeps the app copy identical to the copy the daily runner uses", () => {
    const app = readFileSync(resolve(__dirname, "../lib/emailAutomationRules.ts"), "utf8");
    const runner = readFileSync(resolve(__dirname, "../../supabase/functions/_shared/email-automation-rules.ts"), "utf8");
    expect(app).toBe(runner);
  });

  it("never sends for a rule that is off", () => {
    expect(decideSend(rule({ is_active: false }), { date: "2027-03-17" }, TODAY).send).toBe(false);
    expect(decideSend(rule({ activated_at: null }), { date: "2027-03-17" }, TODAY).send).toBe(false);
  });

  it("sends X days before departure, on that day only", () => {
    expect(decideSend(rule({}), { date: "2027-03-17" }, TODAY)).toEqual({ send: true, sendDate: TODAY });
    expect(decideSend(rule({}), { date: "2027-03-18" }, TODAY).send).toBe(false);
  });

  it("catches up a missed day for two days and no longer", () => {
    expect(decideSend(rule({}), { date: "2027-03-15" }, TODAY).send).toBe(true);
    expect(decideSend(rule({}), { date: "2027-03-14" }, TODAY).send).toBe(false);
  });

  it("does not email about a departure or due date that has already passed", () => {
    expect(decideSend(rule({ offset_days: 0 }), { date: "2027-03-09" }, TODAY).send).toBe(false);
    expect(decideSend(rule({ trigger_type: "final_payment_due", offset_days: 0 }), { date: "2027-03-09" }, TODAY).send).toBe(false);
  });

  it("sends X days after return", () => {
    const r = rule({ trigger_type: "after_return", offset_days: 3 });
    expect(decideSend(r, { date: "2027-03-07" }, TODAY).send).toBe(true);
    expect(decideSend(r, { date: "2027-03-08" }, TODAY).send).toBe(false);
  });

  it("never emails past bookings when a rule is switched on", () => {
    const on = rule({ trigger_type: "booking_confirmed", offset_days: 0, activated_at: "2027-03-10T15:00:00Z" });
    expect(decideSend(on, { date: "2027-03-10", timestamp: "2027-03-10T14:59:00Z" }, TODAY).send).toBe(false);
    expect(decideSend(on, { date: "2027-03-10", timestamp: "2027-03-10T15:01:00Z" }, TODAY).send).toBe(true);
    // A date-based send day that fell before the rule was switched on is not made up later.
    expect(decideSend(rule({ activated_at: "2027-03-10T15:00:00Z" }), { date: "2027-03-16" }, TODAY).send).toBe(false);
  });

  it("sends when a deposit is paid after the rule was switched on", () => {
    const r = rule({ trigger_type: "deposit_paid", offset_days: 0 });
    expect(decideSend(r, { date: "2027-03-09", timestamp: "2027-03-09T18:00:00Z" }, TODAY).send).toBe(true);
    expect(decideSend(r, { date: "2027-03-09" }, TODAY).send).toBe(false);
  });

  it("stops at the daily limit per client", () => {
    expect(dailyCapReached(1, 2)).toBe(false);
    expect(dailyCapReached(2, 2)).toBe(true);
  });

  it("fills in known fields and reports the ones it cannot fill", () => {
    const out = renderAutomationTemplate("Hi [Client First Name], {{trip_name}} with [Hotel Name] & {{mystery}}", {
      client_name: "Ana <b>", trip_name: "Rome",
    });
    expect(out.text).toBe("Hi Ana &lt;b&gt;, Rome with [Hotel Name] & {{mystery}}");
    expect(out.unfilled).toEqual(["{{mystery}}", "[Hotel Name]"]);
  });

  it("treats a known field with no value as unfilled", () => {
    expect(renderAutomationTemplate("Ref [Confirmation Number]", { confirmation_number: "" }).unfilled).toEqual(["[Confirmation Number]"]);
  });

  it("finds template fields an automation cannot fill", () => {
    expect(findUnsupportedFields("Hi [Client First Name], see [Advisor Name]")).toEqual([]);
    expect(findUnsupportedFields("Room: [Room Type]")).toEqual(["[Room Type]"]);
  });

  it("splits the subject line off a library template", () => {
    expect(splitTemplateSubject("Subject: Hello [Destination]\n\nHi there")).toEqual({ subject: "Hello [Destination]", body: "Hi there" });
    expect(splitTemplateSubject("Hi there")).toEqual({ subject: null, body: "Hi there" });
  });

  it("only moves delivery status forward, and a bounce always wins", () => {
    expect(nextDeliveryStatus(null, "email.delivered")).toBe("delivered");
    expect(nextDeliveryStatus("opened", "email.delivered")).toBeNull();
    expect(nextDeliveryStatus("clicked", "email.bounced")).toBe("bounced");
    expect(nextDeliveryStatus("bounced", "email.opened")).toBeNull();
    expect(nextDeliveryStatus(null, "email.sent")).toBeNull();
  });
});
