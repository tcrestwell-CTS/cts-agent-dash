import assert from "node:assert/strict";
import { buildPublicPayUrl, PAY_PATH, SITE_URL } from "./public-pay-link.ts";

function decodePayload(url: string): Record<string, string | number> {
  const parsed = new URL(url);
  assert.equal(parsed.origin, SITE_URL);
  assert.equal(parsed.pathname, PAY_PATH);
  assert.deepEqual([...parsed.searchParams.keys()], ["d"]);

  const encoded = parsed.searchParams.get("d")!;
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  return JSON.parse(atob(base64));
}

Deno.test("builds only the public pay URL with the exact payload keys and integer cents", () => {
  const url = buildPublicPayUrl({
    client_name: "Zoë Traveler",
    client_email: "zoe@example.com",
    booking_ref: "TP-F4838948",
    trip_name: "Wamsley Bridal Party",
    trip_payment_id: "f4838948-0000-0000-0000-000000000000",
    amount: 651.25,
    token: "must-not-be-included",
  } as Parameters<typeof buildPublicPayUrl>[0] & { token: string });

  assert.ok(url.startsWith("https://crestwellgetaways.com/pay?d="));
  assert.deepEqual(decodePayload(url), {
    client_name: "Zoë Traveler",
    client_email: "zoe@example.com",
    booking_ref: "TP-F4838948",
    trip_name: "Wamsley Bridal Party",
    trip_payment_id: "f4838948-0000-0000-0000-000000000000",
    amount: 65125,
  });
});

Deno.test("names with dashes, curly quotes, emoji and other scripts survive a plain atob + JSON.parse reader", () => {
  const input = {
    client_name: "Renée O’Brien 李雷 🎉",
    client_email: "renee@example.com",
    booking_ref: "TP-1",
    trip_name: "Wamsley Bridal Party — Katelyn Wamsley",
    amount: 500,
  };
  const payload = decodePayload(buildPublicPayUrl(input));
  assert.deepEqual(payload, { ...input, amount: 50000 });
});

Deno.test("omits unavailable optional fields and rounds the amount due to cents", () => {
  const payload = decodePayload(buildPublicPayUrl({
    client_name: "A Client",
    client_email: "client@example.com",
    booking_ref: "INV-100",
    trip_name: null,
    trip_payment_id: null,
    amount: 19.99,
  }));

  assert.deepEqual(payload, {
    client_name: "A Client",
    client_email: "client@example.com",
    booking_ref: "INV-100",
    amount: 1999,
  });
});

Deno.test("every CRM payment-link sender uses the shared public pay builder", async () => {
  const senders: Array<[string, number]> = [
    ["../send-payment-reminder/index.ts", 1],
    ["../auto-payment-reminders/index.ts", 1],
    ["../send-invoice-statement/index.ts", 1],
    ["../group-signup/index.ts", 2],
    ["../send-invite-link/index.ts", 1],
  ];

  for (const [sender, expectedCalls] of senders) {
    const source = await Deno.readTextFile(new URL(sender, import.meta.url));
    assert.equal((source.match(/buildPublicPayUrl\(\{/g) || []).length, expectedCalls, sender);
    assert.doesNotMatch(source, /PAY_PATH\s*=\s*["']\/payment["']/, sender);
    assert.doesNotMatch(source, /crestwelltravels\.com\/pay/, sender);
  }
});
