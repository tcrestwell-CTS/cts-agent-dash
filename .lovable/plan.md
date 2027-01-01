# Plan: Supplier email automations, then yearly commission goal

Two features, built in this order and approved one at a time. Nothing is built until approved.

## Feature 1: Supplier-triggered email automations

### Step 1: How today's emails decide when to send (read from the code)

- **Payment reminders** (`auto-payment-reminders`): each run looks at unpaid, uncancelled payments due between 21 days ago and 30 days ahead, works out "days until due", and sends only on fixed days (final: 30/14/7/1 days before; deposit: 3/1; others: 14/3; then due day and every 3 days overdue up to 21). Before sending it looks for a saved record of that exact payment and milestone and skips if one exists. It has a dry-run mode that lists what it would send. It is not on a schedule today; no job for it exists.
- **Post-trip email** (`post-trip-trigger` then `post-trip-email`): a daily job at 10:00 UTC finds trips whose return date has passed, that are not cancelled or archived, have a client, and are not yet flagged as sent. It sends one email per trip, then sets a "sent" flag on the trip so it never repeats.
- **Campaigns** (`send-campaign`): removes every address on the do-not-email list before sending, and tags each email so delivery events can be matched back.
- **Delivery events** (`resend-webhook`): records delivered/opened/bounced/complained, but only for campaign emails. Bounces and complaints add the address to the do-not-email list.

What the new rules reuse:

- The same "work out the date distance, send on the matching day" logic as payment reminders, with the day count coming from the rule instead of being fixed.
- The same "check for a saved send first" protection, made stricter: the database itself refuses a second send for the same rule and booking.
- The same do-not-email list campaigns use.
- The same sending function (`send-email`) and company sender address.
- The same daily scheduled-job style already used by the newest job (group pay report). One new daily job; no new scheduler style.
- The same dry-run idea, used for all build testing.

### What gets built

1. **Rules** (one row per automation): supplier or "any", trigger, day count where the trigger needs one, template from the Template Library (email templates), subject line, on/off, owner advisor. Created OFF.
2. **Triggers**
   - Booking confirmed: booking moves to confirmed.
   - Deposit paid: a deposit payment is marked paid.
   - Final payment due: X days before an unpaid final payment's due date.
   - X days before departure / X days after return: from the trip's dates.
   - A rule only acts on the owner advisor's own bookings, and only on events that happen after the rule was switched on. Switching a rule on never emails past bookings.
3. **Daily runner**: for each active rule, finds matches, skips ones already sent, skips do-not-email addresses, skips clients who reached the daily cap, sends, and records the result. A missed day is caught up for up to 2 days, never longer.
4. **Send record**: every attempt saved with rule, booking/trip, client, status and delivery status. Delivery events update it.
5. **Automations page** (new menu item next to Template Library): list of rules, create from a template, pause/resume, "Send test to me", and a history tab showing what was sent and its delivery status.
6. **Safety**
   - Rules are created OFF.
   - "Send test to me" only ever goes to the signed-in advisor's own address; the recipient cannot be typed in.
   - Do-not-email addresses are skipped and shown as "skipped" in history.
   - Daily cap per client: 2 automation emails per day (changeable by admin).
   - A master "live sending" switch, admin only, OFF by default. While off, the daily job only lists what it would send. The daily job is created last, and I will not turn the master switch on; the owner does.
   - During build and testing: dry run and "send test to me" only. No email goes to a real client.

### Files and tables touched (Feature 1)

New tables
- `email_automation_rules`: owner, supplier (empty = any), trigger, day offset, template, subject, active (default off), activated date.
- `email_automation_sends`: rule, target (booking, payment or trip), client, recipient, status, provider message id, delivery status, timestamps. Unique on rule + target.
- `email_automation_settings`: one row: live sending (default off), daily cap per client (default 2).
- Access: advisors see and manage only their own rules and sends; admin and office admin see all; settings are admin only.

Existing table changed
- `bookings`: one new "confirmed at" date, filled automatically when a booking becomes confirmed. Needed because bookings do not record when they were confirmed, and without it a new rule could not tell new confirmations from old ones. No existing column or behaviour changes.

New functions
- `email-automations-run` (daily runner, also dry run).
- `email-automations-test` (send test to me).
- `_shared/email-automation-rules.ts` (matching and date logic, with tests).

Existing functions changed
- `resend-webhook`: add a branch that updates automation sends by message id. Campaign handling untouched.
- `send-email`: no change planned; the runner calls it as the system.

