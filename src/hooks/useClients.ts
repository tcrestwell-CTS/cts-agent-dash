import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Tables, TablesInsert, TablesUpdate } from "@/integrations/supabase/types";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

export type Client = Tables<"clients">;
export type ClientInsert = TablesInsert<"clients">;

export function useClients() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["clients", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      return data as Client[];
    },
    enabled: !!user,
  });
}

export function useClient(clientId: string) {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["client", clientId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("*")
        .eq("id", clientId)
        .maybeSingle();

      if (error) throw error;
      return data as Client | null;
    },
    enabled: !!user && !!clientId,
  });
}

export type NextDeparture = {
  tripName: string;
  destination: string | null;
  departureDate: string;
} | null;

export function useClientWithBookings() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["clients-with-bookings", user?.id],
    queryFn: async () => {
      const { data: clients, error: clientsError } = await supabase
        .from("clients")
        .select("*")
        .order("created_at", { ascending: false });

      if (clientsError) throw clientsError;

      // Trips carry lifetime value, trip counts, and departure dates directly —
      // no need to join through bookings.
      const { data: trips, error: tripsError } = await supabase
        .from("trips")
        .select("client_id, trip_name, destination, departure_date, depart_date, status, total_gross_sales");

      if (tripsError) throw tripsError;

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const statsByClient: Record<
        string,
        { count: number; total: number; nextDeparture: NextDeparture }
      > = {};

      for (const t of trips || []) {
        if (!t.client_id) continue;
        const bucket = (statsByClient[t.client_id] ??= { count: 0, total: 0, nextDeparture: null });
        bucket.count += 1;
        bucket.total += Number(t.total_gross_sales) || 0;

        const depart = t.departure_date || t.depart_date;
        if (
          depart &&
          t.status !== "cancelled" &&
          new Date(depart) >= today &&
          (!bucket.nextDeparture || new Date(depart) < new Date(bucket.nextDeparture.departureDate))
        ) {
          bucket.nextDeparture = {
            tripName: t.trip_name,
            destination: t.destination,
            departureDate: depart,
          };
        }
      }

      return (clients || []).map((client) => ({
        ...client,
        totalBookings: statsByClient[client.id]?.count || 0,
        totalSpent: statsByClient[client.id]?.total || 0,
        nextDeparture: statsByClient[client.id]?.nextDeparture || null,
      }));
    },
    enabled: !!user,
  });
}

export function useCreateClient() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async (client: Omit<ClientInsert, "user_id">) => {
      if (!user) throw new Error("User not authenticated");

      const { data, error } = await supabase
        .from("clients")
        .insert({ ...client, user_id: user.id })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients-with-bookings"] });
      toast.success("Client created successfully");
    },
    onError: (error) => {
      toast.error("Failed to create client: " + error.message);
    },
  });
}

export function useUpdateClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...updates }: TablesUpdate<"clients"> & { id: string }) => {
      const { data, error } = await supabase
        .from("clients")
        .update(updates)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients-with-bookings"] });
      queryClient.invalidateQueries({ queryKey: ["client", data.id] });
    },
    onError: (error) => {
      toast.error("Failed to update client: " + error.message);
    },
  });
}

export function useDeleteClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("clients").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clients"] });
      queryClient.invalidateQueries({ queryKey: ["clients-with-bookings"] });
      toast.success("Client deleted successfully");
    },
    onError: (error) => {
      toast.error("Failed to delete client: " + error.message);
    },
  });
}
