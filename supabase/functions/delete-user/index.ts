import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface DeleteUserRequest {
  userId: string;
}

serve(async (req: Request): Promise<Response> => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    // Get the authorization header to identify the requesting user
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "No authorization header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Create client with user's token to verify they're an admin
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user: requestingUser }, error: userError } = await userClient.auth.getUser();
    if (userError || !requestingUser) {
      return new Response(
        JSON.stringify({ error: "Invalid authorization" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Check if requesting user is an admin
    const { data: adminRole } = await userClient
      .from("user_roles")
      .select("role")
      .eq("user_id", requestingUser.id)
      .eq("role", "admin")
      .maybeSingle();

    if (!adminRole) {
      return new Response(
        JSON.stringify({ error: "Only admins can delete users" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get the user ID to delete
    const { userId }: DeleteUserRequest = await req.json();

    if (!userId) {
      return new Response(
        JSON.stringify({ error: "User ID is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Prevent self-deletion
    if (userId === requestingUser.id) {
      return new Response(
        JSON.stringify({ error: "You cannot delete your own account" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Create admin client with service role for deletion
    const adminClient = createClient(supabaseUrl, supabaseServiceKey);

    // Refuse BEFORE deleting anything if the user owns trips with payments or
    // card authorizations — otherwise a partial delete strips their role/profile.
    const { data: ownedTrips } = await adminClient.from("trips").select("id").eq("user_id", userId);
    const tripIds = (ownedTrips ?? []).map((t: { id: string }) => t.id);
    if (tripIds.length > 0) {
      const [tp, cp, cc] = await Promise.all([
        adminClient.from("trip_payments").select("id", { count: "exact", head: true }).in("trip_id", tripIds),
        adminClient.from("checkout_payments").select("id", { count: "exact", head: true }).in("trip_id", tripIds),
        adminClient.from("cc_authorizations").select("id", { count: "exact", head: true }).in("trip_id", tripIds),
      ]);
      if ((tp.count ?? 0) + (cp.count ?? 0) + (cc.count ?? 0) > 0) {
        return new Response(
          JSON.stringify({
            error: "This member has trips with payments or card authorizations, so they can't be deleted. Reassign those trips first.",
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Delete user's data in order (respecting foreign keys)
    // 1. Delete commissions
    await adminClient.from("commissions").delete().eq("user_id", userId);
    
    // 2. Delete bookings
    await adminClient.from("bookings").delete().eq("user_id", userId);
    
    // 3. Delete clients
    await adminClient.from("clients").delete().eq("user_id", userId);
    
    // 4. Delete branding settings
    await adminClient.from("branding_settings").delete().eq("user_id", userId);
    
    // 5. Delete notification preferences
    await adminClient.from("notification_preferences").delete().eq("user_id", userId);
    
    // 6. Delete user roles
    await adminClient.from("user_roles").delete().eq("user_id", userId);
    
    // 7. Delete profile
    await adminClient.from("profiles").delete().eq("user_id", userId);

    // 8. Delete the auth user
    const { error: deleteError } = await adminClient.auth.admin.deleteUser(userId);

    if (deleteError) {
      console.error("Error deleting auth user:", deleteError);
      return new Response(
        JSON.stringify({ error: "Failed to delete user from auth" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ success: true, message: "User deleted successfully" }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Error in delete-user function:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
