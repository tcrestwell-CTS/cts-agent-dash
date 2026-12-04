# CTS Travel GA4 implementation and validation report

**Date:** December 4, 2026 (UTC)  
**Property/tag audited:** CTS Travel, `G-PSD3RNQKRH`  
**Existing key-event names preserved:** `generate_lead`, `sign_up`, `trip_registration_complete`, `purchase`

## Result and deployment status

The CRM's existing Google Analytics implementation has been extended, not replaced. No additional analytics provider, tag manager, Google tag, or differently named conversion event was installed. No bookings, customer payments, refunds, emails, trip prices, roles or financial records were changed during this audit.

Two backend functions were deployed: `receive-funnel-lead` and `verify-stripe-payment`. Browser changes are in the project preview and **require publishing** before guests receive them. The public website at `crestwellgetaways.com` was inspected read-only; its independent source and Google Tag Manager container were not edited. There is no accessible Google Analytics reporting connection in this project, so the manually configured key events were treated as user-supplied evidence, not independently verified administrator settings.

**Important:** This is an implementation and controlled-test result, not proof that GA4 has received, counted or attributed a real conversion. Real successful registration/payment, GA4 receipt, and cross-domain session continuity remain unverified.

## Event-by-event audit

| Event | Already present / working evidence | Corrected here | Remaining limits |
|---|---|---|---|
| `generate_lead` | Published website quote, contact and port-guide code calls the event after a successful HTTP response, not on button click. | Hawaii and resort advisor-review selection submissions now emit it once only after `success: true` and a saved `proposalSelectionId`. These are inquiries, not booked trips. | Website handlers send both a custom `dataLayer` event and a direct `gtag` event. GTM may send a second copy. HTTP success alone does not prove every website API saved a new lead; those server handlers were not available in this checkout. |
| `sign_up` | CRM wizard already emitted it after successful booking submission. Published Travel Club code requires API success, skips existing members, and skips its honeypot path. | CRM wizard and legacy signup use saved registration identifiers and once-per-ID delivery guards. Existing wizard `sign_up` was retained, not added a second time. | The public Travel Club sends both `dataLayer` and direct `gtag` copies; inspect GTM before deciding which existing delivery path owns the event. |
| `trip_registration_complete` | No existing call was found anywhere in the CRM source. This is a concrete explanation for its missing data. | Added to successful standard wizard and legacy group signup. Requires a saved `group_booking_id` or `subTripId`. Card-authorization registrations count as completed registrations, not payments. | Not fired by opening a reservation page or by advisor-review-only proposal selections. Receipt still needs a permitted real visitor action after publishing. |
| `purchase` | Standard group wizard already counted an immediate Stripe `succeeded` response, not `processing`. Used only the deposit amount, not full trip value. | Added to existing secure payment-link completion and verified Checkout return. All corrected paths use the same canonical PaymentIntent ID, actual Stripe intent/session amount, uppercase currency, and live-mode/succeeded checks. | No server GA4 sender exists. Delayed payments, redirect-only PaymentIntent completions, browser closure, manual card charges, offline receipts, financing disbursements and later webhook-only success can still be absent from GA4. Private client-portal Checkout return remains outside the CRM analytics route allowlist. |

### Event semantics

- Registration means the CRM accepted and saved the registration; it does **not** mean the supplier confirmed a cabin or the deposit was paid.
- A card authorization, monthly payment schedule, financing preference, failed payment, pending/processing payment, or test-mode payment is **not** a purchase.
- Immediate Stripe.js payments use the succeeded automatic-capture PaymentIntent's `amount`; Stripe.js does not expose `amount_received`. The existing payment functions price these intents server-side. Verified paid Checkout returns supply the session amount and PaymentIntent ID from the existing backend verification call.
- Each deposit or installment is its own `purchase`, with its own payment ID and amount; the full trip balance is not counted again at deposit time. These are customer travel receipts, **not agency profit or commission**.
- Both `sign_up` and `trip_registration_complete` remain key events as requested. A group registration intentionally produces both distinct events. Do not sum them as two separate new customers, and avoid using both as primary acquisition goals for the same advertising outcome without reviewing bidding configuration.

## Duplicate prevention

Corrected CRM rules:

1. Registration events deduplicate by the saved registration identifier, not by guest email or a button click.
2. Purchase events deduplicate by canonical PaymentIntent ID across corrected payment paths.
3. Concurrent calls share an in-flight guard; memory prevents repeats even when browser storage is unavailable.
4. Browser storage suppresses repeat sends after refresh. A denied, private, internal or nonproduction call does not consume its deduplication key.
5. The first page view is owned by `gtag('config')`; manual route-change `page_view` calls were removed. GA4 Enhanced Measurement owns browser-history navigation.

Limits: browser storage is origin/device-specific and can be cleared. It records a queued command, not confirmed GA4 receipt. Stable purchase transaction IDs give GA4 additional purchase duplicate protection, but registration events do not gain server-side delivery guarantees. No automatic historical replay was introduced.

