import assert from "node:assert/strict";
import { checkTurnstileToken, isAllowedTurnstileHostname, verify_turnstile } from "./turnstile.ts";

const reply = (body: unknown, status = 200) => (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as typeof fetch;
const base = { token: "tok", expectedAction: "storefront_inquiry", secret: "s" };
const good = { success: true, action: "storefront_inquiry", hostname: "app.crestwelltravels.com" };

Deno.test("accepts a successful token for the expected action and app hostname", async () => {
  assert.deepEqual(await checkTurnstileToken({ ...base, fetcher: reply(good) }), { ok: true });
});

Deno.test("accepts an agent storefront subdomain", async () => {
  assert.deepEqual(await checkTurnstileToken({ ...base, fetcher: reply({ ...good, hostname: "jane.crestwelltravels.com" }) }), { ok: true });
});

Deno.test("rejects a missing token without calling Cloudflare", async () => {
  let called = false;
  const fetcher = (() => { called = true; return Promise.resolve(new Response("{}")); }) as typeof fetch;
  assert.equal((await checkTurnstileToken({ ...base, token: "", fetcher })).ok, false);
  assert.equal(called, false);
});

Deno.test("rejects success false", async () => {
  assert.equal((await checkTurnstileToken({ ...base, fetcher: reply({ ...good, success: false }) })).ok, false);
});

Deno.test("rejects a token issued for another action", async () => {
  assert.equal((await checkTurnstileToken({ ...base, fetcher: reply({ ...good, action: "sign_in" }) })).ok, false);
});

Deno.test("rejects localhost and unrelated hostnames", async () => {
  for (const hostname of ["localhost", "evil.example.com", "crestwelltravels.com.evil.com", "www.crestwelltravels.com", "a.b.crestwelltravels.com"]) {
    assert.equal((await checkTurnstileToken({ ...base, fetcher: reply({ ...good, hostname }) })).ok, false, hostname);
  }
  assert.equal(isAllowedTurnstileHostname("localhost"), false);
});

Deno.test("rejects a non-OK Cloudflare response", async () => {
  assert.equal((await checkTurnstileToken({ ...base, fetcher: reply(good, 500) })).ok, false);
});

Deno.test("rejects when Cloudflare cannot be reached", async () => {
  const fetcher = (() => Promise.reject(new Error("offline"))) as typeof fetch;
  assert.equal((await checkTurnstileToken({ ...base, fetcher })).ok, false);
});

Deno.test("verify_turnstile skips the check without a secret but still strips the token", async () => {
  Deno.env.delete("TURNSTILE_SECRET_KEY");
  const body: Record<string, unknown> = { turnstile_token: "tok", email: "a@b.co" };
  assert.equal(await verify_turnstile(new Request("https://x.test"), body, "storefront_inquiry", {}), null);
  assert.deepEqual(body, { email: "a@b.co" });
});

Deno.test("verify_turnstile returns 403 when a secret is set and no token is sent", async () => {
  Deno.env.set("TURNSTILE_SECRET_KEY", "test-secret");
  try {
    const res = await verify_turnstile(new Request("https://x.test"), { email: "a@b.co" }, "storefront_inquiry", {});
    assert.equal(res?.status, 403);
  } finally {
    Deno.env.delete("TURNSTILE_SECRET_KEY");
  }
});
