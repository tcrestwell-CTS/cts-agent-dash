export const SITE_URL = "https://crestwellgetaways.com";
export const PAY_PATH = "/pay";

export interface PublicPayLinkInput {
  client_name: string;
  client_email: string;
  booking_ref: string;
  trip_name?: string | null;
  trip_payment_id?: string | null;
  amount: number;
}

function encodeBase64UrlJson(payload: Record<string, string | number>): string {
  return btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function buildPublicPayUrl(input: PublicPayLinkInput): string {
  const payload: Record<string, string | number> = {
    client_name: input.client_name,
    client_email: input.client_email,
    booking_ref: input.booking_ref,
  };
  if (input.trip_name) payload.trip_name = input.trip_name;
  if (input.trip_payment_id) payload.trip_payment_id = input.trip_payment_id;
  payload.amount = Math.round(input.amount * 100);

  return `${SITE_URL}${PAY_PATH}?d=${encodeBase64UrlJson(payload)}`;
}
