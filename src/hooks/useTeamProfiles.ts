import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllProfilesLite } from "@/lib/bookkeeperLookups";
import { useAuth } from "@/contexts/AuthContext";
import { CommissionTier } from "@/lib/commissionTiers";
import { isHiddenAgent } from "@/lib/hiddenAgents";


export interface TeamProfile {
  id: string;
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
  job_title: string | null;
  agency_name: string | null;
  phone: string | null;
  commission_rate: number | null;
  commission_tier: CommissionTier | null;
  clia_number: string | null;
  ccra_number: string | null;
  asta_number: string | null;
  embarc_number: string | null;
  created_at: string;
}

export function useTeamProfiles() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["team-profiles", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Error fetching team profiles:", error);
        throw error;
      }

      // Bookkeepers have no direct read on `profiles` (it holds phone numbers
      // and commission rates), so backfill names from the limited view.
      const rows = (data ?? []) as any[];
      const lite = await fetchAllProfilesLite();
      const known = new Set(rows.map((r) => r.user_id));
      const merged = [
        ...rows,
        ...lite
          .filter((p) => !known.has(p.user_id))
          .map((p) => ({
            user_id: p.user_id,
            full_name: p.full_name,
            commission_tier: p.commission_tier,
          })),
      ];
      // Every login gets a profile, so keep only approved agents (users with a role).
      const visible = (merged as TeamProfile[]).filter((p) => !isHiddenAgent(p.user_id));
      const checks = await Promise.all(
        visible.map(async (p) => {
          const { data: ok } = await (supabase.rpc as any)("is_team_member", { _user_id: p.user_id });
          return ok === true;
        })
      );
      return visible.filter((_, i) => checks[i]);

    },
    enabled: !!user,
  });
}
