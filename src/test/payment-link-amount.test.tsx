import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SendInviteLinkDialog } from "@/components/trips/SendInviteLinkDialog";
import SecurePay from "@/pages/SecurePay";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), error: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: mocks.invoke } } }));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: vi.fn() } }));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: () => null }));
vi.mock("@/lib/analytics", () => ({ trackPageView: vi.fn(), trackSuccessfulPayment: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); window.history.replaceState({}, "", "/"); });
afterEach(cleanup);

it.each(["", "0", "0.49"])("does not send a payment link with amount '%s'", async (amount) => {
  render(<SendInviteLinkDialog defaultClientName="Client" defaultClientEmail="client@example.com" />);
  fireEvent.click(screen.getByRole("button", { name: "Send Invite Link" }));
  fireEvent.change(screen.getByLabelText("Amount ($)"), { target: { value: amount } });
  const submit = screen.getByRole("button", { name: "Send Link" });
  const form = submit.closest("form");
  if (!form) throw new Error("Missing send form");
  fireEvent.submit(form);
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalledOnce();
});

it("sends a fixed payment amount of $125.50", async () => {
  mocks.invoke.mockResolvedValue({ data: { success: true }, error: null });
  render(<SendInviteLinkDialog defaultClientName="Client" defaultClientEmail="client@example.com" />);
  fireEvent.click(screen.getByRole("button", { name: "Send Invite Link" }));
  fireEvent.change(screen.getByLabelText("Amount ($)"), { target: { value: "125.50" } });
  fireEvent.click(screen.getByRole("button", { name: "Send Link" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("send-invite-link", expect.objectContaining({ body: expect.objectContaining({ amount: 125.5, link_type: "payment" }) })));
});

it("rejects old amount-less links without starting checkout", async () => {
  window.history.replaceState({}, "", "/pay?token=test-token");
  mocks.invoke.mockResolvedValue({ data: { valid: true, amount: null }, error: null });
  render(<SecurePay />);
  await screen.findByText("Payment Link Not Valid");
  expect(mocks.invoke).toHaveBeenCalledOnce();
  expect(mocks.invoke).toHaveBeenCalledWith("validate-token", expect.anything());
});

it("starts checkout from a valid fixed amount", async () => {
  window.history.replaceState({}, "", "/pay?token=test-token");
  mocks.invoke.mockImplementation(async (name: string) => name === "validate-token"
    ? { data: { valid: true, amount: 125.5, client_name: "Client" }, error: null }
    : { data: { error: "Test checkout stopped before charging" }, error: null });
  render(<SecurePay />);
  fireEvent.click(await screen.findByRole("button", { name: "Continue to Payment" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("create-payment-intent", expect.objectContaining({ body: expect.objectContaining({ payment_link_token: "test-token", amount_cents: 12550 }) })));
});