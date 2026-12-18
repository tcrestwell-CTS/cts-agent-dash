import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCanViewTeam } from "@/hooks/useAdmin";
import { activeTravelClubEmails } from "@/lib/travelClub";

export function useTravelClubMemberships() {
  const { user } = useAuth();
  const { canView, isLoading: accessLoading } = useCanViewTeam();

  const query = useQuery({
    queryKey: ["travel-club-member-emails", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("travel_club_members")
        .select("email, status")
        .order("email")
        .order("id");

      if (error) throw error;
      return activeTravelClubEmails(data || []);
    },
    enabled: !!user && canView,
  });

  return {
    ...query,
    canView,
    isLoading: accessLoading || query.isLoading,
  };
}
