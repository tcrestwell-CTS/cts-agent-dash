import assert from "node:assert/strict";
import {
  DEFAULT_FROM_EMAIL,
  isSenderAuthorizationError,
  resolveEmailSender,
} from "./email-sender.ts";

Deno.test("a Gmail sender falls back to the verified sender and remains the reply destination", () => {
  const sender = resolveEmailSender({ from_email: "Advisor@gmail.com", from_name: "Advisor" }, "Agency");
  assert.equal(sender.fromEmail, DEFAULT_FROM_EMAIL);
  assert.equal(sender.replyTo, "advisor@gmail.com");
  assert.equal(sender.usedFallback, true);
});

Deno.test("a sender on the verified domain is preserved", () => {
  const sender = resolveEmailSender({
    from_email: " Hello@CrestwellGetaways.com ",
    from_name: "Advisor",
    email_address: "advisor@gmail.com",
  }, "Agency");
  assert.equal(sender.fromEmail, "hello@crestwellgetaways.com");
  assert.equal(sender.replyTo, "advisor@gmail.com");
  assert.equal(sender.usedFallback, false);
});

Deno.test("lookalike domains and malformed sender addresses cannot become the sender", () => {
  for (const fromEmail of ["agent@crestwellgetaways.com.evil.com", "not-an-email", ""]) {
    assert.equal(resolveEmailSender({ from_email: fromEmail }, "Agency").fromEmail, DEFAULT_FROM_EMAIL);
  }
});

Deno.test("the provider's sender-domain rejection is identified without catching unrelated 403 errors", () => {
  assert.equal(isSenderAuthorizationError({
    statusCode: 403,
    message: "This API key is not authorized to send emails from gmail.com",
  }), true);
  assert.equal(isSenderAuthorizationError({ statusCode: 403, message: "Recipient suppressed" }), false);
});

Deno.test("all branding-based email senders use the shared verified-sender safeguard", async () => {
  const paths = [
    "../send-email/index.ts",
    "./agent-branding.ts",
    "../portal-data/index.ts",
    "../portal-auth/index.ts",
    "../post-trip-email/index.ts",
    "../verify-stripe-payment/index.ts",
    "../create-virtual-card/index.ts",
    "../resend-itinerary-approved/index.ts",
    "../shared-trip/index.ts",
    "../chris/index.ts",
  ];
  for (const path of paths) {
    const source = await Deno.readTextFile(new URL(path, import.meta.url));
    assert.match(source, /resolveEmailSender/, path);
    assert.doesNotMatch(source, /branding\?\.from_email\s*\|\|/, path);
  }
});
