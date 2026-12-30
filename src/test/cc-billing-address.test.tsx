import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CCAuthDialog } from "@/components/car-rentals/CCAuthDialog";
import { CCAuthorizationDialog } from "@/components/bookings/CCAuthorizationDialog";

const mocks = vi.hoisted(() => ({
  rentalEq: vi.fn().mockResolvedValue({ error: null }),
  rentalUpdate: vi.fn(),
  decryptCC: vi.fn(),
  fetchAuthorizations: vi.fn(),
  createAuthorization: vi.fn(),
  toast: vi.fn(),
}));

mocks.rentalUpdate.mockReturnValue({ eq: mocks.rentalEq });

vi.mock("@stripe/stripe-js", () => ({ loadStripe: vi.fn(() => null) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  CardElement: () => <div />,
  useStripe: () => null,
  useElements: () => null,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "test-agent" } }) }));
vi.mock("@/hooks/useCCAuthorizations", () => ({
  useCCAuthorizations: () => ({
    authorizations: [{
      id: "auth-test",
      booking_id: "booking-test",
      client_id: "client-test",
      authorization_amount: 500,
      authorization_description: null,
      last_four: "4242",
      cardholder_name: "Test Cardholder",
      status: "authorized",
      authorized_at: "2026-12-30T20:00:00Z",
      expires_at: "2027-01-29T20:00:00Z",
      access_token: "test-token",
      created_at: "2026-12-30T20:00:00Z",
      signature_url: null,
    }],
    loading: false,
    creating: false,
    fetchAuthorizations: mocks.fetchAuthorizations,
    createAuthorization: mocks.createAuthorization,
    decryptCC: mocks.decryptCC,
  }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const eqResult = {
    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
    then: (onFulfilled: (value: { data: unknown[] }) => unknown) =>
      Promise.resolve({ data: [] }).then(onFulfilled),
  };
  const query = {
    select: vi.fn(),
    eq: vi.fn(() => eqResult),
  };
  query.select.mockReturnValue(query);
  return {
    supabase: {
      from: vi.fn((table: string) => table === "car_rental_requests"
        ? { update: mocks.rentalUpdate }
        : query),
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("card billing addresses", () => {
  it("saves street, city, state and ZIP for a rental card", async () => {
    const user = userEvent.setup();
    render(
      <CCAuthDialog
        open
        onOpenChange={vi.fn()}
        rentalId="rental-test"
        initialCardholder="Test Cardholder"
        existingLastFour="4242"
      />
    );

    await user.type(screen.getByLabelText("Street Address"), "123 Main St");
    await user.type(screen.getByLabelText("City"), "Brooklyn");
    await user.type(screen.getByLabelText("State"), "NY");
    await user.type(screen.getByLabelText("Billing ZIP"), "11225");
    await user.click(screen.getByRole("button", { name: "Authorize Card" }));

    await waitFor(() => expect(mocks.rentalUpdate).toHaveBeenCalledTimes(1));
    expect(mocks.rentalUpdate).toHaveBeenCalledWith(expect.objectContaining({
      cc_auth_billing_street: "123 Main St",
      cc_auth_billing_city: "Brooklyn",
      cc_auth_billing_state: "NY",
      cc_auth_billing_zip: "11225",
    }));
    expect(mocks.rentalEq).toHaveBeenCalledWith("id", "rental-test");
  });

  it("shows the complete billing address after agent re-authentication", async () => {
    mocks.decryptCC.mockResolvedValue({
      card_number: "4242424242424242",
      cvv: "123",
      expiry: "12/30",
      cardholder_name: "Test Cardholder",
      billing_street: "123 Main St",
      billing_city: "Brooklyn",
      billing_state: "NY",
      billing_zip: "11225",
      expires_at: "2027-01-29T20:00:00Z",
    });
    const user = userEvent.setup();
    render(
      <CCAuthorizationDialog
        open
        onOpenChange={vi.fn()}
        bookingId="booking-test"
        clientId="client-test"
        clientName="Test Cardholder"
        bookingAmount={500}
        bookingReference="TEST-REF"
      />
    );

    await user.click(screen.getByRole("button", { name: "View CC Info" }));
    await user.type(screen.getByPlaceholderText("Enter your account password"), "test-password");
    await user.click(screen.getByRole("button", { name: "Authenticate & View" }));

    const address = await screen.findByText(/123 Main St/);
    expect(address.textContent).toContain("Brooklyn, NY");
    expect(address.textContent).toContain("11225");
  });
});
