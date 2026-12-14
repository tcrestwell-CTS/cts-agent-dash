import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProfile } from "@/hooks/useProfile";
import Auth from "@/pages/Auth";
import AgentOnboarding from "@/pages/AgentOnboarding";

const mocks = vi.hoisted(() => ({
  user: { id: "advisor-user", email: "advisor@example.com" } as { id: string; email: string } | null,
  signOut: vi.fn(), from: vi.fn(), rpc: vi.fn(), oauth: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, loading: false, signOut: mocks.signOut }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock("@/integrations/lovable", () => ({ lovable: { auth: { signInWithOAuth: mocks.oauth } } }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/logger", () => ({ devLog: vi.fn(), devError: vi.fn() }));
vi.mock("@/hooks/useOnboarding", () => ({ useOnboarding: () => ({ progress: null, completedSteps: 0, totalSteps: 6, progressPercent: 0, isLoading: false }) }));
vi.mock("@/hooks/useMentorAssignment", () => ({ useMyMentor: () => ({ data: null }) }));
vi.mock("@/components/layout/DashboardLayout", () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const originalLocation = window.location;
let profiles: Array<{ data: unknown; error: unknown }>;
let saved: { data: unknown; error: unknown };
let update: ReturnType<typeof vi.fn>;
let query: Record<string, ReturnType<typeof vi.fn>>;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "advisor-user", email: "advisor@example.com" };
  mocks.signOut.mockResolvedValue(undefined);
  mocks.oauth.mockResolvedValue({});
  profiles = [{ data: { id: "profile-1", full_name: "Invited Advisor" }, error: null }];
  saved = { data: { id: "profile-1" }, error: null };
  query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), single: vi.fn(), update: vi.fn() };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockImplementation(() => Promise.resolve(profiles.shift() ?? { data: null, error: null }));
  query.single.mockImplementation(() => Promise.resolve(saved));
  query.update.mockReturnValue(query);
  update = query.update;
  mocks.from.mockImplementation((table: string) => table === "user_roles"
    ? { select: () => ({ eq: async () => ({ data: [{ role: "user" }], error: null }) }) }
    : query);
  Object.defineProperty(window, "location", { configurable: true, value: { origin: "http://localhost:8080", href: "http://localhost:8080/auth" } });
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

describe("advisor profile provisioning", () => {
  it("updates an existing invited advisor profile scoped to the signed-in user", async () => {
    const { result } = renderHook(() => useProfile());
    await waitFor(() => expect(result.current.loading).toBe(false));
    let success;
    await act(async () => { success = await result.current.saveProfile({ full_name: "Updated Advisor" }); });
    expect(success).toBe(true);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ full_name: "Updated Advisor" }));
    expect(query.eq).toHaveBeenLastCalledWith("user_id", "advisor-user");
    expect(query.single).toHaveBeenCalledOnce();
    expect(result.current.profile.full_name).toBe("Updated Advisor");
  });
  it("does not report success when no existing profile was updated", async () => {
    profiles = [{ data: null, error: null }];
    saved = { data: null, error: { code: "PGRST116" } };
    const { result } = renderHook(() => useProfile());
    await waitFor(() => expect(result.current.loading).toBe(false));
    let success;
    await act(async () => { success = await result.current.saveProfile({ full_name: "Uninvited" }); });
    expect(success).toBe(false);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(result.current.profile.full_name).toBe("");
  });
  it("does not write a profile without a signed-in account", async () => {
    mocks.user = null;
    const { result } = renderHook(() => useProfile());
    expect(await result.current.saveProfile({ full_name: "Anonymous" })).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
  it("keeps an unset storefront headline unchanged when saving personal details", async () => {
    profiles = [{ data: { id: "profile-1", full_name: "Invited Advisor", storefront_headline: null }, error: null }];
    const { result } = renderHook(() => useProfile());
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.saveProfile({ full_name: "Updated Advisor" }); });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ storefront_headline: null }));
  });
});

