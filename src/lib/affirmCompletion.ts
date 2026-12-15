interface AffirmCompletionInput {
  paymentId: string;
  checkoutId?: string | null;
  headers: Record<string, string>;
}

/** Persist a verified Affirm VCN before telling the traveler their advisor was notified. */
export async function notifyAffirmCardReady({ paymentId, checkoutId, headers }: AffirmCompletionInput): Promise<void> {
  if (!checkoutId) {
    throw new Error("Affirm did not return a virtual card reference. Please contact your advisor.");
  }

  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-virtual-card`, {
    method: "POST",
    headers,
    body: JSON.stringify({ paymentId, method: "affirm", affirmCheckoutId: checkoutId }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || "We couldn't save your Affirm card for your advisor.");
  }
}
