import { createClient } from "jsr:@supabase/supabase-js@2";
import { hasAnyRole, requireInternalOrUser } from "./internal-auth.ts";

/** Load a rental only after authenticating its assigned advisor, staff, or automation. */
export async function loadAuthorizedRental(
  req: Request,
  corsHeaders: Record<string, string>,
  rentalId: string,
) {
  const auth = await requireInternalOrUser(req, corsHeaders);
  if (auth instanceof Response) return auth;
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const { data: rental, error } = await supabase
    .from("car_rental_requests")
    .select("*")
    .eq("id", rentalId)
    .maybeSingle();
  if (error || !rental) {
    return new Response(JSON.stringify({ error: "Rental not found" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (auth.user && rental.assigned_agent !== auth.user.id) {
    const staff = await hasAnyRole(auth.user.id, ["admin", "office_admin"]);
    if (!staff) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  }
  return { supabase, rental, user: auth.user };
}
