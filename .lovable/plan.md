# Claire's 60th: replace Settle Up with real $50-per-person card payments

## What the owner gets

1. On Claire's celebration page, the Settle Up block becomes "Pay for the Island Tour, $50.00 per person" with a new QR code, a "Pay $50.00 per person" button and a "Download QR (PNG)" link. All three lead to a new public pay page.
2. Pay page at `/group/cccb3ae4b7d9178092ba9ca5/pay`: name, email, number of people (1 to 10), a live total, card entry, then a thank-you screen showing name, people, amount paid, date and a reference.
3. Each payment shows up in the dashboard payment views and on Claire's trip, through the same webhook flow as other card payments.
4. A daily organizer email (off until an address is saved in a setting).
5. An owner-only "Send pay link to RSVP'd guests" action with recipient list, preview and explicit confirm.
6. RSVPs and the RSVP form are not touched.

## Checked in the project today

- The Settle Up block is in `src/pages/GroupLanding.tsx` (lines 936-970) behind `isClaireCelebration`, using `src/assets/claire-settleup-qr.png`.
- Claire's main trip is `85a455bc…`, owned by Tim's account, with no client attached, no invoice, no payments yet and 14 sub-trips.
- Island tour RSVPs saying yes: 6 guests, 8 people (section `claire-birthplace-island-tour`). The welcome dinner has 5 separate yes RSVPs.
- Card payments for groups already run on the client Stripe account: the function creates the payment, a pending row is written to `checkout_payments`, and `stripe-webhook` writes the paid `trip_payments` row (the `group_deposit` branch is the model).
- `create-standalone-payment` creates a new "[Online Payment]" shell trip per payment. This plan does not use it: payments go on Claire's real trip so they are grouped in one place.
- Public functions use the shared rate limiter; project rules keep payment endpoints outside the Turnstile check.
- No QR code package is installed.
- Only live Stripe keys are stored. There is no test-mode key in the project.

## QuickBooks: what this payment would do

A paid card payment on a trip fires the existing automatic QuickBooks posting (`on_trip_payment_paid` → `qbo-sync-trigger`, "client payment received"). That posting needs a client on the trip. Claire's main trip has none, so as things stand each $50 payment would attempt to post and fail with "no client/customer linked", leaving an error in the QuickBooks sync log instead of an invoice or payment.

Choices for the owner (the plan builds option A unless told otherwise):

- A. Keep tour payments out of QuickBooks automatic posting. They are recorded in the CRM and dashboard only; the function skips this payment type cleanly, with no error entries. You book the tour money in QuickBooks yourself.
- B. Post them to QuickBooks as client funds. This needs a client to post against (for example Claire as the customer for all tour payments), and may auto-create one invoice for the trip under your existing client-funds rules.

The separate Stripe deposit/clearing posting (`trg_qbo_deposit_posted`) was not traced yet; the first build step is to confirm it leaves these rows alone under option A.

## Build steps

1. Database (one migration)
   - New table `group_pay_pages`: trip, title, price per person in cents (5000), max people (10), RSVP section it belongs to, organizer email (empty), active flag. Admin-only access; the public only reaches it through the function. One row for Claire.
   - Two nullable columns on `checkout_payments`: `group_pay_page_id` and `people_count`.
   - Allow a new `checkout_payments` payment type `group_tour`.
2. New public function `group-pay`
   - `config`: returns title, price and max people for a token.
   - `create`: validates name, email and people (whole number 1 to 10) with Zod; computes amount = price x people on the server from `group_pay_pages`; ignores any amount sent by the browser; creates the Stripe payment with no fee added and metadata `payment_type = group_tour`; writes the pending `checkout_payments` row. Rate limited per IP. Logs through the existing payment attempt log, never card data (card details go straight from the browser to Stripe).
   - `receipt`: returns status, name, people, amount and date for the thank-you screen, checked against Stripe.
