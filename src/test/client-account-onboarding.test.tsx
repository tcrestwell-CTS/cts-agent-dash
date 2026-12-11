import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalAuthProvider, usePortalAuth } from "@/contexts/PortalAuthContext";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  functions: { invoke: mocks.invoke },
  auth: { getSession: async () => ({ data: { session: null } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    signUp: mocks.signUp, signInWithPassword: mocks.signIn, signOut: mocks.signOut },
} }));
const clientUser = { id: "client-auth-user", email: "client@example.com" };
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/client/login");
  localStorage.clear();
  mocks.invoke.mockImplementation(async (_name: string, { body }: { body: { action: string } }) => ({
    data: body.action === "check-client-email" ? { exists: true } : { success: true, client_id: "client-record", client_name: "Portal Client" }, error: null,
  }));
  mocks.signUp.mockResolvedValue({ data: { user: clientUser, session: { user: clientUser } }, error: null });
  mocks.signIn.mockResolvedValue({ data: { user: clientUser }, error: null });
});
afterEach(cleanup);
function clientHook() { return renderHook(() => usePortalAuth(), { wrapper: PortalAuthProvider }); }
describe("client accounts remain separate from advisor provisioning", () => {
  it("registers and links a known client without an advisor invitation", async () => {
    const { result } = clientHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    let outcome;
    await act(async () => { outcome = await result.current.signUp(" CLIENT@example.com ", "client-password"); });
    expect(outcome).toEqual({ success: true });
    expect(mocks.signUp).toHaveBeenCalledWith(expect.objectContaining({ email: "client@example.com", options: expect.objectContaining({ data: { user_type: "client" } }) }));
    expect(result.current.session?.clientId).toBe("client-record");
    expect(result.current.isPersistent).toBe(true);
  });
  it("preserves email-confirmation-required client signup", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: clientUser, session: null }, error: null });
    const { result } = clientHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    let outcome;
    await act(async () => { outcome = await result.current.signUp("client@example.com", "client-password"); });
    expect(outcome).toEqual({ success: true, needsConfirmation: true });
    expect(result.current.session).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it("signs an existing client in and reads back its linked account", async () => {
    const { result } = clientHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    let outcome;
    await act(async () => { outcome = await result.current.loginWithPassword("client@example.com", "client-password"); });
    expect(outcome).toEqual({ success: true });
    expect(result.current.session?.authUser?.id).toBe("client-auth-user");
    expect(result.current.session?.clientId).toBe("client-record");
  });
});
