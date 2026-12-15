import assert from "node:assert";
import { verifyAffirmVirtualCard } from "./affirm-vcn.ts";

Deno.test("Affirm VCN verification checks the issued card without returning card data", async () => {
  let requestedUrl = "";
  const fetcher: typeof fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ number: "4111111111111111", cvv: "123" }), { status: 200 });
  };
  const result = await verifyAffirmVirtualCard({ checkoutId: "checkout/123", publicKey: "public-test", privateKey: "private-test", fetcher });
  assert.equal(result, undefined);
  assert.equal(requestedUrl, "https://api.affirm.com/api/v2/cards/checkout%2F123");
});

Deno.test("Affirm VCN verification rejects an unknown checkout", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ message: "not found" }), { status: 404 });
  await assert.rejects(() => verifyAffirmVirtualCard({ checkoutId: "missing", publicKey: "public-test", privateKey: "private-test", fetcher }));
});

Deno.test("Affirm VCN verification rejects a response without a card", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ status: "ready" }), { status: 200 });
  await assert.rejects(() => verifyAffirmVirtualCard({ checkoutId: "invalid", publicKey: "public-test", privateKey: "private-test", fetcher }));
});