3. `stripe-webhook`: add a `group_tour` branch modelled on `group_deposit`: once per Stripe payment, insert a paid `trip_payments` row on Claire's trip (payer name and email, "St. Kitts island tour, N people", Stripe fee), link the `checkout_payments` row, notify Tim in the app. Refunds and failures follow the existing paths.
4. `qbo-sync-trigger`: option A skip (or option B posting).
5. Pay page: new `src/pages/GroupPay.tsx` and route `/group/:token/pay` in `src/App.tsx`, styled with the celebration theme, checked at 320/390px.
6. Landing page: replace the Settle Up block and its import in `GroupLanding.tsx`; delete the old QR image. The new QR is a PNG generated once for the fixed pay link and stored as an app asset, so no package is added. The download link serves that same PNG.
7. Daily organizer email: new function `group-pay-report`, run once a day by a scheduled job. Lists who paid (name, people, amount, date), total collected, and island-tour yes RSVPs with no payment under the same email. Sends through the existing email sender and writes to the email log. If the organizer email setting is empty it sends nothing.
8. Owner action: new function `group-pay-invite` (admin role only, checked on the server) with `preview` (recipient list plus the email content) and `send` (requires the confirm flag and the exact recipient list shown). One email log row per send, repeat sends blocked unless re-confirmed. A dialog for it, plus the organizer email field, goes on the trip's landing page editor (`GroupLandingBuilder.tsx`). Nothing sends on its own.
9. Tests: amount rule ($50 x people, 1 to 10, browser amount ignored), webhook applies once, unpaid-guest matching, empty organizer email sends nothing, invite requires confirm and admin. Stripe and email are stubbed in tests.

## Files and tables touched

- New: `supabase/functions/group-pay/`, `group-pay-report/`, `group-pay-invite/`, `src/pages/GroupPay.tsx`, an invite dialog component, tests, one QR asset.
- Edited: `src/pages/GroupLanding.tsx`, `src/App.tsx` (one route), `src/pages/GroupLandingBuilder.tsx`, `supabase/functions/stripe-webhook/index.ts`, `supabase/functions/qbo-sync-trigger/index.ts`.
- Removed: `src/assets/claire-settleup-qr.png`.
- Tables: new `group_pay_pages`; two columns and one allowed value on `checkout_payments`; rows written to `trip_payments`, `checkout_payments`, `email_logs`, `agent_notifications`, `payment_ip_logs`; one new daily scheduled job. `event_rsvps` is read only.
- Not touched: other groups, sign-in, roles, package versions, the RSVP form.

## Risks and things to decide

- Test mode: no Stripe test key exists here. Without one, checks stop before any charge (stubbed tests, plus the page checked in the browser up to card entry). For a full test-card run, add a test secret key, test publishable key and test webhook secret in Project Settings → Secrets; the pay function would use them only on the preview address. No live charge is made either way.
- Flat $50 means the agency absorbs Stripe's card fee, roughly $1.75 per $50 at standard card rates.
- Trip totals: paid rows on Claire's main trip raise that trip's "paid" figures. It has no invoice, so no invoice changes.
- "Has not paid" is matched by email. A guest who pays with a different email, or whose share is covered by someone else, still appears as unpaid in the report and in the invite list. The preview lets you remove names before sending.
- Unpaid lists use island tour RSVPs only, not welcome dinner RSVPs.
- Your saved rule says client payment links use the public website's `/pay` page. That page takes its amount from the link, so it cannot meet the server-computed-amount requirement. This pay page lives in the CRM app as a stated exception for group celebration pages.
- The rate limiter is the existing in-memory one: it stops bursts but resets when the function restarts.
- The webhook and QuickBooks functions are shared by all payments. Changes are one added branch each, covered by tests, and deployed together.
- Stripe emails its own receipt to the payer on a real payment. That is Stripe's, not an app email.
- The pay page and new block only reach guests after you publish.

## Credit estimate

Roughly 25 to 40 credits for build, tests and browser checks. This is an estimate, not a quote: the comparable card-address change in this chat cost about 6 credits and this is four to five times the size. Each round of follow-up changes adds to it.
