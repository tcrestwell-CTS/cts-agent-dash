# Roadmap
- [x] Restore Claire's 14 client update emails and Tim's copy in CRM email history; all 15 sending receipts and archived messages verified, with signed-in Email Activity search and Tim details checked. No emails resent.
- [x] Check and report Claire's welcome/birthday dinner sign-ups: four attending RSVPs totaling five guests, verified December 23.
- [x] Add active Travel Club member badges and a staff-only filter to the Clients page. Case-insensitive email matching test passed; signed-in browser checks verified Regina Williams, grid/list badges, filtering and direct 390px/320px layouts without page overflow. Clients header controls now wrap on phones.
- [x] Restore Virginia Wine Expo's custom layout and preserve custom settings when saving the landing editor. Preview opens the current app version; browser verified the custom page, VIP sharing estimate and disabled booking, plus an intercepted save retaining the layout without changing the real trip. Four regression tests passed; listing and booking remain off.
- [x] Standardize CRM payment/deposit links from send-payment-reminder, auto-payment-reminders, send-invoice-statement, group-signup and send-invite-link on https://crestwellgetaways.com/pay with the exact tokenless payload and integer-cent amounts through one shared helper. All 38 targeted tests passed and the five functions deployed; no payment processing, emails, charges or app publication.
- [x] Add Cloudflare Turnstile bot protection: advisor and client-portal email sign-in/sign-up pass captcha tokens to Auth; nine public functions verify per-form actions through the shared helper (skipped until TURNSTILE_SECRET_KEY is set). Deployed the nine functions; 10 helper tests and a stand-in-widget browser check passed. Not checked with the real widget (needs the production hostname). Owner still sets the function secret, Auth CAPTCHA and Cloudflare hostnames; frontend awaits publication.
- [x] Make Katelyn Wamsley's $651.25 deposit payment choices CC Auth and Affirm only: direct Stripe checkout hidden in both portal views and her reservation, CC Auth opens a form and reports errors accurately, Affirm verifies the VCN and saves advisor notification before showing success. Deployed create-virtual-card and group-signup; 67 related tests passed, temporary-client CC Auth and rejected-Affirm browser checks passed, fixtures deleted. Her billing address must be added before Affirm can start; no real application or charge submitted. Frontend changes await publication.
- [x] Fix only the three selected monitoring findings: Auth uses granted roles before bypassing invitations; onboarding updates existing profiles; payment/deposit links require fixed amounts and old amount-less links request replacement. All 23 targeted tests passed; temporary live invitation accepted with its role and Tier 2 commission, onboarding details persisted after reload, and deployed send-invite-link rejected blank/subminimum amounts with HTTP 400. Frontend changes await publication; no real emails or charges.
- [x] Block direct self-service advisor-profile creation: authenticated table/column INSERT revoked; verified invitation and trusted approval retained. Invitation success/readback and update-only settings repaired. Live test account: direct insert 403, invitation accepted with role/profile, profile edit persisted, client portal linked before/after onboarding (test-only allowed-origin adapter). Regression tests passed; browser changes await publication.
- [x] Fix and deploy 17 of the 147 selected security findings: privacy-safe diagnostics, escaped portal/onboarding email text, validated PNG signatures, same-trip option selections, advisor/staff-only MSC catalog reads, and unpublished-article protection. All 25 network-disabled tests passed; deployed unauthorized probes returned 401; quick rescan confirmed the eight database fixes. Only these 17 finding statuses were updated.
- [x] Handle only the 131 findings selected at 03:58 UTC: 125 verified fixes marked resolved, four intentional public-image notices ignored, and two previously resolved findings already closed. Applied two database hardening migrations and deployed 51 functions; 213 frontend and 51 backend regression tests passed, live unauthorized probes rejected requests, and the quick rescan showed only the four intentional public-image notices. No real charges, emails, refunds or deletions were submitted.
- [x] Invoke the already-deployed ctn-approve exactly once for Tiana's specified paid application: HTTP 200, succeeded log, docs_sent true and pending invitation verified; neither required PDF exists in agent-documents, so full attachments remain unconfirmed. No retry, application code change or other applicant touched.
- [ ] Repair the confirmed uninvited-account admission, invitation-recipient, financial authorization, catalog/staff-view access gaps, stale booking queries, and the two Project monitoring warnings; awaiting approval of the security repair plan because access changes affect existing advisors and trusted financial automation.
- [x] Trace uninvited Lucy accounts and document the likely public-signup/self-profile admission path, invitation/financial authorization gaps, fresh quick/database/dependency scans and historical-log limits in docs/lucy-account-security-review.md; no application/security-policy changes made during the audit.
- [x] Block the two additional Lucy accounts approved by Tim; all three accounts verified banned with zero sessions, active refresh tokens or roles; no records deleted and temporary revocation functions removed.
- [x] Review and report the deeper security scan: task ended with incomplete coverage, 138 findings (86 errors, 52 warnings); broader payment, flight, invitation, and data-access findings need verification and separately scoped repair approval.
- [x] Audit GA4 and correct CRM registration/payment success events, duplicate/internal guards and funnel campaign overwrites; 73 regression tests passed, controlled browser checks passed, two functions deployed; report in docs/ga4-implementation-validation-report.md. No real conversion, charge or email submitted.
- [x] Add requested regional analytics cookie choice, GPC/withdrawal controls and privacy disclosure using the existing Google tag; desktop/390px browser checks passed.
- [ ] Publish CRM analytics/consent browser changes and verify a real registration/payment in GA4; blocked by pending publication, authorized real conversion test and unavailable GA4 reporting connection.
- [ ] Resolve website GTM duplicate risk, mutable original UTM capture, regional consent and CRM attribution handoff; blocked by independent website/GTM source access and configuration.
- [ ] Cover delayed/offline/portal-only GA4 payments if required; blocked by agreed coverage and consent/session evidence plus server measurement credentials, not by payment processing.
- [x] Create Lovers & Friends cruise 2028 (February 14–19, Valiant Lady): six itinerary days, five photographed starting-fare packages, group page and standard signup with $250/person deposit. Database regression checks passed; preview verified two-person Insider review at $1,190 total, $500 deposit, $690 balance. No payment submitted; final supplier fare/timing require confirmation; public website listing off.
- [x] Notify the assigned advisor on a sent proposal's first view (staff for unassigned leads); live guest-to-advisor inbox and concurrent/repeat suppression verified with temporary fixtures, then cleaned up. 40 tests passed; alert navigation/icon changes remain in preview.
- [x] Refine individual proposal approval messaging; 46 tests and preview browser checks passed, including repeat/error/mobile and group route. No publishing; ready-action contract absent, so advisor follow-up is used (docs/proposal-approval-review.md).
- [x] Fix supplier-paid booking guessing in the page, payment trigger, and QBO resolver; explicit same-trip link required, actual amounts applied atomically, QBO resolver deployed, regression checks passed without moving real money.
- [x] Fix concurrent QBO renewal disconnections; deployed three functions, 23 tests passed, signed-in July net $2,565.55 and October net $238.96 verified; connection active.
- [x] Wire paid client-payment inserts and updates to automatic QBO invoice/payment posting; Tara invoice 2161 and payments 2162/2163 verified, replay skipped, no new charges.
- [x] Verify real Carnival supplier payment ($1,004.76, bill 2141) in QuickBooks and the signed-in app; refresh bills/payment cache without reposting.
- [x] Compare October client funds: app receipts $3,137.97; actual supplier payments $2,736.74; app additionally treats Nattaya's $123.80 advisor payout as supplier cash-out. QuickBooks October accrual net $238.96 is not app cash-flow net $277.43.
- [x] Replay Jessica's existing $835.76 paid payment through deployed sync; verify duplicate-safe skip against QBO payment 2145 (no new charge or duplicate).
- [x] Use QuickBooks P&L in the app, including COGS and other income/expenses; three tests passed and signed-in October row verified at $562.76 income, $323.80 expenses, $238.96 net.
- [x] Reconcile Tara's $491.53 and $514.67 receipts against invoice INV-2026-00124 in QuickBooks Client Funds; October P&L unchanged at $238.96 net. Older invoice/cancelled balances are outside this payment-automation task.
- [x] Add/deploy group advisor notifications and logged client copies; tests passed and Tim's saved Hawaii copies accepted for sending.
- [ ] Confirm inbox arrival: blocked by unavailable delivery-status access and recipient confirmation; Lovable sender-domain setup also needs verification in More → Emails.
- [x] Update Hawaii to November 20–27 only, cabin prices, and verify the page.


