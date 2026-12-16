import { useEffect, useState } from "react";
import { format } from "date-fns";
import { CreditCard } from "lucide-react";
import { useCCAuthorizations } from "@/hooks/useCCAuthorizations";
import { CCAuthorizationDialog } from "@/components/bookings/CCAuthorizationDialog";

interface CCAuthorizationsOnFileProps {
  bookingIds: string[];
  clientId?: string | null;
  clientName?: string;
  tripTotal: number;
  tripName?: string;
  /** Opens the caller's existing dialog; when omitted this component opens its own. */
  onOpen?: () => void;
  /** Change to re-fetch (e.g. after the caller's dialog closes). */
  refreshKey?: unknown;
}

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value || 0);

/** Shows card authorizations already on file (or waiting) for a trip's bookings. */
export function CCAuthorizationsOnFile({
  bookingIds, clientId, clientName, tripTotal, tripName, onOpen, refreshKey,
}: CCAuthorizationsOnFileProps) {
  const [ownDialogOpen, setOwnDialogOpen] = useState(false);
  const [primaryId, ...extraIds] = bookingIds;
  const { authorizations, fetchAuthorizations } = useCCAuthorizations(primaryId, extraIds);

  useEffect(() => {
    fetchAuthorizations();
  }, [fetchAuthorizations, refreshKey, ownDialogOpen]);

  const authorized = authorizations.filter((a) => a.status === "authorized");
  const pending = authorizations.filter((a) => a.status === "pending");
  const open = () => (onOpen ? onOpen() : setOwnDialogOpen(true));

  if (authorized.length === 0 && pending.length === 0) return null;

  return (
    <div className="space-y-2">
      {authorized.map((auth) => (
        <button
          key={auth.id}
          type="button"
          onClick={open}
          className="flex w-full flex-col gap-1 rounded-lg border border-success/30 bg-success/10 p-3 text-left sm:flex-row sm:items-center sm:justify-between"
        >
          <span className="flex min-w-0 items-center gap-2 font-medium text-success">
            <CreditCard className="h-4 w-4 shrink-0" />
            <span className="break-words">
              Card authorized{auth.last_four ? ` •••• ${auth.last_four}` : ""}
              {auth.cardholder_name ? ` — ${auth.cardholder_name}` : ""}
            </span>
          </span>
          <span className="text-sm text-muted-foreground">
            {formatCurrency(Number(auth.authorization_amount))}
            {auth.authorized_at ? ` · ${format(new Date(auth.authorized_at), "MMM d, yyyy")}` : ""}
            {" · View"}
          </span>
        </button>
      ))}
      {pending.length > 0 && (
        <button
          type="button"
          onClick={open}
          className="flex w-full items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-left text-sm text-warning"
        >
          <CreditCard className="h-4 w-4 shrink-0" />
          {pending.length === 1
            ? "1 card authorization request is waiting for the client"
            : `${pending.length} card authorization requests are waiting for the client`}
        </button>
      )}
      {!onOpen && primaryId && clientId && (
        <CCAuthorizationDialog
          open={ownDialogOpen}
          onOpenChange={setOwnDialogOpen}
          bookingId={primaryId}
          relatedBookingIds={bookingIds}
          clientId={clientId}
          clientName={clientName || "Client"}
          bookingAmount={tripTotal}
          bookingReference={tripName || "Trip"}
        />
      )}
    </div>
  );
}
