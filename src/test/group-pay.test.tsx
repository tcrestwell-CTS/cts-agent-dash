import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const confirmPayment = vi.fn();
vi.mock("@stripe/stripe-js", () => ({ loadStripe: vi.fn(() => Promise.resolve({})) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PaymentElement: () => <div data-testid="card-fields" />,
  useStripe: () => ({ confirmPayment }),
  useElements: () => ({}),
}));

const invoke = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/hooks/useAdmin", () => ({ useIsAdmin: () => ({ data: true }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import GroupPay from "@/pages/GroupPay";
import { InviteDialog } from "@/components/group/GroupPayAdmin";
import { groupPayTotalCents } from "@/lib/groupPay";

const wrap = (ui: React.ReactNode, path = "/group/tok12345/pay") => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/group/:token/pay" element={ui} /><Route path="*" element={ui} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>
);

describe("group pay page", () => {
  const sentBodies: Record<string, unknown>[] = [];
  beforeEach(() => {
    sentBodies.length = 0;
    confirmPayment.mockReset().mockResolvedValue({ paymentIntent: { status: "succeeded" } });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sentBodies.push(body);
      const reply =
        body.action === "config" ? { title: "St. Kitts Island Tour", description: null, trip_name: "Claire's 60th", price_per_person_cents: 5000, max_people: 10, test_publishable_key: null }
        : body.action === "create" ? { client_secret: "pi_1_secret_x", payment_intent: "pi_1", amount_cents: 5000, people: 1 }
        : { status: "succeeded", amount_cents: 5000, name: "Ann Lee", email: "ann@example.com", people: 1, title: "St. Kitts Island Tour", reference: "TOUR-ABCD1234", paid_at: "2027-01-02T15:00:00Z" };
      return { ok: true, json: async () => reply } as Response;
    }));
  });

  it("shows $50.00 per person with no fee added", () => {
    expect(groupPayTotalCents(5000, 1)).toBe(5000);
    expect(groupPayTotalCents(5000, 4)).toBe(20000);
  });

  it("never sends an amount to the server and shows a receipt after paying", async () => {
    render(wrap(<GroupPay />));
    fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Ann Lee" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ann@example.com" } });
    expect(screen.getByTestId("pay-total").textContent).toBe("Total $50.00");
    fireEvent.click(screen.getByRole("button", { name: "Continue to card payment" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pay $50.00" }));
    expect(await screen.findByText("Thank you, Ann Lee!")).toBeTruthy();
    expect(screen.getByText("TOUR-ABCD1234")).toBeTruthy();
    const create = sentBodies.find((b) => b.action === "create")!;
    expect(create).toEqual({ action: "create", token: "tok12345", name: "Ann Lee", email: "ann@example.com", people: 1 });
  });

  it("does not start a payment without a name and a valid email", async () => {
    render(wrap(<GroupPay />));
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to card payment" }));
    expect(await screen.findByText("Enter your name.")).toBeTruthy();
    expect(sentBodies.some((b) => b.action === "create")).toBe(false);
  });
});

describe("send pay link to RSVP'd guests", () => {
  beforeEach(() => {
    invoke.mockReset().mockImplementation(async (_name: string, { body }: { body: Record<string, unknown> }) => {
      if (body.action === "preview") {
        return { data: { recipients: [
          { name: "Bob", email: "bob@example.com", party_size: 1, last_sent_at: null },
          { name: "Dee", email: "dee@example.com", party_size: 2, last_sent_at: null },
        ], subject: "Pay your share", html: "<p>Hi</p>", pay_url: "https://x/pay", from: "Crestwell <send@crestwellgetaways.com>" }, error: null };
      }
      return { data: { results: (body.emails as string[]).map((email) => ({ email, status: "sent", error: null })) }, error: null };
    });
  });

  it("lists the recipients and sends nothing until the owner confirms", async () => {
    render(wrap(<InviteDialog pageId="11111111-1111-1111-1111-111111111111" open onOpenChange={() => {}} />, "/x"));
    expect(await screen.findByText("Bob")).toBeTruthy();
    expect(screen.getByText("Dee")).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send 2 emails" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(invoke.mock.calls.every(([, opts]) => opts.body.action === "preview")).toBe(true);

    fireEvent.click(screen.getByRole("checkbox", { name: /Dee/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I have reviewed the list/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send 1 email" }));
    await waitFor(() => expect(invoke.mock.calls.some(([, opts]) => opts.body.action === "send")).toBe(true));
    const sent = invoke.mock.calls.find(([, opts]) => opts.body.action === "send")![1].body;
    expect(sent.confirm).toBe(true);
    expect(sent.emails).toEqual(["bob@example.com"]);
  });
});
