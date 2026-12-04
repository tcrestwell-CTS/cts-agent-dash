/** An existing acquisition campaign must not be overwritten by a later submission. */
export function firstCampaignPatch(
  existing: { utm_source?: string | null; utm_medium?: string | null; utm_campaign?: string | null },
  incoming: Record<string, unknown>,
): Record<string, string> {
  if (existing.utm_source || existing.utm_medium || existing.utm_campaign) return {};
  return Object.fromEntries(
    ["utm_source", "utm_medium", "utm_campaign"].flatMap((key) =>
      typeof incoming[key] === "string" && incoming[key] ? [[key, incoming[key]]] : [],
    ),
  );
}