import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTeamProfiles } from "@/hooks/useTeamProfiles";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: mocks }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));
vi.mock("@/lib/bookkeeperLookups", () => ({ fetchAllProfilesLite: async () => [] }));
vi.mock("@/lib/hiddenAgents", () => ({ isHiddenAgent: () => false }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("approved team profiles used for lead assignment", () => {
  it("keeps approved agents and excludes clients, pending accounts, and failed membership checks", async () => {
    const rows = ["agent", "client", "pending", "failed-check"].map((user_id) => ({
      user_id, full_name: user_id,
    }));
    mocks.from.mockReturnValue({ select: () => ({ order: async () => ({ data: rows, error: null }) }) });
    mocks.rpc.mockImplementation(async (_name, { _user_id }) => ({
      data: _user_id === "agent" ? true : _user_id === "failed-check" ? null : false,
      error: _user_id === "failed-check" ? new Error("Membership unavailable") : null,
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useTeamProfiles(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((profile) => profile.user_id)).toEqual(["agent"]);
    expect(mocks.rpc).toHaveBeenCalledWith("is_team_member", { _user_id: "client" });
    expect(mocks.rpc).toHaveBeenCalledWith("is_team_member", { _user_id: "pending" });
  });
});