## Consent, internal traffic and privacy

The user chose **wait for a cookie choice** in consent-required regions. A single app-wide analytics choice and permanent Cookie settings control were added using the shared consent module and the existing Google tag.

- In the EU/EEA, United Kingdom, Switzerland, Canada and unknown/unresolved regions, the CRM Google Analytics tag and custom events wait until analytics is accepted. Reject all and Accept all have equal prominence.
- In other regions, optional analytics may run until rejected; the setting remains available everywhere.
- Global Privacy Control overrides acceptance. Withdrawal disables the loaded GA4 tag and blocks new custom events; previously blocked conversions are not replayed after later acceptance.
- Stored acceptance lasts up to 365 days; refusals are offered for review after 183 days but never automatically turn tracking back on.
- Advertising storage and Google advertising personalization/signals are not enabled by this change. Analytics acceptance is not advertising consent.
- The existing hosting analytics still counts non-identifying visits before a choice; optional click/action measurement follows Consent Mode. This behavior was disclosed rather than disabling the site's existing visit counting.
- Authenticated CRM users, including administrators and advisors, are suppressed even on public group/payment pages. This is deliberately conservative; it can also exclude a genuine customer using a CRM account.
- Localhost, preview hosts and hosts other than `app.crestwelltravels.com` do not send CRM GA4 events. `?cts_internal=1` also excludes the browser on this app domain; `?cts_internal=0` clears that marker.
- Leaving the public analytics route allowlist or signing in disables an already-loaded tag. Private advisor/customer content is not newly instrumented.
- Analytics URLs omit payment-link payloads, payment secrets, emails, fragments and private reservation/share tokens. Real navigation links and URLs are unchanged. Marketing UTM/click parameters remain available; the incoming cross-domain linker reads the real browser URL.

The new `/privacy` disclosure describes recipients, purposes, event fields and withdrawal. The public website needs its own matching consent/notice configuration; localStorage choices cannot transfer between these two domains. No legal-compliance certification is claimed.

## Cross-domain attribution

Already present:

- The published public website and CRM use the same measurement ID, `G-PSD3RNQKRH`.
- Both contain cross-domain linker configuration for `crestwellgetaways.com` and `app.crestwelltravels.com`; CRM also includes the `www` variant and accepts incoming linker parameters.
- The public website saves landing page and external referrer once and includes campaign fields in its quote/Travel Club requests.

Corrected:

- Existing CRM group, payment-link and payment-success tracking shares one tag and preserves real navigation/linker inputs; no synthetic internal UTM campaign was added.
- `receive-funnel-lead` previously overwrote existing campaign fields on repeat lead submissions. It now preserves any existing acquisition campaign and only fills campaign fields when no campaign was stored.

Confirmed remaining issue:

- In a fresh browser, visiting the public website with campaign `first`, then Travel Club with campaign `second`, changed stored `utm_campaign` from `first` to `second` and stored `utm_source` likewise. Its first landing page stayed `/`. Thus the website's stored UTM fields are last-touch, not immutable original campaign attribution.
- Group-booking/group-signup workflows do not presently carry the originating website's stored first-touch campaign into their registration records. Cross-domain GA4 session attribution and CRM record-level attribution are different requirements; enabling the linker alone does not solve the latter.
- Public website and app localStorage are separate. Do not fabricate original UTM values on the CRM or decorate internal links with new campaign tags. The website needs an intentional, consent-aware first-touch handoff if CRM records must retain it.

## Public website / Google Tag Manager findings

Live read-only inspection found these script paths:

- Direct GA4 tag: `G-PSD3RNQKRH`.
- Google Tag Manager: `GTM-P3HVW4HR`.
- A Google Ads tag loaded from the existing GTM setup: `AW-16944443821`.

Published quote/contact/guide and Travel Club code emits a custom `dataLayer` event **and** a direct `gtag` event. This is a duplicate risk, not proof that the GTM container actually sends a second GA4 conversion: its tags and triggers were not accessible. The live website's inspected `dataLayer` contained no Consent Mode commands during the audit visit; that observation does not prove behavior in every country, but regional consent/defaults and the existing Ads tag need review in that site's own implementation.

No tag was removed and no public-website design, SEO, form or payment flow was changed. The website is a separate deployment and was not an editable source project available in this checkout.

## Validation evidence

### Automated checks

**73 tests passed across eight files.** The final targeted suite covers analytics success/duplicate rules, regional consent/GPC/withdrawal, original campaign preservation, group pricing/payment schedules, Hawaii pricing, group emails and QBO payment regressions. Preview compilation is clean.

Concrete assertions include:

- Exact configured lowercase event names.
- Missing saved registration ID produces no registration event.
- Failed/pending/processing/cancelled/test/zero-value payments produce no purchase.
- A succeeded $500 intent records `value: 500`, `currency: USD`, and its canonical transaction ID, not an $1,190 full-trip total.
- Concurrent calls and refreshes do not resend the same transaction.
- Denial, staff sessions, internal markers, private routes and nonproduction hosts are excluded.
- Original stored campaign is not replaced on repeat funnel submission.

### Controlled browser checks

Playwright exercised the **current local app code** under an intercepted production origin, with external Google transport blocked and registration POST responses simulated. The trip configuration was read from the existing backend; registration writes, payments, authorization creation and emails were never submitted to it.

Observed:

1. Canadian-region consent prompt: no GA4 script before acceptance; rejection kept it absent.
2. Acceptance initialized exactly one GA4 script.
3. Completed the real Obama package/guest form using test-owned input; a simulated failed save emitted no signup/registration conversion.
4. A simulated saved card-authorization registration showed “Reservation received” and emitted exactly one `sign_up` and one `trip_registration_complete`, with no purchase.
5. A directly exercised simulated succeeded $500 PaymentIntent produced one purchase command; its processing counterpart and repeated call did not produce additional purchases.
6. Withdrawal immediately disabled GA4 and prevented a later registration event.
7. The privacy policy stayed readable without making the underlying page inert; desktop and 390px phone consent screenshots were reviewed; no JavaScript page errors occurred.

**Not an end-to-end production conversion:** these checks prove UI call placement and queued event fields under controlled responses, not a real saved reservation, real successful Stripe charge, webhook completion, GA4 receipt or attributed conversion. No Stripe/financing mode was changed.

### Deployment smoke checks

- Both changed backend functions deployed successfully.
- Both answered OPTIONS with HTTP 200.
- An intentionally invalid lead input returned HTTP 400, “Valid email is required,” without inserting a record.
- No real paid Checkout session was re-verified, because that could trigger existing receipt/accounting/virtual-card side effects.

## Required next configuration and checks

1. **Publish CRM browser changes.** Backend deployment does not publish the new event calls or cookie controls.
2. **Review the existing GTM container.** Identify whether its custom-event triggers send `generate_lead`, `sign_up`, `purchase` or a second Google tag. Keep one delivery path per event. Do not install another implementation.
3. **Verify GA4 stream settings.** Confirm the four exact key-event names, same measurement ID on both domains, and Configure your domains entries for the public website, `www` variant and app. Keep Enhanced Measurement → Page changes based on browser history events on; the corrected CRM relies on it rather than manually duplicating page views.
4. **Confirm internal/developer data filters.** GA4 internal traffic definitions/filters still need validation for website/admin IPs and its existing `traffic_type=internal` signals. Test before making permanent active exclusions. The CRM's code-side exclusion already drops its own staff/nonproduction sends. Do not add developer debug traffic to normal acquisition reporting.
5. **Configure website consent separately.** Apply the chosen regional cookie choice and withdrawal to the public website's existing GA4/GTM/Ads setup, with purpose-specific advertising choices and matching privacy notice. The CRM banner cannot govern tags already running on the other domain.
6. **Preserve original campaign attribution at the website and CRM boundary.** Fix mutable website UTM capture in that source project and agree a consent-aware record-level handoff to group registrations; no new CRM attribution fields or identifier store were created in this audit.
7. **Validate a real permitted customer journey.** From a fresh, signed-out, non-internal production browser: accept analytics where prompted, follow a genuine campaign link from the website to the app, complete a real permitted registration, and use an authorized payment test arrangement. Confirm events in GA4 Realtime/DebugView (with appropriate test/developer filtering), then processed reports. Confirm one user/session across the domain hop and the original source/medium/campaign. A sent request alone is not enough.
8. **Decide coverage for asynchronous/offline purchases.** If required, a future extension of the existing measurement boundary needs verified webhook success, persisted event/consent/session evidence, withdrawal checks, stable transaction IDs and an idempotent send/retry ledger. A Measurement Protocol credential was not available or added; no backend analytics sender or historical conversion backfill was installed.

## Files / scope

Existing tracking: `src/lib/analytics.ts`. Existing success handlers: `GroupBooking`, `GroupLanding`, `SecurePay`, `PaymentSuccess`, `HawaiiProposal`, `ResortGroupProposal`. Consent: shared `src/lib/consent.ts`, global `AnalyticsConsent`, first-head defaults in `index.html`. Backend: original campaign preservation in `receive-funnel-lead`; safe analytics fields appended to the existing `verify-stripe-payment` response. Tests: analytics, consent and marketing-attribution regression files.

No migration, new payment endpoint, charge, reservation automation, tag manager, unrelated security change, public website deployment or Google Analytics administrator mutation was performed.

**Project goal metric:** trips set to booked each month are already recorded by the existing `trips.status` workflow and trip-status update handlers; GA4 registrations and purchases are not substitutes for that booked-trip metric.

**Workflow guidance used:** ad-tracking (consent and evidence levels), with the cookie-consent-banner guidance for the requested regional choice.