function invitationSetup(result: { data: unknown; error: unknown }, membership = true) {
  profiles = [{ data: { id: "auto-created-profile" }, error: null }, { data: membership ? { id: "new-profile" } : null, error: null }];
  let roleReads = 0;
  mocks.from.mockImplementation((table: string) => {
    if (table === "invitations") {
      const invitationQuery = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
      invitationQuery.select.mockReturnValue(invitationQuery);
      invitationQuery.eq.mockReturnValue(invitationQuery);
      invitationQuery.maybeSingle.mockResolvedValue({ data: { id: "inv-1", token: "invitation-token", email: "ADVISOR@example.com", status: "pending", expires_at: "2099-01-01T00:00:00Z" }, error: null });
      return invitationQuery;
    }
    if (table === "user_roles") return { select: () => ({ eq: async () => ({ data: roleReads++ === 0 ? [] : [{ role: "user" }], error: null }) }) };
    return query;
  });
  mocks.rpc.mockResolvedValue(result);
}
function renderAuth(path = "/auth?invite=invitation-token") {
  return render(<MemoryRouter initialEntries={[path]}><Auth /></MemoryRouter>);
}
describe("invitation completion", () => {
  it.each(["/auth?invite=invitation-token", "/auth"])("allows successful invitation acceptance with profile readback at %s", async (path) => {
    invitationSetup({ data: true, error: null });
    renderAuth(path);
    await waitFor(() => expect(window.location.href).toBe("http://localhost:8080/onboarding"));
    expect(mocks.rpc).toHaveBeenCalledWith("accept_invitation", { invitation_token: "invitation-token", accepting_user_id: "advisor-user" });
    expect(query.maybeSingle).toHaveBeenCalledTimes(2);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it.each([{ data: false, error: null }, { data: null, error: { message: "Rejected" } }])("blocks failed invitation acceptance", async (result) => {
    invitationSetup(result);
    renderAuth();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
    expect(window.location.href).toBe("http://localhost:8080/auth");
    expect(query.maybeSingle).toHaveBeenCalledOnce();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
  it("blocks acceptance without the saved advisor membership", async () => {
    invitationSetup({ data: true, error: null }, false);
    renderAuth();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
    expect(window.location.href).toBe("http://localhost:8080/auth");
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
  it("preserves the invitation through Google sign-in", async () => {
    mocks.user = null;
    renderAuth();
    await act(async () => { screen.getByRole("button", { name: "Sign up with Google" }).click(); });
    expect(mocks.oauth).toHaveBeenCalledWith("google", expect.objectContaining({ redirect_uri: "http://localhost:8080/auth?invite=invitation-token" }));
  });
  it("keeps existing approved members out of invitation acceptance", async () => {
    renderAuth("/auth");
    await waitFor(() => expect(window.location.href).toBe("http://localhost:8080/"));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not welcome an invitee until the granted role reads back", async () => {
    invitationSetup({ data: true, error: null });
    const from = mocks.from.getMockImplementation();
    mocks.from.mockImplementation((table: string) => table === "user_roles"
      ? { select: () => ({ eq: async () => ({ data: [], error: null }) }) }
      : from?.(table));
    renderAuth();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe("onboarding profile updates", () => {
  it("saves existing advisor details without attempting an insert", async () => {
    render(<MemoryRouter><AgentOnboarding /></MemoryRouter>);
    const save = screen.getByRole("button", { name: "Save my details" });
    await waitFor(() => expect(save).toBeEnabled());
    await act(async () => { save.click(); });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ full_name: "Invited Advisor", job_title: "Travel Advisor" }));
    expect(query.eq).toHaveBeenLastCalledWith("user_id", "advisor-user");
    expect(query.single).toHaveBeenCalledOnce();
    expect(mocks.toast.success).toHaveBeenCalledWith("Your details are saved.");
  });
  it("does not report a save if the profile is missing", async () => {
    saved = { data: null, error: { code: "PGRST116" } };
    render(<MemoryRouter><AgentOnboarding /></MemoryRouter>);
    const save = screen.getByRole("button", { name: "Save my details" });
    await waitFor(() => expect(save).toBeEnabled());
    await act(async () => { save.click(); });
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledOnce();
  });
});
