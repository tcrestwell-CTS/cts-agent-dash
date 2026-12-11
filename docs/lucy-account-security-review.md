# Uninvited account investigation and security recheck

Reviewed December 11, 2026 (UTC). This is an investigation, not a claim that the application is secure or that exploitation occurred.

## Containment verified

The following accounts are blocked with long-duration bans, their passwords have been replaced with undisclosed random values, and each has **zero auth sessions, zero active refresh tokens, and zero assigned roles**:

- `lucy91627cfa@euploading.com` — profile name Lucy Uji.
- `lucycw628268@euploading.com` — no advisor profile.
- `lucycw61843@mailinator.com` — unconfirmed email; no advisor profile.

The last two were blocked with Tim's explicit approval. No application records or accounts were deleted. Temporary protected revocation functions were removed from both source and deployment after verification. No email was sent. Session revocation does not retroactively undo any earlier access; previously issued access tokens can remain valid until expiration on endpoints checking only the token signature.

## Account timeline

| Account | Created UTC | Email confirmed UTC | Last recorded sign-in UTC |
|---|---|---|---|
| lucy91627cfa | Dec 10, 15:56:11 | Dec 10, 15:56:30 | Dec 10, 16:08:33 |
| lucycw61843 | Dec 10, 18:09:44 | Not confirmed | None |
| lucycw628268 | Dec 10, 18:11:23 | Dec 10, 18:11:52 | Dec 10, 19:36:54 |

Lucy Uji's profile was created at **16:42:25 UTC**, about 46 minutes after the account. None of the three has an invitation in the current database. The original account has no matching independent-contractor onboarding submission.

## Likely admission path — exact origin unproven

Observed configuration and code establish a feasible path:

1. The live public auth settings have `disable_signup=false` with email signup enabled. Email confirmation is required (`mailer_autoconfirm=false`), but a confirmed email does not establish agency membership.
2. The normal login page checks an invitation before its signup flow, but then calls the general auth signup endpoint. The general endpoint is not bound to that browser check.
3. The `profiles` INSERT policy checks only `auth.uid() = user_id`. Any account with a valid signed-in session can create its own profile without an invitation or assigned role.
4. `Auth.tsx` treats an existing profile as membership before checking invitations. `ProtectedRoute.tsx` requires a signed-in user only.
5. There are no current application triggers on `auth.users` automatically creating profiles. The profile's later creation is consistent with a separate insert; its author cannot be proven from the retained evidence.

This supports **direct public signup → email confirmation → self-profile creation → CRM page admission** as the likely route. It does not prove which person, browser, site or automated process created the accounts.

The auth logs available to the review only covered recent activity and did not include the December 10 signup requests. The supplied December 11 admin-user updates are our blocking actions, not Lucy's activity. Generic `/user` successes without a user identifier cannot be attributed to Lucy. No persisted penetration-test run was found through the project tool, but this does not rule out other testing.

## Application-record check and its limits

A search of **201 public application tables** for the original user ID/email found only its profile. A separate search of the same 201 tables for the two related IDs/emails found zero matching rows. The original account had no matching uploaded storage objects by owner/path.

No linked clients, trips, bookings, payments, messages, submissions or assigned roles were found. This is **not** proof that no records were read, or that unrelated records were not modified: some server-side functions bypass normal ownership checks, and records may not store the caller's ID. No comprehensive historical request trail was available. No destructive replay was performed.

## Confirmed high-priority gaps

### 1. Account creation and CRM membership are separate, weakly coupled checks

Public account signup is enabled; self-profile insertion requires no invitation; CRM admission accepts a profile/session rather than independently verified membership. Tighten admission server-side without breaking legitimate client portal and Google sign-in flows. Do not simply disable all signup globally without checking shared client-auth dependencies.

### 2. Invitation acceptance lacks recipient and null-session enforcement

`accept_invitation` is executable by `anon` and `authenticated`. It validates a pending unexpired token but does not compare the invitation email with the accepting user's verified email. Its `accepting_user_id != auth.uid()` condition does not reject a null `auth.uid()` because SQL null comparisons are not true. A valid token is still required; no stolen token or misuse was observed.

Require a non-null authenticated caller, exact matching caller ID, matching verified recipient email, and appropriate execution grants. Test legitimate acceptance, wrong-recipient rejection and signed-out rejection before deployment.

### 3. Booking calculation is callable without ownership authorization

`calculate_booking_margin` is executable anonymously, runs as its owner, and has no caller/booking-owner check. Its body updates booking totals/splits and writes audit rows. This is a real unauthorized read/write risk if a booking ID is known, not just a cosmetic scanner warning. Do not invoke it to test on live financial records.

Restrict execution and enforce ownership/staff authorization while preserving trusted trigger/service paths. Regression-test legitimate recalculation and cross-advisor/signed-out rejection.

`audit_account_integrity` is authenticated-only but returns agency-wide discrepancy data without caller-specific filtering. `repair_account_integrity` and `confirm_commission_payout` have staff checks; not every elevated function warning represents an unguarded function.

### 4. Some catalogs and staff views allow any signed-in account

Seven MSC catalog tables use unrestricted authenticated-read policies. `ratehawk_hotels` also has unrestricted reads (including anonymous catalog access). Two elevated bookkeeper views—`bookkeeper_profiles_view` and `bookkeeper_suppliers_view`—filter only on a non-null signed-in user and can expose agency-wide advisor/supplier details to an uninvited account.

`bookkeeper_clients_view` has explicit bookkeeper/reconciliation-admin/owner filtering, and `public_storefronts` intentionally returns enabled public storefront fields. Review actual authorization, not just the fact a view runs with elevated permissions.

## Fresh scans

- Quick database scan completed: **14 findings: 9 warnings and 5 informational notices**. Seven unrestricted MSC reads, public blog reads, form-upload insertion, RateHawk catalog reads and public asset listings are represented. Their presence is not proof of an incident. No findings were ignored or marked fixed.
- Database linter: **145 security/configuration flags across five categories**, plus separate performance notices. Four elevated views, 63 anonymous elevated-function execution warnings and 67 authenticated elevated-function execution warnings need contextual review; ten locked tables without policies are not automatically exposures.
- Production dependency scan: **76 packages checked; 114 advisory rows** (5 critical, 73 high, 36 moderate), including repeated/transitive package advisories. These are advisory rows, not 114 distinct exploitable app vulnerabilities. Highest categories include Capacitor native-origin handling and CLI/PWA transitive command/archive-processing dependencies. No dependency upgrades were made in this audit.
- Deep code-level security scan returned December 11 with **incomplete coverage** and **138 findings: 86 error-level and 52 warnings**. Examples include unverified Stripe dispute requests, cross-owner flight changes/cancellations, exposed financial operations, invitation-token handling, and insufficient caller checks in private-data handlers. These are scanner findings requiring current-code verification, not proof of exploitation or 138 distinct root causes. The targeted admission/access repair plan does not silently include every additional finding.
- Project monitoring: three pending findings were inspected. The available brief includes stale booking-field queries and consent-dialog behavior; these were not treated as evidence of Lucy's activity or changed during this audit.

## Changes and next work

For this investigation, only approved account blocking and the report/roadmap were changed. No app behavior, permissions, payment records, booking calculations, dependencies or live security policies were modified. A targeted admission/access and Project monitoring repair plan awaits approval. The admission and authorization fixes above remain necessary; prioritize them ahead of broad dependency updates. Preserve legitimate invitations, client portal access, advisor access and service-side payment/booking automation in their tests.
