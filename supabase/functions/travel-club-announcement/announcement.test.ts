import assert from "node:assert/strict";
import {
  maskEmail, mergeVarsFor, renderHtml, renderText, selectAudience, sendParamProblems,
} from "./announcement.ts";

const m = (o: Record<string, unknown>) => ({ id: crypto.randomUUID(), first_name: null, marketing_consent: true, status: "active", email: "a@x.com", ...o }) as any;

Deno.test("only consented, active, unsuppressed members are eligible, once per lower(email)", () => {
  const a = selectAudience([
    m({ email: "Regina@Example.com" }),
    m({ email: "regina@example.com" }),
    m({ email: "noconsent@example.com", marketing_consent: false }),
    m({ email: "gone@example.com", status: "unsubscribed" }),
    m({ email: "bounced@example.com", status: "bounced" }),
    m({ email: "Blocked@example.com" }),
    m({ email: "not-an-email" }),
  ], [{ email: "blocked@example.com", reason: "unsubscribed" }]);
  assert.deepEqual(a.eligible.map((e) => e.email), ["regina@example.com"]);
  assert.deepEqual(a.excluded, {
    duplicate_email: 1, no_marketing_consent: 1, status_unsubscribed: 1, status_bounced: 1,
    suppressed_unsubscribed: 1, invalid_email: 1,
  });
});

Deno.test("a send is refused when price, deposit or trip link is missing or still bracketed", () => {
  assert.deepEqual(sendParamProblems({ price: "$515", deposit: "$200", trip_link: "https://crestwellgetaways.com/trips/x" }), []);
  assert.deepEqual(sendParamProblems({}), ["price is missing", "deposit is missing", "trip_link is missing"]);
  assert.deepEqual(sendParamProblems({ price: "[price]", deposit: " ", trip_link: "https://x.com/[slug]" }),
    ["price still contains square brackets", "deposit is missing", "trip_link still contains square brackets"]);
  assert.deepEqual(sendParamProblems({ price: "$515", deposit: "$200", trip_link: "http://x.com" }), ["trip_link must be a full https:// address"]);
});

Deno.test("first name falls back to 'there' and merge values are filled and escaped", () => {
  const vars = mergeVarsFor({ first_name: "  " }, { price: "$515", deposit: "$200", trip_link: "https://x.com/t?a=1&b=2" }, "https://u.example/unsub");
  const text = renderText(vars);
  assert.ok(text.startsWith("Hi there,\n"));
  assert.ok(text.includes("Packages from $515 per person, sharing. A $200 per person deposit holds your spot."));
  assert.ok(text.includes("See the details and reserve: https://x.com/t?a=1&b=2"));
  assert.ok(text.includes('just reply with "unsubscribe"') && text.includes("https://u.example/unsub"));
  assert.ok(!/\{\{/.test(text));
  const html = renderHtml(mergeVarsFor({ first_name: "<b>Zoë</b>" }, { price: "$515", deposit: "$200", trip_link: "https://x.com/t?a=1&b=2" }, "https://u.example/unsub"));
  assert.ok(html.includes("Hi &lt;b&gt;Zoë&lt;/b&gt;,") && html.includes('href="https://x.com/t?a=1&amp;b=2"'));
});

Deno.test("sample addresses are masked", () => {
  assert.equal(maskEmail("regina@acwg.net"), "r***@a***.net");
});
