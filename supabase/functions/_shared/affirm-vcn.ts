interface VerifyAffirmCardInput {
  checkoutId: string;
  publicKey: string;
  privateKey: string;
  fetcher?: typeof fetch;
}

/** Confirm Affirm issued the VCN; never return or persist sensitive card fields. */
export async function verifyAffirmVirtualCard({
  checkoutId,
  publicKey,
  privateKey,
  fetcher = fetch,
}: VerifyAffirmCardInput): Promise<void> {
  const response = await fetcher(`https://api.affirm.com/api/v2/cards/${encodeURIComponent(checkoutId)}`, {
    headers: { Authorization: `Basic ${btoa(`${publicKey}:${privateKey}`)}` },
  });
  if (!response.ok) {
    console.error("Affirm card verification failed:", response.status);
    throw new Error("Affirm could not verify this virtual card");
  }
  const card = await response.json().catch(() => null);
  if (typeof card?.number !== "string" || !card.number) {
    throw new Error("Affirm returned an invalid virtual card");
  }
}