New screens and code
- `src/pages/Automations.tsx`, `src/components/automations/*`, `src/hooks/useEmailAutomations.ts`.
- `src/App.tsx` (one route), `src/components/layout/Sidebar.tsx` (one menu item).
- Tests: `src/test/email-automation-rules.test.ts`.

Schedule
- One daily job, 13:41 UTC.

### Risks (Feature 1)

- **Email appearance**: the sending function strips colours and images from custom content (seen on the Brittany email). Automation emails arrive with the branded header and footer and plain structured text in between.
- **Final payment due overlaps payment reminders**: automatic payment reminders were deliberately switched off in May 2026 and are sent by hand. A "final payment due" rule brings an automatic payment email back for the suppliers it covers. It stays off until someone turns it on.
- **Sender address**: system sends use the company default, send@crestwellgetaways.com, with replies going to the agency address. Per-advisor reply addresses are not included.
- **Unsubscribe link**: today's link only works for campaigns. I will extend it so automation emails carry a working one; this is a small change to the `unsubscribe` function.
- **Email history**: the shared email history did not record the last two custom sends in this chat. The new send record is the source of truth, so a gap there cannot cause a repeat.
- **Only two email templates exist** in the Template Library today, both booking-information templates. Rules need suitable templates written first.
- **New "confirmed at" on bookings**: low risk, but bookings carry many automatic calculations; I will check a booking save still behaves the same.
- **Running cost**: one daily job; small.

### Credit estimate (Feature 1)

About 18–26 credits to build and test. Basis: the Claire group payment feature (one table, three functions, one page) cost 16.8 credits in this chat; this one is larger.

## Feature 2: Yearly commission goal and progress

### Definition used (so the bar matches the report)

The Commission Report's "Commission Earned" card is the sum of the commission amount on every row in the report: paid, pending and expected (bookings with commission but no commission record yet), dated by when the row was created, before the advisor/agency split. Progress will be exactly that, filtered to 1 January–31 December of the current year and to the one advisor. Current 2026 figures under this definition exist for three advisors, so the card will not start empty.

The advisor's own take-home share is the report's separate "Agent Payouts" figure. The plan uses "Commission Earned" as asked. Say so if the goal should track take-home instead.

### What gets built

1. **Goals**: one goal per advisor per year. Only admin can set or change it; the advisor can read their own.
2. **Progress card**: goal, earned, remaining, percent.
   - On the advisor's dashboard: their own.
   - On the Commission Report: the signed-in person's own, or the chosen advisor's when the advisor filter is used.
3. **Admin team table**: a new "Goals" tab in Team Management, admin only: each advisor with goal, earned, remaining, percent, sorted by percent, with the goal editable in place.
4. One shared calculation used by the card, the report and the team table, with a test, so the three cannot drift apart.

No certification, IATA or CLIA bars.

### Files and tables touched (Feature 2)

New table
- `advisor_commission_goals`: advisor, year, goal amount, set by, timestamps. Unique on advisor + year. Read: the advisor themself and admin. Write: admin only.

New code
- `src/lib/commissionGoal.ts`, `src/hooks/useCommissionGoal.ts`, `src/components/commissions/CommissionGoalCard.tsx`, `src/components/team/TeamGoalsTable.tsx`, `src/test/commission-goal.test.ts`.

Existing files changed
- `src/components/dashboard/DashboardContent.tsx`: add the card.
- `src/pages/CommissionReport.tsx`: add the card; totals logic untouched.
- `src/pages/TeamManagement.tsx`: add the admin "Goals" tab.

### Risks (Feature 2)

- **Advisors cannot open the Commission Report today**: it is limited to admin, office admin and bookkeeper. Since access must not change, advisors will see their card on the dashboard only; the card on the report is seen by staff.
- **"Expected" rows count as earned**, as on the report. There are 52 such bookings today, so earned can be well above what has been paid.
- **Year is by created date**, as on the report, not by travel or paid date.
- **Dashboard and report fetch the same rows**: the dashboard card adds one extra data load for advisors.

### Credit estimate (Feature 2)

About 6–10 credits to build and test.

## Not changed

Other pages, sign-in, roles, payments and package versions. Existing reminder, post-trip and campaign emails keep working as they do now.

## Assumptions to confirm at approval

- Daily cap of 2 automation emails per client.
- Goal tracks "Commission Earned", not take-home.
- Advisors see their goal on the dashboard only.
