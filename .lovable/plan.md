# Security repairs and the two warnings

## Scope
Fix the confirmed issues from the Lucy account investigation, the related booking-details error, and both current Project monitoring warnings. Keep all three Lucy accounts blocked. Do not delete records, charge cards, resend emails, change balances, or upgrade unrelated dependencies.

These changes affect advisor admission and trusted financial automation, so they need approval before implementation.

## 1. Close the uninvited-advisor admission path
- Require server-verified agency membership for the agent CRM, not just a signed-in session or a self-created profile.
- Stop uninvited accounts from creating advisor profiles. Keep legitimate invitation acceptance and established advisors working; check existing membership records before tightening access.
- Preserve client portal registration, client Google sign-in, public trip signup, and guest payment links. Do not disable shared account signup globally.
- Recheck the blocked accounts' status without exposing credentials or deleting their records.

## 2. Secure invitations and financial access
- Make invitation acceptance authenticated-only. Reject a missing session, a different user ID, an unverified email, or an email that does not match the invitation recipient.
- Make acceptance atomic so the same invitation cannot provision different users concurrently.
- Prevent anonymous and cross-advisor booking-margin calculations. Preserve authorized owners, permitted staff, and specifically trusted trigger/service paths without changing the calculation or existing financial values.
- Scope integrity-audit results to authorized records; retain agency-wide access only for permitted staff.
- Restrict the confirmed MSC and RateHawk catalog policies and elevated advisor/supplier views to their intended advisor/staff audiences. Keep intentionally public storefronts and public content unchanged.

## 3. Repair the booking-details error
- Replace lookups of removed booking fields with the linked trip's destination, name, dates, and client relationship.
- Cover portal invoices, card authorizations, booking status automation, compliance reporting, and payment-deadline reminders.
- Preserve booking references, invoice amounts, payment schedules, and cancellation semantics. Do not invent replacement cancellation data where no authoritative source exists.
- Check errors explicitly so failed lookups are not silently displayed as empty invoice details.

## 4. Fix the two Project monitoring warnings
### Cookie choices block the agent CRM
- Limit the automatic analytics consent prompt to eligible public analytics pages, using the existing analytics and consent implementation.
- Do not block agent login, CRM pages, or client portal pages where optional analytics does not run.
- Keep withdrawal/settings available on the privacy page and eligible public pages; retain regional default-deny and browser privacy-signal behavior.
- Clear any blocking state immediately when navigating away from an eligible public page.

### Website listing cannot save immediately after enabling the landing page
- Synchronize the successfully saved landing-page setting with the listing eligibility state.
- Prevent saving against an unfinished or failed toggle.
- Verify that enabling the landing page and saving the website listing works without reloading, while still requiring the booking flow and a valid unique slug.

## Validation and delivery
- Add focused regression tests for membership, invitation recipient/session checks, owner/staff financial access, catalog/view restrictions, consent eligibility, and listing readiness.
- Exercise legitimate and denied access with temporary test accounts/records; clean them up. Never test unauthorized writes against real financial records.
- Verify the listing sequence in a signed-in browser and public-to-CRM consent navigation on desktop and phone-sized screens.
- Deploy only the changed functions; verify the applied access restrictions and affected reads. Check current build/runtime signals.
- Resolve each claimed Project monitoring finding only after verifying its correction. Update the investigation report with what was corrected, evidence limits, and any remaining blockers.
- The deep scan returned 138 findings (86 errors, 52 warnings) with incomplete coverage. Review and verify the additional payment, flight, invitation, and data-access findings separately; do not silently expand this repair into unrelated findings or dependency upgrades.

## Technical safeguards
- Use additive database migrations with explicit grants and scoped policies. Preserve the existing role table and role helpers; never trust client storage or editable account metadata for authorization.
- Trace all callers and triggers before changing elevated-function permissions. Permit trusted execution only through explicit verified paths, not a generic null-user bypass.
- Keep the existing financial margin engine, payment processing, analytics transport, branding, and public-site behavior intact.
- Record the resulting admission and authorization rules in the project's architecture guidance and commit the implementation after validation.

## Not yet completed
No application behavior or database permissions have changed in preparing this plan. The deeper security scan ended with incomplete coverage, not a clean result. Frontend publication remains a separate step after the repairs are validated.