## Guided trip flow (approved 2026-09-27)
- [x] 1. Publish gate blocks (required vs recommended, admin override w/ reason, server trigger)
- [x] 2. Clone trip copies itinerary days/items
- [x] 3. Step-by-step Trip Builder (alongside New Trip)
- [x] 4. Per-item AI actions in itinerary builder
- [x] 5. Autosave itinerary edits + remove full refetch per edit
- [x] 6. Unified copy engine (sub-trips + templates), tested on real group-trip copies before switch

## QBO review follow-ups (2026-10-30)
- [x] Apply one payment-consistency migration copy after Tim confirms downloaded database export; 0003 applied through the managed migrator.
- [x] Deploy qbo-sync-trigger, stripe-webhook, and stripe-issuing-webhook after the migration; 20 accounting tests passed.
- [x] Post cash/check paid installments with no method
- [x] Check QuickBooks for an existing trip invoice before auto-creating one
- [x] Keep new client money on parent Client Funds (older Client Deposit entries left as-is)
- [x] Remove 500-row cap on sync status list
- [ ] Refunds to QuickBooks
- [ ] Partially paid supplier bills
- [ ] Virtual-card supplier charges

## Claire cabin prices
- [x] Update three total-cabin fares and Essential Fare label; six pricing tests passed, preview table and signup labels verified, functions deployed. Publication of frontend labels remains user-controlled.
- [x] Pending-approval: auto profile on signup (no role), backfill, admin approve/remove, role-less write lockdown
- [ ] Cloudflare connection: cancelled, awaiting user
- [x] Apply the uploaded ai_agent_messages table with staff-only reads, service-only writes, and Realtime enabled; inherited public/authenticated write grants revoked, four regression tests passed, and live privileges verified.
- [x] Add the approved full billing address (street, city, state and ZIP) to both card-authorization forms, saved records and agent views; two focused tests and desktop/390px browser checks passed, and both functions deployed. The updated form requires the full address while the server keeps older ZIP-only links working. Emily Hamilton's existing authorizations were not changed.
- [ ] Verify and correct Emily Hamilton's billing email and full billing address before any payment retry. Verified: her record holds the correct email and a CRM-sent payment link pre-fills it on the live pay page; the misspelled address exists only in the failed charge's log. Her client record has no street, city, or state, and the public pay page collects none, so the full address still needs to come from Tim. Tim skipped the question on sending the stored address from the CRM checkout, so checkout code was left unchanged.
