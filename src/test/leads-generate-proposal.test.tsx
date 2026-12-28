import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import Leads from "@/pages/Leads";
import { TooltipProvider } from "@/components/ui/tooltip";

const mocks = vi.hoisted(() => ({ from: vi.fn(), invoke: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from, functions: { invoke: mocks.invoke } },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));
vi.mock("@/hooks/useAdmin", () => ({
  useIsAdmin: () => ({ data: true }),
  useIsOfficeAdmin: () => ({ data: false }),
}));
vi.mock("@/hooks/useTeamProfiles", () => ({ useTeamProfiles: () => ({ data: [] }) }));
vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const lead = {
  id: "lead-1",
  first_name: "Test",
  last_name: "Traveler",
  email: "traveler@example.com",
  phone: null,
  trip_type: "Destination Package",
  destination: "Edinburgh",
  departure_date: null,
  flexibility: null,
  travelers_adults: 2,
  travelers_children: 0,
  budget: null,
  message: null,
  status: "new",
  ai_score: 58,
  ai_stage: "Quote Needed",
  ai_summary: null,
  ai_tags: null,
  ai_next_action: null,
  ai_processed_at: null,
  wants_financing: false,
  created_at: "2026-12-28T00:00:00Z",
  proposal_draft: null,
  proposal_status: null,
  proposal_token: null,
  proposal_sent_at: null,
  proposal_viewed_at: null,
  proposal_approved_at: null,
  proposal_expires_at: null,
  selected_option: null,
  assigned_agent_id: null,
  assigned_at: null,
  funnel_name: null,
};

function mockLeadQuery() {
  mocks.from.mockImplementation((table: string) => {
    if (table !== "quote_requests") throw new Error(`Unexpected table: ${table}`);
    return {
      select: () => ({
        order: () => ({
          limit: async () => ({ data: [lead], error: null }),
        }),
      }),
    };
  });
}

async function openProposalSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Leads />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const row = await screen.findByRole("row", { name: /Test Traveler/ });
  fireEvent.click(row);
  return screen.findByRole("button", { name: "Generate Proposal" });
}

beforeEach(() => {
  mockLeadQuery();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Generate Proposal", () => {
  it("calls generate-proposal, shows its own loading state, and refreshes the lead", async () => {
    let resolveInvocation!: (value: unknown) => void;
    mocks.invoke.mockImplementation((name: string) => {
      expect(name).toBe("generate-proposal");
      return new Promise((resolve) => { resolveInvocation = resolve; });
    });

    const button = await openProposalSheet();
    fireEvent.click(button);

    expect(await screen.findByRole("button", { name: "Generating..." })).toBeDisabled();
    expect(mocks.invoke).toHaveBeenCalledWith("generate-proposal", { body: { lead_id: "lead-1" } });
    expect(mocks.invoke).not.toHaveBeenCalledWith("qualify-lead", expect.anything());

    resolveInvocation({ data: { success: true, proposal_status: "draft" }, error: null });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Proposal draft generated"));
    await waitFor(() => expect(mocks.from.mock.calls.length).toBeGreaterThan(1));
    expect(await screen.findByRole("button", { name: "Generate Proposal" })).toBeEnabled();
  });

  it("shows the real function error instead of a generic failure", async () => {
    mocks.invoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: { clone: () => ({ json: async () => ({ error: "AI credits exhausted" }) }) },
      },
    });

    const button = await openProposalSheet();
    fireEvent.click(button);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("AI credits exhausted"));
    expect(mocks.invoke).toHaveBeenCalledWith("generate-proposal", { body: { lead_id: "lead-1" } });
    expect(mocks.invoke).not.toHaveBeenCalledWith("qualify-lead", expect.anything());
    expect(toast.success).not.toHaveBeenCalled();
  });
});
